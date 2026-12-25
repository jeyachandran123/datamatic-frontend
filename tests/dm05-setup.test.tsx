/**
 * DM-05: Setup's rules, its client, the proxy's onboarding allowlist and the states its pages
 * render. Interactive journeys (claim, grants, mapping, connections, revocation) run against
 * the real stack in the onboarding journey; these tests pin what must hold without it.
 */

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Schemas } from "@/lib/setup/api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/setup",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("@/components/auth/company-session");
});

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

const ITEM = (over: Partial<Schemas["SetupItem"]>): Schemas["SetupItem"] => ({
  id: "x", label: "X", state: "saved", detail: "d", action: null, step: "organisation", target: null, ...over,
});

const STATUS: Schemas["SetupStatus"] = {
  claimed: true,
  origin: "claimed",
  viewer: "administrator",
  company: { key: "synthetic-group", name: "Synthetic Group", timezone: "Asia/Singapore", currency: "SGD" },
  capabilities: ["organisation.manage", "access.grants.manage"],
  steps: [
    {
      id: "organisation", title: "Organisation", state: "incomplete", summary: "1 of 2 done.", next_owner: "First Admin",
      items: [
        ITEM({ id: "node-outlet-tampines", label: "Tampines", state: "incomplete", detail: "No accountable owner.", action: "Assign an owner", target: "outlet:tampines" }),
        ITEM({ id: "node-outlet-jurong-east", label: "Jurong East", state: "saved", detail: "Active." }),
      ],
    },
    { id: "people", title: "People and access", state: "complete", summary: "Done.", next_owner: null, items: [] },
    {
      id: "mappings", title: "Source mappings", state: "attention", summary: "1 source.", next_owner: "Steward",
      items: [ITEM({ id: "source-pos", label: "pos · till", state: "blocked", detail: "1 unmapped.", action: "Review unmapped codes", step: "mappings", target: "pos:till" })],
    },
    { id: "connections", title: "Connections", state: "not_yours", summary: "IT.", next_owner: "IT administrator", items: [] },
    { id: "review", title: "Review", state: "incomplete", summary: "", next_owner: null, items: [] },
  ],
};

// ── the vocabulary and pure rules ───────────────────────────────────────────────

describe("Setup's rules", () => {
  it("is offered only to people whose access includes part of it", async () => {
    const { setupEligible } = await import("@/lib/setup/model");
    expect(setupEligible(["today.read", "purchasing.supplier.read"])).toBe(false);
    expect(setupEligible([])).toBe(false);
    expect(setupEligible(["today.read", "mapping.review"])).toBe(true);
    expect(setupEligible(["whatsapp.connection.manage"])).toBe(true);
  });

  it("keeps the step in the URL and refuses unknown steps", async () => {
    const { stepFromSearch, stepHref } = await import("@/lib/setup/model");
    expect(stepFromSearch("?step=connections")).toBe("connections");
    expect(stepFromSearch("?step=admin")).toBe("organisation");
    expect(stepFromSearch("")).toBe("organisation");
    expect(stepHref("review")).toBe("/setup?step=review");
  });

  it("gives every item, step, connection and row state its own word", async () => {
    const { CONNECTION_STATES, ITEM_STATES, ROW_STATUSES, STEP_STATES } = await import("@/lib/setup/model");
    for (const table of [ITEM_STATES, STEP_STATES, CONNECTION_STATES, ROW_STATUSES] as Record<string, { word: string }>[]) {
      const words = Object.values(table).map((v) => v.word);
      expect(new Set(words).size).toBe(words.length);
    }
    // "Verified here" and "not verified with the provider" never look alike.
    expect(ITEM_STATES.locally_verified.tone).not.toBe(ITEM_STATES.externally_unverified.tone);
    expect(CONNECTION_STATES.ready_local.meaning).toMatch(/No provider was contacted/);
  });

  it("checks a record draft before sending, and builds parents for every kind", async () => {
    const { emptyNodeDraft, nodeCreateBody, nodeDraftProblems } = await import("@/lib/setup/model");
    const outlet = { ...emptyNodeDraft("outlet"), key: "tampines", name: "Tampines" };
    expect(Object.keys(nodeDraftProblems(outlet)).sort()).toEqual(["parent_brand", "parent_legal_entity", "parent_market"]);
    const ready = { ...outlet, parents: { brand: "b-alpha", legal_entity: "le-1", market: "sg" } };
    expect(nodeDraftProblems(ready)).toEqual({});
    expect(nodeDraftProblems({ ...ready, cutoff: "25:00" })).toHaveProperty("cutoff");
    expect(nodeDraftProblems({ ...ready, key: "Tampines" })).toHaveProperty("key");
    expect(nodeCreateBody(ready, "initial_setup")).toEqual({
      kind: "outlet", key: "tampines", name: "Tampines", parents: ["brand:b-alpha", "legal_entity:le-1", "market:sg"],
      timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00", opens_on: null, reason: "initial_setup",
    });
    const market = { ...emptyNodeDraft("market"), key: "sg", name: "Singapore", parents: { company: "synthetic-group" } };
    expect(nodeCreateBody(market, "initial_setup").parents).toEqual(["company:synthetic-group"]);
    expect(nodeCreateBody(market, "initial_setup").trading_day_cutoff).toBeNull();
    const project = { ...emptyNodeDraft("project"), key: "pj-1", name: "Tampines", parents: { brand: "b", market: "sg" } };
    expect(nodeDraftProblems(project)).toHaveProperty("opensOn");
  });

  it("bounds a mapping file before it is sent", async () => {
    const { MAX_MAPPING_BYTES, mappingFileProblem } = await import("@/lib/setup/model");
    expect(mappingFileProblem("")).toMatch(/empty/);
    expect(mappingFileProblem("a".repeat(MAX_MAPPING_BYTES + 1))).toMatch(/32 KB/);
    // Bytes, not characters: multi-byte text counts in full.
    expect(mappingFileProblem("é".repeat(MAX_MAPPING_BYTES / 2 + 1))).toMatch(/32 KB/);
    expect(mappingFileProblem("source_code\n")).toBeNull();
  });

  it("says Never synced until a sync exists", async () => {
    const { syncWords } = await import("@/lib/setup/model");
    expect(syncWords(null)).toBe("Never synced");
    expect(syncWords(undefined)).toBe("Never synced");
    expect(syncWords("2026-12-23T10:00:00Z")).toBe("Synced");
  });

  it("explains every row reason the API can give", async () => {
    const { ROW_REASONS } = await import("@/lib/setup/model");
    const source = readFileSync(new URL("../contracts/datamatic-api.json", import.meta.url), "utf8");
    expect(source).toContain("MappingRowView");
    for (const reason of ["formula_like_value", "destination_not_available", "ambiguous_code", "duplicate_row", "conflicts_with_current", "no_destination"]) {
      expect(ROW_REASONS[reason]).toBeTruthy();
    }
    expect(ROW_REASONS.destination_not_available).toMatch(/Nothing is guessed from a name/);
  });
});

// ── the setup client ────────────────────────────────────────────────────────────

describe("the setup client", () => {
  const BASE = "https://datamatic.test";
  const observer = () => ({ accessVersion: vi.fn(), refused: vi.fn(), ended: vi.fn() });

  it("calls only setup paths, through the same-origin proxy, with the CSRF token on writes", async () => {
    const { createSetupClient } = await import("@/lib/setup/api");
    const calls: { url: string; init: RequestInit }[] = [];
    const o = observer();
    const client = createSetupClient(o, () => "csrf-token", {
      baseUrl: BASE,
      fetch: async (url, init) => { calls.push({ url: String(url), init: init ?? {} }); return json(200, { status: "claimed", company_key: "k" }, { "x-datamatic-access-version": "7" }); },
    });
    await client.POST("/api/v1/setup/claim", { body: { company_key: "k", company_name: "K", timezone: "Asia/Singapore", currency: "SGD", confirm: true } });
    await client.GET("/api/v1/setup/mappings/reconciliation", { params: { query: { source: "pos", account: "till" } } });
    expect(calls[0]!.url).toBe("/api/backend/setup/claim");
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("x-datamatic-csrf")).toBe("csrf-token");
    expect(headers.get("content-type")).toBe("application/json");
    expect(calls[0]!.init.credentials).toBe("same-origin");
    expect(calls[0]!.init.cache).toBe("no-store");
    expect(calls[1]!.url).toBe("/api/backend/setup/mappings/reconciliation?source=pos&account=till");
    expect(new Headers(calls[1]!.init.headers).get("x-datamatic-csrf")).toBeNull();
    expect(o.accessVersion).toHaveBeenCalledWith(7);
  });

  it("refuses any path outside Setup before anything is sent", async () => {
    const { createSetupClient, settle } = await import("@/lib/setup/api");
    const send = vi.fn();
    const client = createSetupClient(observer(), () => "c", { baseUrl: BASE, fetch: send });
    // @ts-expect-error: not a setup path
    const outcome = await settle(() => client.GET("/api/v1/today"));
    expect(send).not.toHaveBeenCalled();
    expect(outcome.kind).toBe("unavailable");
  });

  it("tells the session about an ended session and a refusal", async () => {
    const { createSetupClient, settle } = await import("@/lib/setup/api");
    const o = observer();
    let status = 401;
    const client = createSetupClient(o, () => "c", { baseUrl: BASE, fetch: async () => json(status, { code: "not_authenticated", message: "Sign in again." }) });
    await settle(() => client.GET("/api/v1/setup/status"));
    status = 403;
    await settle(() => client.GET("/api/v1/setup/status"));
    expect(o.ended).toHaveBeenCalledTimes(1);
    expect(o.refused).toHaveBeenCalledTimes(1);
  });

  it("reports saved only on the API's 200, and classifies everything else", async () => {
    const { createSetupClient, settle } = await import("@/lib/setup/api");
    const answer = { current: json(200, {}) as Response | Error };
    const client = createSetupClient(observer(), () => "c", { baseUrl: BASE, fetch: async () => { const a = answer.current; if (a instanceof Error) throw a; return a; } });
    const run = () => settle(() => client.GET("/api/v1/setup/status"));
    answer.current = json(409, { code: "stale", message: "Newer." });
    expect(await run()).toEqual({ kind: "refused", status: 409, code: "stale", message: "Newer." });
    answer.current = json(422, { detail: [{ loc: ["body"] }] });
    expect(await run()).toEqual({ kind: "refused", status: 422, code: "refused", message: "The request was not valid." });
    answer.current = json(503, { code: "unavailable" });
    expect(await run()).toEqual({ kind: "unavailable" });
    answer.current = json(403, { code: "<script>", message: "x".repeat(400) });
    expect(await run()).toEqual({ kind: "refused", status: 403, code: "refused", message: "This isn't available to you." });
    answer.current = new TypeError("network");
    expect(await run()).toEqual({ kind: "unavailable" });
    vi.stubGlobal("navigator", { onLine: false });
    expect(await run()).toEqual({ kind: "offline" });
  });
});

// ── the proxy's onboarding allowlist ────────────────────────────────────────────

describe("the proxy's onboarding calls", () => {
  const UUID = "0b0c4c1e-1d2f-4a3b-9c8d-7e6f5a4b3c2d";

  it("allows exactly the setup calls, with typed path parameters", async () => {
    const { allowedTarget } = await import("@/lib/server/proxy-policy");
    const ok = (m: string, p: string, q = "") => allowedTarget(m, p.split("/"), new URLSearchParams(q))?.target ?? null;
    expect(ok("GET", "setup/status")).toBe("setup/status");
    expect(ok("POST", "setup/claim")).toBe("setup/claim");
    expect(ok("GET", "setup/claim")).toBeNull();
    expect(ok("POST", `setup/people/${UUID}/access`)).toBe(`setup/people/${UUID}/access`);
    expect(ok("POST", "setup/people/not-a-uuid/access")).toBeNull();
    expect(ok("POST", "setup/organisation/nodes/outlet/tampines")).toBe("setup/organisation/nodes/outlet/tampines");
    expect(ok("POST", "setup/organisation/nodes/warehouse/tampines")).toBeNull();
    expect(ok("POST", "setup/organisation/nodes/outlet/Tampines")).toBeNull();
    expect(ok("POST", `setup/connections/${UUID}/verify`)).toBe(`setup/connections/${UUID}/verify`);
    expect(ok("POST", "setup/connections/../admin/verify")).toBeNull();
    expect(ok("POST", "setup/mappings/preview")).toBeNull();
  });

  it("passes only the declared query keys", async () => {
    const { allowedTarget } = await import("@/lib/server/proxy-policy");
    const t = (p: string, q: string) => allowedTarget("GET", p.split("/"), new URLSearchParams(q))?.target ?? null;
    expect(t("setup/mappings/reconciliation", "source=pos&account=till")).toBe("setup/mappings/reconciliation?source=pos&account=till");
    expect(t("setup/mappings/reconciliation", "source=pos&outlet=x")).toBeNull();
    expect(t("setup/connections/credentials", "provider=gmail")).toBe("setup/connections/credentials?provider=gmail");
    expect(t("setup/connections/credentials", "provider=gmail&provider=outlook")).toBeNull();
    expect(t("setup/status", "debug=1")).toBeNull();
  });

  it("lets only the mapping file exceed the usual write size, and still bounds it", async () => {
    const { ALLOWED_CALLS, MAX_WRITE_BYTES } = await import("@/lib/server/proxy-policy");
    const larger = ALLOWED_CALLS.filter((c) => c.maxBytes !== undefined);
    expect(larger.map((c) => c.path)).toEqual(["setup/mappings/batches"]);
    expect(larger[0]!.maxBytes).toBeGreaterThan(32_768);
    expect(larger[0]!.maxBytes).toBeLessThanOrEqual(65_536);
    expect(MAX_WRITE_BYTES).toBe(16_384);
    for (const c of ALLOWED_CALLS.filter((x) => x.path.startsWith("setup/"))) expect(c.write).toBe(c.method === "POST");
  });

  it("lets sign-in return to a Setup step and nowhere else new", async () => {
    const { safeReturnPath } = await import("@/lib/server/identity");
    expect(safeReturnPath("/setup")).toBe("/setup");
    expect(safeReturnPath("/setup?step=connections")).toBe("/setup?step=connections");
    expect(safeReturnPath("/setup?step=admin")).toBe("/today");
    expect(safeReturnPath("/setup/../admin")).toBe("/today");
    expect(safeReturnPath("//evil.test/setup")).toBe("/today");
  });

  it("lets the sign-in page carry a Setup step through ?next= (one rule, not a second copy)", async () => {
    // DM-05 journey regression: the page kept its own Today-only pattern, so signing in again
    // from /setup?step=connections landed on Today.
    const { RETURN_PATH } = await import("@/lib/auth/return-path");
    expect(RETURN_PATH.test("/setup?step=connections")).toBe(true);
    expect(RETURN_PATH.test("/today?outlet=tampines")).toBe(true);
    expect(RETURN_PATH.test("/setup?step=connections&x=1")).toBe(false);
    const page = readFileSync(new URL("../app/(auth)/login/page.tsx", import.meta.url), "utf8");
    expect(page).toContain("RETURN_PATH.test(candidate)");
    expect(page).not.toMatch(/const NEXT =/);
  });
});

// ── the session ─────────────────────────────────────────────────────────────────

describe("the session kind", () => {
  const ME = {
    employee: { display_name: "First Admin", role_label: "First administrator (pending)" },
    capabilities: [], scopes: [], outlets: [], access_version: 1, csrf_token: "c".repeat(43),
    session: { idle_expires_at: "2027-01-01T00:30:00+00:00", absolute_expires_at: "2027-01-01T12:00:00+00:00" },
  };

  it("is required and only company or setup", async () => {
    const { meSchema } = await import("@/lib/auth/company-session");
    expect(meSchema.safeParse({ ...ME, session_kind: "setup" }).success).toBe(true);
    expect(meSchema.safeParse({ ...ME, session_kind: "company" }).success).toBe(true);
    expect(meSchema.safeParse(ME).success).toBe(false);
    expect(meSchema.safeParse({ ...ME, session_kind: "admin" }).success).toBe(false);
  });

  it("sends a setup session to Setup before anything protected renders", () => {
    const boundary = readFileSync(new URL("../components/auth/company-session.tsx", import.meta.url), "utf8");
    expect(boundary).toMatch(/session_kind === "setup" && window\.location\.pathname !== SETUP_PATH/);
    expect(boundary).toMatch(/leave\(SETUP_PATH\)/);
  });
});

// ── what the pages render ───────────────────────────────────────────────────────

function mockSession(me: Record<string, unknown>) {
  vi.doMock("@/components/auth/company-session", () => ({
    useCompanySession: () => ({
      me: { employee: { display_name: "Synthetic Person", role_label: "Role" }, csrf_token: "c".repeat(43), access_version: 1, capabilities: [], scopes: [], outlets: [], ...me },
      generation: 0,
      observeAccessVersion: () => {}, observeRefusal: () => {}, observeSessionEnded: () => {},
      signOut: () => {}, signingOut: false, recheck: async () => {},
    }),
  }));
}

describe("Setup's pages", () => {
  it("tells a person without setup access that it isn't theirs, and links to Today", async () => {
    mockSession({ session_kind: "company", capabilities: ["today.read"] });
    const { SetupWizard } = await import("@/components/setup/setup-wizard");
    const html = renderToStaticMarkup(<SetupWizard />);
    expect(html).toContain('data-testid="setup-not-available"');
    expect(html).toContain('href="/today"');
    expect(html).not.toContain("setup-step-heading");
  });

  it("shows a loading state, never an early answer, while status loads", async () => {
    mockSession({ session_kind: "company", capabilities: ["organisation.manage"] });
    const { SetupWizard } = await import("@/components/setup/setup-wizard");
    const html = renderToStaticMarkup(<SetupWizard />);
    expect(html).toContain('data-testid="setup-loading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("setup-saved");
  });

  it("gives a designated first administrator no Today link and no steps", async () => {
    mockSession({ session_kind: "setup", capabilities: [] });
    const { SetupWizard } = await import("@/components/setup/setup-wizard");
    const html = renderToStaticMarkup(<SetupWizard />);
    expect(html).toContain("Designated first administrator");
    expect(html).not.toContain('href="/today"');
    expect(html).not.toContain("rail-step-");
  });

  it("lists what is incomplete, why, who owns it, and links each to its fix", async () => {
    const { ReviewList } = await import("@/components/setup/review-step");
    const html = renderToStaticMarkup(<ReviewList status={STATUS} goTo={() => {}} full />);
    expect(html).toContain("No accountable owner.");
    expect(html).toContain("Next step: First Admin.");
    expect(html).toContain('data-testid="fix-node-outlet-tampines"');
    expect(html).toContain('data-testid="fix-source-pos"');
    expect(html).toContain("Another person&#x27;s step");
    expect(html).toContain("2 items need attention");
    // The compact panel shows only open items.
    const panel = renderToStaticMarkup(<ReviewList status={STATUS} goTo={() => {}} />);
    expect(panel).not.toContain("Jurong East");
    expect(panel).toContain("Tampines");
  });

  it("gives someone who can't assign access a notice, not a list of people with dead Access buttons", async () => {
    const { PeopleStep } = await import("@/components/setup/people-step");
    const notMine = { ...STATUS, steps: STATUS.steps.map((s) => (s.id === "people" ? { ...s, state: "not_yours" as const, next_owner: "An administrator" } : s)) };
    const html = renderToStaticMarkup(<PeopleStep client={null as never} status={notMine} refreshStatus={() => {}} focusTarget={null} goTo={() => {}} />);
    expect(html).toContain('data-testid="people-not-yours"');
    expect(html).toContain("Next step: An administrator.");
    expect(html).not.toContain("open-person-");
  });

  it("closes the claim once the installation is claimed", async () => {
    const { ClaimStep } = await import("@/components/setup/claim-step");
    const { createSetupClient } = await import("@/lib/setup/api");
    const client = createSetupClient({ accessVersion: () => {}, refused: () => {}, ended: () => {} }, () => "c", { fetch: vi.fn() });
    const closed = renderToStaticMarkup(<ClaimStep client={client} claimed onClaimed={async () => {}} />);
    expect(closed).toContain('data-testid="claim-closed"');
    expect(closed).not.toContain("claim-submit");
    const open = renderToStaticMarkup(<ClaimStep client={client} claimed={false} onClaimed={async () => {}} />);
    expect(open).toContain('data-testid="claim-submit"');
    expect(open).toContain("administrative access only");
  });

  it("words each failed outcome so nothing looks saved", async () => {
    const { Outcome } = await import("@/components/setup/common");
    const offline = renderToStaticMarkup(<Outcome result={{ kind: "offline" }} onRetry={() => {}} />);
    expect(offline).toContain("Nothing was sent; what you entered is kept.");
    expect(offline).toContain('data-testid="setup-retry"');
    const down = renderToStaticMarkup(<Outcome result={{ kind: "unavailable" }} onRetry={() => {}} />);
    expect(down).toContain("Nothing was confirmed");
    const stale = renderToStaticMarkup(<Outcome result={{ kind: "refused", status: 409, code: "stale", message: "x" }} onReload={() => {}} />);
    expect(stale).toContain("Load the latest version");
    expect(stale).toContain("your changes here are kept");
    const denied = renderToStaticMarkup(<Outcome result={{ kind: "refused", status: 403, code: "not_permitted", message: "This isn't available to you." }} />);
    expect(denied).toContain('data-code="not_permitted"');
    expect(denied).not.toContain("setup-retry");
  });

  it("keeps Today as the home page and offers Setup only to eligible people", () => {
    const home = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
    expect(home).not.toMatch(/setup/i);
    const signedIn = readFileSync(new URL("../components/today/signed-in-today.tsx", import.meta.url), "utf8");
    expect(signedIn).toMatch(/setup=\{setupEligible\(session\.me\.capabilities\)\}/);
  });

  it("never shows a credential value: references are chosen by label", () => {
    const source = readFileSync(new URL("../components/setup/connections-step.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/\.handle\b|test-cred:/);
    expect(source).toMatch(/the value is never (shown|displayed)/);
  });
});
