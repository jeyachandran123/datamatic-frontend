// DM-04: company sign-in through the web server. The sign-in page, the four auth routes
// (login, callback, session, logout), their cookies and CSRF checks, the client session
// helpers and the signed-in Today source. Route handlers run against a mocked fetch: no
// issuer, API or browser is contacted here (the identity journey does that for real).
//
// Replaces DM-01's tests/sign-in.test.tsx and tests/dm01-refresh.test.ts: password sign-in,
// Firebase providers and the refresh-token route are retired, so their expectations no longer
// apply. Their lasting rules are kept below: the old product's cookie is refused with zero
// upstream calls, every call is bounded by a deadline, an outage is never "signed in", and a
// write is never replayed automatically.
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

const ORIGIN = "https://localhost:3100";
const SESSION = "s".repeat(43);
const BINDING = "b".repeat(43);
const CSRF = "c".repeat(43);
const API_ID = "0123456789abcdef0123456789abcdef";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

describe("the sign-in page", () => {
  beforeAll(async () => {
    await import("@/app/(auth)/login/page");
  }, 60_000);

  it("offers one company sign-in action and no way to choose an identity", async () => {
    const { default: LoginPage } = await import("@/app/(auth)/login/page");
    const html = renderToStaticMarkup(<LoginPage />);
    const form = /<form[^>]*>/.exec(html)?.[0] ?? "";
    expect(form).toContain('action="/api/auth/login"');
    expect(form).toContain('method="post"');
    expect(html).toContain("Continue with company sign-in");
    expect(html).toContain('name="return_path"');
    // No password form, account creation, provider picker or identity switch.
    expect(html).not.toMatch(/type="password"|type="email"|Create an account|Google|Microsoft|identity|impersonat/i);
    // DM-01/02 smoke checks still find the connection check here.
    expect(html).toContain('id="connection-status" role="status" aria-live="polite"');
  });

  it("explains each sign-in state in fixed words and ignores anything else", async () => {
    const { SIGN_IN_STATES, signInState } = await import("@/lib/auth/company-session");
    expect(Object.keys(SIGN_IN_STATES).sort()).toEqual([
      "callback_invalid", "expired", "issuer_unavailable", "mfa_required", "not_authorised", "sign_in_cancelled", "signed_out", "unavailable",
    ]);
    expect(SIGN_IN_STATES.mfa_required.text).toMatch(/verification step/);
    expect(signInState("mfa_required")).toBe("mfa_required");
    expect(signInState("<script>")).toBeNull();
    expect(signInState("toString")).toBeNull();
    expect(signInState(null)).toBeNull();
  });
});

describe("starting sign-in (POST /api/auth/login)", () => {
  async function post(headers: Record<string, string>, form = "return_path=%2Ftoday%3Foutlet%3Dtampines") {
    const { POST } = await import("@/app/api/auth/login/route");
    return POST(new NextRequest(`${ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: form,
    }));
  }

  it("refuses a request from another site, with zero upstream calls", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await post({ origin: "https://attacker.invalid" })).status).toBe(403);
    expect((await post({})).status).toBe(403);
    expect((await post({ origin: ORIGIN, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("binds the attempt to this browser and sends it to the issuer", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) =>
      json(200, { authorization_url: "https://localhost:9443/realms/datamatic/protocol/openid-connect/auth?x=1", binding: BINDING, return_path: "/today" }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await post({ origin: ORIGIN, "sec-fetch-site": "same-origin" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://localhost:9443/realms/datamatic/protocol/openid-connect/auth?x=1");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:8100/api/v1/auth/sign-in");
    expect(JSON.parse(String(init.body))).toEqual({ return_path: "/today?outlet=tampines" });
    const cookie = setCookies(res).join("\n");
    expect(cookie).toContain(`__Host-datamatic_signin=${BINDING}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
  });

  it("never sends a return address that is not a local Today page", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    for (const bad of ["https%3A%2F%2Fevil.invalid", "%2F%2Fevil.invalid", "%2Fadmin", "%2Ftoday%2F..%2Fadmin", "%2Ftoday%3Fnext%3Dhttps%3A%2F%2Fevil.invalid"]) {
      const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => json(503, {}));
      vi.stubGlobal("fetch", fetchMock);
      await post({ origin: ORIGIN }, `return_path=${bad}`);
      expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ return_path: "/today" });
    }
  });

  it("turns an outage or an odd answer into the unavailable state, never a redirect elsewhere", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    for (const answer of [
      () => { throw new TypeError("fetch failed"); },
      () => json(404, { detail: "Not Found" }),
      () => json(200, { authorization_url: "http://issuer.invalid/auth", binding: BINDING, return_path: "/today" }),
      () => json(200, { authorization_url: "https://issuer.invalid/auth", binding: "short", return_path: "/today" }),
    ]) {
      vi.stubGlobal("fetch", vi.fn(async () => answer()));
      const res = await post({ origin: ORIGIN });
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/login?state=unavailable");
      expect(setCookies(res).join("")).not.toContain("datamatic_signin=b");
    }
  });
});

describe("the issuer's return (GET /api/auth/callback)", () => {
  async function callback(query: string, cookie: string | null = `__Host-datamatic_signin=${BINDING}`) {
    const { GET } = await import("@/app/api/auth/callback/route");
    return GET(new NextRequest(`${ORIGIN}/api/auth/callback${query}`, { headers: cookie ? { cookie } : {} }));
  }

  it("refuses a return without this browser's binding, with zero upstream calls", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const [query, cookie] of [
      ["?state=st&code=synthetic-code", null],
      ["?state=st&code=synthetic-code", "__Host-datamatic_signin=short"],
      ["?state=a&state=b&code=synthetic-code", undefined],
      ["?code=synthetic-code", undefined],
      ["?state=st", undefined],
    ] as const) {
      const res = await callback(query, cookie === undefined ? `__Host-datamatic_signin=${BINDING}` : cookie);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/login?state=callback_invalid");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("issues the session cookie only after the API accepts the sign-in, and returns locally", async () => {
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => json(200, { session_token: SESSION, return_path: "/today?outlet=tampines" }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await callback("?state=st-1&code=synthetic-code&session_state=x");
    expect(fetchMock.mock.calls[0]![0]).toBe("http://127.0.0.1:8100/api/v1/auth/callback");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ binding: BINDING, state: "st-1", code: "synthetic-code", error: null });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/today?outlet=tampines");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const cookies = setCookies(res).join("\n");
    expect(cookies).toContain(`__Host-datamatic_session=${SESSION}`);
    expect(cookies).toMatch(/__Host-datamatic_session=[^\n]*HttpOnly/i);
    expect(cookies).toMatch(/__Host-datamatic_session=[^\n]*Secure/i);
    expect(cookies).toMatch(/__Host-datamatic_session=[^\n]*SameSite=strict/i);
    // The binding goes whatever happens: the same return cannot be used twice.
    expect(cookies).toMatch(/__Host-datamatic_signin=;[^\n]*Max-Age=0/i);
    // The code is never put anywhere the browser keeps.
    expect(res.headers.get("location")).not.toContain("synthetic-code");
  });

  it("ignores a non-local return address even from the API", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { session_token: SESSION, return_path: "https://evil.invalid/" })));
    const res = await callback("?state=st&code=synthetic-code");
    expect(res.headers.get("location")).toBe("/today");
  });

  it.each([
    [400, "callback_invalid"],
    [401, "mfa_required"],
    [401, "sign_in_cancelled"],
    [403, "not_authorised"],
    [503, "issuer_unavailable"],
    [503, "unavailable"],
    [500, "something_else"],
  ])("a %i %s refusal issues no session and explains itself", async (status, code) => {
    vi.stubGlobal("fetch", vi.fn(async () => json(status, { status: "error", code, message: "server text", request_id: API_ID })));
    const res = await callback("?state=st&code=synthetic-code");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/login?state=${code === "something_else" ? "unavailable" : code}`);
    const cookies = setCookies(res).join("\n");
    expect(cookies).not.toContain(`__Host-datamatic_session=${SESSION}`);
    expect(cookies).toMatch(/__Host-datamatic_signin=;/);
  });

  it("passes an issuer error on without a code", async () => {
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => json(401, { status: "error", code: "sign_in_cancelled", message: "x", request_id: null }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await callback("?state=st&error=access_denied");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ binding: BINDING, state: "st", code: null, error: "access_denied" });
    expect(res.headers.get("location")).toBe("/login?state=sign_in_cancelled");
  });
});

describe("the signed-in employee (GET /api/auth/session)", () => {
  async function session(cookie?: string) {
    const { GET } = await import("@/app/api/auth/session/route");
    return GET(new NextRequest(`${ORIGIN}/api/auth/session`, { headers: cookie ? { cookie } : {} }));
  }

  it("answers 401 without a well-formed session cookie, with zero upstream calls", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const cookie of [undefined, "__Host-datamatic_session=short", `datamatic_session=${SESSION}`, `atlas_refresh_token=${SESSION}`]) {
      const res = await session(cookie);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store, private");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the API with the session as a header and rotates the cookie when the API does", async () => {
    const rotated = "r".repeat(43);
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => json(200, { employee: {} }, { "x-datamatic-session-rotated": rotated, "x-datamatic-access-version": "3" }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await session(`__Host-datamatic_session=${SESSION}`);
    expect(fetchMock.mock.calls[0]![0]).toBe("http://127.0.0.1:8100/api/v1/me");
    expect(new Headers(fetchMock.mock.calls[0]![1].headers).get("x-datamatic-session")).toBe(SESSION);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-datamatic-session-rotated")).toBeNull();
    expect(res.headers.get("x-datamatic-access-version")).toBe("3");
    expect(setCookies(res).join("")).toContain(`__Host-datamatic_session=${rotated}`);
    expect(res.headers.get("vary")).toBe("Cookie");
  });

  it("clears the cookie when the session has ended, and never calls an outage 'signed out'", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(401, { status: "error", code: "session_ended" })));
    const ended = await session(`__Host-datamatic_session=${SESSION}`);
    expect(ended.status).toBe(401);
    expect(setCookies(ended).join("")).toMatch(/__Host-datamatic_session=;.*Max-Age=0/i);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const down = await session(`__Host-datamatic_session=${SESSION}`);
    expect(down.status).toBe(503);
    expect(setCookies(down)).toEqual([]);
    vi.stubGlobal("fetch", vi.fn(async () => { throw Object.assign(new Error("deadline"), { name: "TimeoutError" }); }));
    expect((await session(`__Host-datamatic_session=${SESSION}`)).status).toBe(504);
  });
});

describe("signing out (POST /api/auth/logout)", () => {
  async function logout(headers: Record<string, string>) {
    const { POST } = await import("@/app/api/auth/logout/route");
    return POST(new NextRequest(`${ORIGIN}/api/auth/logout`, { method: "POST", headers }));
  }

  it("refuses another site, keeping the session, with zero upstream calls", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await logout({ origin: "https://attacker.invalid", cookie: `__Host-datamatic_session=${SESSION}`, "x-datamatic-csrf": CSRF });
    expect(res.status).toBe(403);
    expect(setCookies(res)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("revokes on the server with the CSRF token, then clears the cookie", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => json(200, { status: "signed_out" }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await logout({ origin: ORIGIN, cookie: `__Host-datamatic_session=${SESSION}`, "x-datamatic-csrf": CSRF });
    expect(fetchMock.mock.calls[0]![0]).toBe("http://127.0.0.1:8100/api/v1/auth/sign-out");
    const sent = new Headers(fetchMock.mock.calls[0]![1].headers);
    expect(sent.get("x-datamatic-session")).toBe(SESSION);
    expect(sent.get("x-datamatic-csrf")).toBe(CSRF);
    expect(res.status).toBe(200);
    expect(setCookies(res).join("")).toMatch(/__Host-datamatic_session=;.*Max-Age=0/i);
  });

  it("keeps the session when the API rejects the CSRF token", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    vi.stubGlobal("fetch", vi.fn(async () => json(403, { status: "error", code: "csrf_failed" })));
    const res = await logout({ origin: ORIGIN, cookie: `__Host-datamatic_session=${SESSION}`, "x-datamatic-csrf": "wrong" });
    expect(res.status).toBe(403);
    expect(setCookies(res).join("")).not.toMatch(/Max-Age=0/);
  });

  it("still clears the cookie when the API cannot be reached, and says so", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", ORIGIN);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const res = await logout({ origin: ORIGIN, cookie: `__Host-datamatic_session=${SESSION}`, "x-datamatic-csrf": CSRF });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("sign_out_incomplete");
    expect(setCookies(res).join("")).toMatch(/__Host-datamatic_session=;.*Max-Age=0/i);
  });
});

const ME = {
  employee: { display_name: "Synthetic Manager", role_label: "Outlet manager" },
  capabilities: ["today.read"],
  scopes: [{ capability: "today.read", scope_kind: "outlet", scope_key: "outlet-a", scope_name: "Outlet A" }],
  outlets: [{ outlet_id: "outlet-a", name: "Outlet A", market: "Synthetic", timezone: "UTC", currency: "SGD" }],
  access_version: 4,
  csrf_token: CSRF,
  // DM-05 (contract 1.3.0): which kind of session this is.
  session_kind: "company",
  session: { idle_expires_at: "2027-01-01T00:30:00+00:00", absolute_expires_at: "2027-01-01T12:00:00+00:00" },
};

describe("the client session helpers", () => {
  it("are signed in only on a valid answer; an outage or odd body is never 'signed in'", async () => {
    const { checkSession } = await import("@/lib/auth/company-session");
    expect(await checkSession(async () => json(200, ME))).toEqual({ kind: "ok", me: ME });
    expect(await checkSession(async () => json(401, {}))).toEqual({ kind: "signed_out" });
    expect(await checkSession(async () => json(503, {}))).toEqual({ kind: "unavailable" });
    expect(await checkSession(async () => json(200, { ...ME, csrf_token: undefined }))).toEqual({ kind: "unavailable" });
    expect(await checkSession(async () => json(200, { ...ME, password: "x" }))).toMatchObject({ kind: "ok" });
    expect(await checkSession(async () => { throw new TypeError("offline"); })).toEqual({ kind: "unavailable" });
  });

  it("bound the session check with a deadline", async () => {
    const { checkSession, SESSION_CHECK_TIMEOUT_MS } = await import("@/lib/auth/company-session");
    let signal: AbortSignal | undefined;
    await checkSession(async (_i, init) => { signal = init?.signal ?? undefined; return json(401, {}); });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(SESSION_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it("never replays a sign-out (a write) after a failure", async () => {
    const { signOut } = await import("@/lib/auth/company-session");
    const fetchMock = vi.fn(async () => { throw new TypeError("offline"); });
    expect(await signOut(CSRF, fetchMock)).toBe("incomplete");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const ok = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => json(200, { status: "signed_out" }));
    expect(await signOut(CSRF, ok)).toBe("signed_out");
    expect(new Headers(ok.mock.calls[0]![1]!.headers).get("x-datamatic-csrf")).toBe(CSRF);
  });

  it("holds no credential and persists nothing", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../lib/auth/company-session.ts", import.meta.url), "utf8")
      + readFileSync(new URL("../components/auth/company-session.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|session_token/);
  });
});

describe("the signed-in Today source", () => {
  async function source(answer: (url: string) => Response) {
    const { createSignedInSource } = await import("@/lib/today/signed-in-source");
    const seen = { versions: [] as number[], refused: 0, ended: 0, urls: [] as string[] };
    const s = createSignedInSource(
      { accessVersion: (v) => seen.versions.push(v), refused: () => { seen.refused += 1; }, ended: () => { seen.ended += 1; } },
      { baseUrl: ORIGIN, fetch: (async (input: RequestInfo | URL) => { seen.urls.push(String(input)); return answer(String(input)); }) as typeof fetch },
    );
    return { s, seen };
  }

  it("calls the business proxy, never the API or the preview", async () => {
    const { s, seen } = await source(() => json(404, { status: "error", code: "no_briefing", message: "x", request_id: null }, { "x-datamatic-access-version": "9" }));
    const signal = new AbortController().signal;
    expect(await s.today("outlet-a", signal)).toEqual({ kind: "empty" });
    expect(seen.urls).toEqual(["/api/backend/today?outlet_id=outlet-a"]);
    expect(seen.versions).toEqual([9]);
  });

  it("reports a refusal and an ended session to the session boundary", async () => {
    const signal = new AbortController().signal;
    const refused = await source(() => json(403, { status: "error", code: "scope_not_available", message: "x", request_id: null }));
    expect(await refused.s.today("outlet-a", signal)).toEqual({ kind: "denied" });
    expect(refused.seen.refused).toBe(1);
    const ended = await source(() => json(401, { status: "error", code: "session_ended", message: "x", request_id: null }));
    expect(await ended.s.outlets(signal)).toEqual({ kind: "expired" });
    expect(ended.seen.ended).toBe(1);
  });

  it("accepts an employee with no outlet, and refuses a reply naming a bad outlet ID", async () => {
    const signal = new AbortController().signal;
    const none = await source(() => json(200, { data_label: "sample", viewer: { display_name: "V", role: "R" }, outlets: [], default_outlet_id: null }));
    expect(await none.s.outlets(signal)).toMatchObject({ kind: "ok", data: { outlets: [], default_outlet_id: null } });
    const bad = await source(() => json(200, { data_label: "sample", viewer: { display_name: "V", role: "R" }, outlets: [{ outlet_id: "../x", name: "X", market: "M", timezone: "UTC", currency: "SGD" }], default_outlet_id: null }));
    expect(await bad.s.outlets(signal)).toEqual({ kind: "malformed" });
  });
});

describe("Today's signed-in phases", () => {
  it("shows no figure for an ended session or a day with no briefing", async () => {
    const { TodayController } = await import("@/lib/today/controller");
    const outlets = { data_label: "sample" as const, viewer: { display_name: "V", role: "R" }, outlets: [{ outlet_id: "outlet-a", name: "A", market: "M", timezone: "UTC", currency: "SGD" }], default_outlet_id: "outlet-a" };
    for (const kind of ["empty", "expired"] as const) {
      const c = new TodayController({
        outlets: async () => ({ kind: "ok", data: outlets, requestId: null }),
        today: async () => ({ kind }),
        evidence: async () => ({ kind: "unavailable" }),
      });
      await c.loadOutlets();
      await c.select("outlet-a");
      expect(c.getSnapshot().today).toMatchObject({ phase: kind, data: null });
      expect(c.getSnapshot().evidence).toMatchObject({ subject: null, data: null });
    }
    const ended = new TodayController({
      outlets: async () => ({ kind: "expired" }),
      today: async () => ({ kind: "unavailable" }),
      evidence: async () => ({ kind: "unavailable" }),
    });
    await ended.loadOutlets();
    expect(ended.getSnapshot().outlets).toEqual({ phase: "expired", data: null });
  });
});
