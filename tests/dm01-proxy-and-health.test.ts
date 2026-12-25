// DM-01: the allowlisted business proxy, the separate health route and the typed client.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const API_ID = "0123456789abcdef0123456789abcdef";

async function callProxy(method: string, path: string[], init: { headers?: Record<string, string>; body?: string } = {}) {
  const mod = await import("@/app/api/backend/[...path]/route");
  const handler = mod[method as "GET" | "POST"] as (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;
  const req = new NextRequest(`https://localhost:3100/api/backend/${path.join("/")}`, { method, ...init });
  return handler(req, { params: Promise.resolve({ path }) });
}

const SESSION = "s".repeat(43);
const CSRF = "c".repeat(43);
const EMPLOYEE = "00000000-0000-4000-8000-000000000001";

describe("the business proxy forwards only what the active pages use", () => {
  it.each([
    ["GET", ["chat", "stream"]],
    ["POST", ["chat", "stream"]],
    ["GET", ["repositories"]],
    ["GET", ["plugins"]],
    ["POST", ["voice", "session"]],
    ["GET", ["auth", "keys"]],
    ["GET", ["auth", "me"]],
    ["POST", ["auth", "register"]],
    ["GET", ["admin", "health"]],
    ["GET", ["admin", "health", "detailed"]],
    ["GET", ["auth", "login"]],
    // DM-04: DM-01's password and Firebase sign-in calls are no longer forwarded at all, and
    // company sign-in never runs through this proxy (app/api/auth/* does it).
    ["POST", ["auth", "login"]],
    ["POST", ["auth", "firebase-login"]],
    ["POST", ["auth", "sign-in"]],
    ["POST", ["auth", "callback"]],
    ["POST", ["auth", "sign-out"]],
    ["GET", ["me"]],
    ["POST", ["outlets"]],
    ["GET", ["admin", "employees", "not-a-uuid", "grants"]],
    ["DELETE", ["admin", "employees", EMPLOYEE, "grants"]],
  ])("refuses %s %j with zero upstream calls", async (method, path) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await callProxy(method, path as string[], { headers: { cookie: `__Host-datamatic_session=${SESSION}` } });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ status: "error", message: "Not found.", detail: "not_found" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses unknown, repeated or malformed query keys", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const qs of ["?outlet_id=a&outlet_id=b", "?outlet_id=tampines&debug=1", "?outlet_id=%3Cx%3E"]) {
      const mod = await import("@/app/api/backend/[...path]/route");
      const req = new NextRequest(`https://localhost:3100/api/backend/today${qs}`, { headers: { cookie: `__Host-datamatic_session=${SESSION}` } });
      const res = await mod.GET(req, { params: Promise.resolve({ path: ["today"] }) });
      expect(res.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers a call without a session with 401, never reaching the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await callProxy("GET", ["outlets"]);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a signed-in read with the session as a header, never as a cookie", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ ok: 1 }, { status: 200, headers: { "x-request-id": API_ID, "set-cookie": "x=1", "x-datamatic-access-version": "7", "cache-control": "public, max-age=600" } }));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await import("@/app/api/backend/[...path]/route");
    const req = new NextRequest("https://localhost:3100/api/backend/today?outlet_id=tampines", {
      headers: { cookie: `__Host-datamatic_session=${SESSION}; other=1`, authorization: "Bearer synthetic" },
    });
    const res = await mod.GET(req, { params: Promise.resolve({ path: ["today"] }) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:8100/api/v1/today?outlet_id=tampines");
    const sent = new Headers(init.headers);
    expect(sent.get("cookie")).toBeNull();
    expect(sent.get("authorization")).toBeNull();
    expect(sent.get("x-datamatic-session")).toBe(SESSION);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe(API_ID);
    expect(res.headers.get("x-datamatic-access-version")).toBe("7");
    expect(res.headers.get("set-cookie")).toBeNull();
    // Whatever the upstream said, a private answer is never stored or shared.
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(res.headers.get("vary")).toBe("Cookie");
  });

  it("turns a rotated session into the new cookie and never passes the token on", async () => {
    const rotated = "r".repeat(43);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 200, headers: { "x-datamatic-session-rotated": rotated } })));
    const res = await callProxy("GET", ["outlets"], { headers: { cookie: `__Host-datamatic_session=${SESSION}` } });
    expect(res.headers.get("x-datamatic-session-rotated")).toBeNull();
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`__Host-datamatic_session=${rotated}`);
    expect(cookie.toLowerCase()).toMatch(/httponly/);
    expect(cookie.toLowerCase()).toMatch(/secure/);
    expect(cookie.toLowerCase()).toMatch(/samesite=strict/);
    expect(cookie.toLowerCase()).not.toMatch(/domain=/);
  });

  it("clears the cookie when the API says the session has ended", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "error", code: "session_ended" }, { status: 401 })));
    const res = await callProxy("GET", ["outlets"], { headers: { cookie: `__Host-datamatic_session=${SESSION}` } });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie") ?? "").toMatch(/__Host-datamatic_session=;.*Max-Age=0/i);
  });

  it("refuses a write from another origin, and forwards one from this app with its CSRF token", async () => {
    vi.stubEnv("DATAMATIC_WEB_ORIGIN", "https://localhost:3100");
    const fetchMock = vi.fn(async () => Response.json({ changed: 1, access_version_changed: true }, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const body = JSON.stringify({ revoke: [], add: [], reason: "transfer" });
    const forged = await callProxy("POST", ["admin", "employees", EMPLOYEE, "grants"], {
      headers: { cookie: `__Host-datamatic_session=${SESSION}`, origin: "https://attacker.invalid", "x-datamatic-csrf": CSRF }, body,
    });
    expect(forged.status).toBe(403);
    const noOrigin = await callProxy("POST", ["admin", "employees", EMPLOYEE, "grants"], {
      headers: { cookie: `__Host-datamatic_session=${SESSION}`, "x-datamatic-csrf": CSRF }, body,
    });
    expect(noOrigin.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    const ok = await callProxy("POST", ["admin", "employees", EMPLOYEE, "grants"], {
      headers: { cookie: `__Host-datamatic_session=${SESSION}`, origin: "https://localhost:3100", "sec-fetch-site": "same-origin", "x-datamatic-csrf": CSRF }, body,
    });
    expect(ok.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get("x-datamatic-csrf")).toBe(CSRF);
  });

  it("answers a hung API with 504 and fixed text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); }));
    const res = await callProxy("GET", ["outlets"], { headers: { cookie: `__Host-datamatic_session=${SESSION}` } });
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ status: "error", message: "Service temporarily unavailable.", detail: "upstream_unavailable" });
  });
});

async function health() {
  const { GET } = await import("@/app/api/health/live/route");
  return GET();
}

describe("the health route", () => {
  // DM-01A: an extra field is no longer dropped and accepted; the contract forbids it (502 below).
  it("returns the contract's liveness and the API's request ID", async () => {
    const fetchMock = vi.fn(async () => Response.json({ service: "datamatic-api", status: "live" }, { headers: { "x-request-id": API_ID } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await health();
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8100/health/live", expect.objectContaining({ cache: "no-store" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ service: "datamatic-api", status: "live" });
    expect(res.headers.get("x-request-id")).toBe(API_ID);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["another service's health", () => Response.json({ status: "ok" }, { headers: { "x-request-id": "not-ours" } })],
    ["the inherited shape", () => Response.json({ status: "ok", service: "datamatic-api" })],
    ["a malformed body", () => new Response("<html>synthetic</html>", { status: 200 })],
    // DM-01A: HTTP 200 with malformed JSON or invalid fields must never pass as healthy.
    ["truncated JSON", () => new Response('{"service": "datamatic-api", "status": ', { status: 200, headers: { "content-type": "application/json" } })],
    ["another service with the right status", () => Response.json({ service: "another-api", status: "live" })],
    ["a field the contract does not allow", () => Response.json({ service: "datamatic-api", status: "live", user: "synthetic" })],
    ["a JSON null", () => Response.json(null)],
    ["a JSON array", () => Response.json([{ service: "datamatic-api", status: "live" }])],
    ["an error status", () => Response.json({ service: "datamatic-api", status: "live" }, { status: 500 })],
  ])("treats %s as unexpected (502)", async (_label, reply) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply()));
    const res = await health();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ status: "error", code: "upstream_unexpected", message: "Datamatic's service can't be reached right now." });
    expect(res.headers.get("x-request-id")).toBeNull();
  });

  it.each([
    ["refused", new TypeError("fetch failed"), 503, "upstream_unavailable"],
    ["timed out", Object.assign(new Error("timeout"), { name: "TimeoutError" }), 504, "upstream_timeout"],
  ])("answers %s with a bounded, typed failure", async (_label, error, status, code) => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw error; }));
    const res = await health();
    const text = await res.text();
    expect(res.status).toBe(status);
    const body = JSON.parse(text);
    expect(body.code).toBe(code);
    expect(body.message).toBe("Datamatic's service can't be reached right now.");
    expect(Object.keys(body).sort()).toEqual(["code", "message", "status"]);
    expect(text).not.toMatch(/127\.0\.0\.1|8100|fetch failed|TimeoutError/i);
  });
});

describe("the typed client", () => {
  it("calls the same-origin health route and accepts only Datamatic's liveness", async () => {
    const { checkServiceConnection } = await import("@/lib/api/health");
    const seen: string[] = [];
    const reply = (body: unknown, status = 200): typeof fetch => async (input) => {
      seen.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
      return Response.json(body, { status, headers: { "x-request-id": API_ID } });
    };
    const base = { baseUrl: "http://localhost:3100/api" };
    expect(await checkServiceConnection({ ...base, fetch: reply({ service: "datamatic-api", status: "live" }) })).toEqual({ reachable: true, requestId: API_ID });
    expect((await checkServiceConnection({ ...base, fetch: reply({ status: "ok" }) })).reachable).toBe(false);
    expect((await checkServiceConnection({ ...base, fetch: reply({ service: "datamatic-api", status: "live", extra: 1 }) })).reachable).toBe(false);
    const truncated: typeof fetch = async () => new Response('{"service": "datamatic-api"', { status: 200, headers: { "content-type": "application/json" } });
    expect((await checkServiceConnection({ ...base, fetch: truncated })).reachable).toBe(false);
    expect((await checkServiceConnection({ ...base, fetch: reply({ code: "x" }, 503) })).reachable).toBe(false);
    expect((await checkServiceConnection({ ...base, fetch: async () => { throw new TypeError("Failed to fetch"); } })).reachable).toBe(false);
    expect(seen).toEqual(["/api/health/live", "/api/health/live", "/api/health/live", "/api/health/live"]);
  });

  it("matches the pinned contract, whose checksum and generated types are current", async () => {
    const contract = readFileSync(new URL("../contracts/datamatic-api.json", import.meta.url));
    const recorded = readFileSync(new URL("../contracts/datamatic-api.json.sha256", import.meta.url), "utf8").split(/\s+/)[0];
    expect(createHash("sha256").update(contract).digest("hex")).toBe(recorded);
    const schema = JSON.parse(contract.toString()).components.schemas.LiveStatus;
    expect(schema.required).toEqual(["service", "status"]);
    const { isLiveStatus } = await import("@/lib/api/health");
    expect(isLiveStatus({ service: schema.properties.service.const, status: schema.properties.status.const })).toBe(true);
    const generated = readFileSync(new URL("../lib/api/generated/datamatic-api.ts", import.meta.url), "utf8");
    expect(generated).toContain('status: "live";');
    expect(generated).toContain('"/health/live"');
  });
});
