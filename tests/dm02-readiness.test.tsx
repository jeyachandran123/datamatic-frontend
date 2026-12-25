// DM-02: data-mode readiness. The server-selected health mode, the same-origin readiness
// route, the typed client, the Check connection rules and the metrics boundary.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const API_ID = "0123456789abcdef0123456789abcdef";
const UNREACHABLE = "Datamatic's service can't be reached right now.";

async function ready() {
  const { GET } = await import("@/app/api/health/ready/route");
  return GET();
}

describe("the health mode is server configuration", () => {
  it.each([
    [undefined, "live"],
    ["live", "live"],
    ["ready", "ready"],
    [" READY ", "ready"],
    ["readiness", "live"],
    ["true", "live"],
  ])("DATAMATIC_HEALTH_CHECK=%j selects %s", async (value, mode) => {
    if (value !== undefined) vi.stubEnv("DATAMATIC_HEALTH_CHECK", value);
    const { healthCheckMode } = await import("@/lib/server/session-config");
    expect(healthCheckMode()).toBe(mode);
  });
});

describe("the readiness route", () => {
  it.each([[undefined], ["live"], ["something-else"]])(
    "is not served in standalone mode (%j): 404 and zero upstream calls",
    async (value) => {
      if (value !== undefined) vi.stubEnv("DATAMATIC_HEALTH_CHECK", value);
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const res = await ready();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ status: "error", code: "not_found", message: "Not found." });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("returns the contract's readiness and the API's request ID in data mode", async () => {
    vi.stubEnv("DATAMATIC_HEALTH_CHECK", "ready");
    const fetchMock = vi.fn(async () => Response.json({ service: "datamatic-api", status: "ready" }, { headers: { "x-request-id": API_ID } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await ready();
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8100/health/ready", expect.objectContaining({ cache: "no-store" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ service: "datamatic-api", status: "ready" });
    expect(res.headers.get("x-request-id")).toBe(API_ID);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("turns the API's not-ready answer into fixed wording with the API's request ID", async () => {
    vi.stubEnv("DATAMATIC_HEALTH_CHECK", "ready");
    const body = { status: "error", code: "not_ready", message: "The service is not ready.", request_id: API_ID };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status: 503, headers: { "x-request-id": API_ID } })));
    const res = await ready();
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ status: "error", code: "not_ready", message: UNREACHABLE });
    expect(res.headers.get("x-request-id")).toBe(API_ID);
    expect(text).not.toMatch(/database|postgres|schema|vector|pool|timeout|127\.0\.0\.1|8100/i);
  });

  it.each([
    ["liveness instead of readiness", () => Response.json({ service: "datamatic-api", status: "live" })],
    ["another service", () => Response.json({ service: "another-api", status: "ready" })],
    ["a field the contract does not allow", () => Response.json({ service: "datamatic-api", status: "ready", db: "x" })],
    ["truncated JSON", () => new Response('{"service": "datamatic-api", "status": ', { status: 200, headers: { "content-type": "application/json" } })],
    ["HTML", () => new Response("<html>synthetic</html>", { status: 200 })],
    ["a JSON array", () => Response.json([{ service: "datamatic-api", status: "ready" }])],
    ["ready with an error status", () => Response.json({ service: "datamatic-api", status: "ready" }, { status: 500 })],
    ["a 503 with another code", () => Response.json({ status: "error", code: "other", message: "m", request_id: null }, { status: 503 })],
    ["a 503 with extra detail", () => Response.json({ status: "error", code: "not_ready", message: "m", request_id: null, detail: "db down" }, { status: 503 })],
    ["a 503 with a foreign request ID", () => Response.json({ status: "error", code: "not_ready", message: "m", request_id: "not-ours" }, { status: 503 })],
    ["a 503 without a body", () => new Response("", { status: 503 })],
  ])("treats %s as unexpected (502), never as ready", async (_label, reply) => {
    vi.stubEnv("DATAMATIC_HEALTH_CHECK", "ready");
    vi.stubGlobal("fetch", vi.fn(async () => reply()));
    const res = await ready();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ status: "error", code: "upstream_unexpected", message: UNREACHABLE });
  });

  it.each([
    ["refused", new TypeError("fetch failed"), 503, "upstream_unavailable"],
    ["timed out", Object.assign(new Error("timeout"), { name: "TimeoutError" }), 504, "upstream_timeout"],
  ])("answers %s with a bounded, typed failure", async (_label, error, status, code) => {
    vi.stubEnv("DATAMATIC_HEALTH_CHECK", "ready");
    vi.stubGlobal("fetch", vi.fn(async () => { throw error; }));
    const res = await ready();
    const text = await res.text();
    expect(res.status).toBe(status);
    expect(JSON.parse(text)).toEqual({ status: "error", code, message: UNREACHABLE });
    expect(text).not.toMatch(/127\.0\.0\.1|8100|fetch failed|TimeoutError/i);
  });

  it("leaves liveness untouched in data mode", async () => {
    vi.stubEnv("DATAMATIC_HEALTH_CHECK", "ready");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ service: "datamatic-api", status: "live" }, { headers: { "x-request-id": API_ID } })));
    const { GET } = await import("@/app/api/health/live/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ service: "datamatic-api", status: "live" });
  });
});

describe("the typed readiness client", () => {
  it("calls the same-origin readiness route and accepts only Datamatic's readiness", async () => {
    const { checkServiceReadiness, HEALTH_CHECKS, checkServiceConnection } = await import("@/lib/api/health");
    const seen: string[] = [];
    const reply = (body: unknown, status = 200): typeof fetch => async (input) => {
      seen.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
      return Response.json(body, { status, headers: { "x-request-id": API_ID } });
    };
    const base = { baseUrl: "http://localhost:3100/api" };
    expect(await checkServiceReadiness({ ...base, fetch: reply({ service: "datamatic-api", status: "ready" }) })).toEqual({ reachable: true, requestId: API_ID });
    expect((await checkServiceReadiness({ ...base, fetch: reply({ service: "datamatic-api", status: "live" }) })).reachable).toBe(false);
    expect((await checkServiceReadiness({ ...base, fetch: reply({ service: "datamatic-api", status: "ready", extra: 1 }) })).reachable).toBe(false);
    expect((await checkServiceReadiness({ ...base, fetch: reply({ status: "error", code: "not_ready", message: UNREACHABLE }, 503) }))).toEqual({ reachable: false, requestId: API_ID });
    expect((await checkServiceReadiness({ ...base, fetch: async () => { throw new TypeError("Failed to fetch"); } })).reachable).toBe(false);
    expect(seen).toEqual(["/api/health/ready", "/api/health/ready", "/api/health/ready", "/api/health/ready"]);
    expect(HEALTH_CHECKS.live).toBe(checkServiceConnection);
    expect(HEALTH_CHECKS.ready).toBe(checkServiceReadiness);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("the Check connection rules", () => {
  it("shows checking, then available, temporarily unavailable and recovered", async () => {
    const { ConnectionChecker, CONNECTION_MESSAGES } = await import("@/components/auth/connection-check");
    const checker = new ConnectionChecker();
    const shown: string[] = [];
    const show = (s: string) => shown.push(s);
    for (const reachable of [true, false, false, true, true]) {
      await checker.run(async () => ({ reachable, requestId: null }), show);
    }
    expect(shown).toEqual([
      "checking", "reachable", "checking", "unreachable", "checking", "unreachable",
      "checking", "recovered", "checking", "reachable",
    ]);
    expect(Object.values(CONNECTION_MESSAGES).join(" ")).not.toMatch(/sign(ed)? in|database|postgres|ready|metrics|grafana|prometheus|error code/i);
  });

  it("ignores repeats while a check runs: one request, not a queue", async () => {
    const { ConnectionChecker } = await import("@/components/auth/connection-check");
    const checker = new ConnectionChecker();
    const pending = deferred<{ reachable: boolean; requestId: null }>();
    const check = vi.fn(() => pending.promise);
    const shown: string[] = [];
    const first = checker.run(check, (s) => shown.push(s));
    expect(await checker.run(check, (s) => shown.push(s))).toBe(false);
    expect(await checker.run(check, (s) => shown.push(s))).toBe(false);
    pending.resolve({ reachable: true, requestId: null });
    await first;
    expect(check).toHaveBeenCalledTimes(1);
    expect(shown).toEqual(["checking", "reachable"]);
  });

  it("ignores a stale answer after the mode changes or the page goes away", async () => {
    const { ConnectionChecker } = await import("@/components/auth/connection-check");
    const checker = new ConnectionChecker();
    const late = deferred<{ reachable: boolean; requestId: null }>();
    const shown: string[] = [];
    const first = checker.run(() => late.promise, (s) => shown.push(s));
    checker.invalidate();
    // A new check can start at once, and only its answer is shown.
    await checker.run(async () => ({ reachable: false, requestId: null }), (s) => shown.push(s));
    late.resolve({ reachable: true, requestId: null });
    await first;
    expect(shown).toEqual(["checking", "checking", "unreachable"]);
  });

  it("treats a check that throws (a malformed reply, an abort) as unavailable", async () => {
    const { ConnectionChecker } = await import("@/components/auth/connection-check");
    const checker = new ConnectionChecker();
    const shown: string[] = [];
    await checker.run(async () => { throw new SyntaxError("Unexpected token"); }, (s) => shown.push(s));
    expect(shown).toEqual(["checking", "unreachable"]);
    expect(checker.running).toBe(false);
  });

  it("renders the same accessible markup in either mode", async () => {
    const { ConnectionCheck } = await import("@/components/auth/connection-check");
    const { HealthCheckModeProvider } = await import("@/components/auth/health-check-mode");
    const live = renderToStaticMarkup(<ConnectionCheck />);
    const data = renderToStaticMarkup(<HealthCheckModeProvider mode="ready"><ConnectionCheck /></HealthCheckModeProvider>);
    expect(data).toBe(live);
    expect(data).toContain('id="connection-status" role="status" aria-live="polite"');
  });

  it("is told the mode by the auth layout, from server configuration only", () => {
    const layout = readFileSync(new URL("../app/(auth)/layout.tsx", import.meta.url), "utf8");
    expect(layout).toContain("healthCheckMode()");
    expect(layout).toMatch(/<HealthCheckModeProvider mode=\{healthMode\}>/);
    const client = readFileSync(new URL("../components/auth/connection-check.tsx", import.meta.url), "utf8");
    expect(client).not.toMatch(/process\.env|NEXT_PUBLIC_/);
  });
});

describe("metrics never leave the private listener", () => {
  async function callProxy(method: string, path: string[]) {
    const mod = await import("@/app/api/backend/[...path]/route");
    const handler = mod[method as "GET" | "POST"] as (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;
    const req = new NextRequest(`http://localhost:3100/api/backend/${path.join("/")}`, { method });
    return handler(req, { params: Promise.resolve({ path }) });
  }

  it.each([
    ["GET", ["metrics"]],
    ["GET", ["..", "metrics"]],
    ["GET", ["..", "..", "metrics"]],
    ["GET", ["health", "ready"]],
    ["POST", ["metrics"]],
  ])("the business proxy refuses %s %j with zero upstream calls", async (method, path) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await callProxy(method, path);
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("no route handler or rewrite can reach a metrics path", () => {
    const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
    expect(config).not.toMatch(/metrics|9464|rewrites\s*\(/);
    for (const route of ["live", "ready"]) {
      const source = readFileSync(new URL(`../app/api/health/${route}/route.ts`, import.meta.url), "utf8");
      expect(source).not.toMatch(/metrics|9464/);
      expect(source).toContain(`\`\${base}/health/${route}\``);
    }
  });
});

describe("the pinned data-mode contract", () => {
  // DM-04: 1.2.0 adds company sign-in, the employee's own access, signed-in Today and access
  // administration. DM-05: 1.3.0 adds Setup (additive). DM-05R-F: 2.0.0, a major version,
  // because DM-05R replaced owner_id and changed connection responses (a paired client
  // upgrade); the URL namespace stays /api/v1. Readiness is unchanged. DM-05A: 2.1.0 adds
  // Workflow health (additive).
  it("is 2.1.0 with readiness, and its checksum and generated types are current", () => {
    const contract = readFileSync(new URL("../contracts/datamatic-api.json", import.meta.url));
    const recorded = readFileSync(new URL("../contracts/datamatic-api.json.sha256", import.meta.url), "utf8").split(/\s+/)[0];
    expect(createHash("sha256").update(contract).digest("hex")).toBe(recorded);
    const doc = JSON.parse(contract.toString());
    expect(doc.info.version).toBe("2.1.0");
    expect(doc.openapi).toMatch(/^3\./);
    expect(Object.keys(doc.paths).sort()).toEqual([
      "/api/v1/admin/employees/{employee_id}/grants",
      "/api/v1/admin/employees/{employee_id}/status",
      "/api/v1/admin/health",
      "/api/v1/auth/callback",
      "/api/v1/auth/sign-in",
      "/api/v1/auth/sign-out",
      "/api/v1/me",
      "/api/v1/outlets",
      "/api/v1/setup/claim",
      "/api/v1/setup/connections",
      "/api/v1/setup/connections/credentials",
      "/api/v1/setup/connections/{connection_id}",
      "/api/v1/setup/connections/{connection_id}/reauthorise",
      "/api/v1/setup/connections/{connection_id}/state",
      "/api/v1/setup/connections/{connection_id}/verify",
      "/api/v1/setup/mappings",
      "/api/v1/setup/mappings/batches",
      "/api/v1/setup/mappings/batches/{batch_id}/confirm",
      "/api/v1/setup/mappings/decisions",
      "/api/v1/setup/mappings/reconciliation",
      "/api/v1/setup/organisation",
      "/api/v1/setup/organisation/nodes",
      "/api/v1/setup/organisation/nodes/{kind}/{key}",
      "/api/v1/setup/organisation/nodes/{kind}/{key}/owner",
      "/api/v1/setup/organisation/nodes/{kind}/{key}/owner-candidates",
      "/api/v1/setup/organisation/nodes/{kind}/{key}/owners",
      "/api/v1/setup/owner-candidates",
      "/api/v1/setup/people",
      "/api/v1/setup/people/assignees",
      "/api/v1/setup/people/{employee_id}/access",
      "/api/v1/setup/status",
      "/api/v1/today",
      "/api/v1/today/evidence",
      "/api/v1/workflows/health",
      "/api/v1/workflows/jobs",
      "/api/v1/workflows/jobs/{job_id}",
      "/api/v1/workflows/jobs/{job_id}/replay",
      "/api/v1/workflows/reviews",
      "/health/live",
      "/health/ready",
    ]);
    const op = doc.paths["/health/ready"].get;
    expect(op.operationId).toBe("getReadyStatus");
    expect(Object.keys(op.responses).sort()).toEqual(["200", "503"]);
    expect(doc.components.schemas.ReadyStatus.additionalProperties).toBe(false);
    const generated = readFileSync(new URL("../lib/api/generated/datamatic-api.ts", import.meta.url), "utf8");
    expect(generated).toContain('"/health/ready"');
    expect(generated).toContain('status: "ready";');
  });
});
