/**
 * DM-05A section 05A.4 (new cases): Workflow health's rules, its client, the proxy's workflow
 * allowlist, and what each state renders. Real runs (an engine stopped and restarted, a retry
 * exhausted, a replay, two replays at once) are proved against the real stack by the workflow
 * journey; these tests pin what must hold without it.
 */

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Component, Health, Job, JobDetail } from "@/lib/workflows/model";

vi.mock("next/navigation", () => ({
  usePathname: () => "/connections/workflow-health",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("@/components/auth/company-session");
});

const JOB_ID = "0b6f3a52-6f1c-4d0e-9a35-1f0f3a1c2d4e";
const AS_OF = "2026-12-24T06:03:00Z";
const NOW = Date.parse(AS_OF);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const part = (key: Component["key"], over: Partial<Component> = {}): Component => ({
  key, title: `Title of ${key}`, state: "up", reason: null,
  checked_at: "2026-12-24T06:02:50Z", changed_at: "2026-12-24T05:00:00Z", last_up_at: "2026-12-24T06:02:50Z", ...over,
});
const PARTS = (["gateway", "engine", "engine_database", "service", "worker", "round_trip"] as const).map((k) => part(k));
const ZERO: Health["queue"] = {
  waiting: 0, in_progress: 0, awaiting_approval: 0, blocked: 0, dead: 0, rejected: 0, failed: 0, unknown: 0,
  accepted: 0, delivered: 0, oldest_waiting_at: null, next_attempt_at: null,
};
const health = (over: Partial<Health> = {}): Health => ({
  as_of: AS_OF, timezone: "Asia/Singapore", simulated: true,
  runtime: { state: "running", summary: "Everything answered the last check.", last_checked_at: "2026-12-24T06:02:50Z", components: PARTS },
  queue: ZERO, last_event_at: "2026-12-24T06:01:00Z", last_delivered_at: null, reviews: 0, connections: [], may_replay: true, ...over,
});
const job = (over: Partial<Job> = {}): Job => ({
  job_id: JOB_ID, state: "dead", reason: { code: "provider_unreachable", title: "Provider unreachable", detail: "The provider could not be reached. Nothing was sent." },
  version: 12, attempts: 5, max_attempts: 5, outlet_key: "tampines", outlet_name: "Tampines", timezone: "Asia/Singapore",
  provider_label: "WhatsApp Business", account_name: "Alpha orders", order_ref: "PO-1182", business_state: "open",
  created_at: "2026-12-24T05:00:00Z", updated_at: "2026-12-24T06:00:00Z", next_attempt_at: null, accepted_at: null, finished_at: null,
  replay: { permitted: true, blocked: null }, ...over,
});

// ── rules ───────────────────────────────────────────────────────────────────────

describe("Workflow health's rules", () => {
  it("is offered only to people who may observe workflows, not to everyone who can set up", async () => {
    const { workflowEligible } = await import("@/lib/workflows/model");
    expect(workflowEligible(["workflow.health.view"])).toBe(true);
    expect(workflowEligible(["workflow.job.replay", "whatsapp.connection.manage", "today.read"])).toBe(false);
  });

  it("gives every state its own word, and never reads an unknown outcome as good", async () => {
    const { JOB_STATES, PART_STATES, RUNTIME } = await import("@/lib/workflows/model");
    for (const table of [JOB_STATES, PART_STATES, RUNTIME] as Record<string, { word: string }>[]) {
      const words = Object.values(table).map((v) => v.word);
      expect(new Set(words).size).toBe(words.length);
    }
    for (const s of ["unknown", "blocked", "dead", "failed", "rejected"] as const) expect(JOB_STATES[s].tone).not.toBe("good");
    expect(RUNTIME.stale.tone).not.toBe("good");
    expect(PART_STATES.stale.word).toBe("Not known");
  });

  it("covers every state and reason in the contract", async () => {
    const { JOB_STATES, REPLAY_REASONS, RUNTIME } = await import("@/lib/workflows/model");
    const doc = JSON.parse(readFileSync(new URL("../contracts/datamatic-api.json", import.meta.url), "utf8")).components.schemas;
    expect(Object.keys(JOB_STATES).sort()).toEqual([...doc.WorkflowJob.properties.state.enum].sort());
    expect(Object.keys(RUNTIME).sort()).toEqual([...doc.Runtime.properties.state.enum].sort());
    expect(REPLAY_REASONS.map(([k]) => k).sort()).toEqual([...doc.ReplayRequest.properties.reason.enum].sort());
  });

  it("measures ages from the server's clock and keeps them readable", async () => {
    const { agoWords, spanWords } = await import("@/lib/workflows/model");
    expect(agoWords("2026-12-24T06:02:40Z", NOW)).toBe("just now");
    expect(agoWords("2026-12-24T06:04:00Z", NOW)).toBe("just now"); // never "in the future"
    expect(agoWords("2026-12-24T05:59:00Z", NOW)).toBe("4 min ago");
    expect(agoWords("2026-12-24T03:33:00Z", NOW)).toBe("2 h 30 min ago");
    expect(agoWords("2026-12-21T06:03:00Z", NOW)).toBe("3 days ago");
    expect(spanWords(-5)).toBe("less than a minute");
    expect(spanWords(86_400)).toBe("1 day");
  });

  it("needs a reason and a confirmation before a replay is sent", async () => {
    const { replayProblems } = await import("@/lib/workflows/model");
    expect(Object.keys(replayProblems({ reason: "", confirmed: false }))).toEqual(["reason", "confirm"]);
    expect(Object.keys(replayProblems({ reason: "because", confirmed: true }))).toEqual(["reason"]);
    expect(replayProblems({ reason: "cause_fixed", confirmed: true })).toEqual({});
  });

  it("keeps one spelling per place, which the sign-in return rule accepts, and refuses anything else", async () => {
    const { placeFromSearch, placeHref } = await import("@/lib/workflows/model");
    const { safeReturnPath } = await import("@/lib/auth/return-path");
    for (const place of [{ show: "attention", job: null }, { show: "waiting", job: null }, { show: "sent", job: JOB_ID }, { show: "attention", job: JOB_ID }] as const) {
      const href = placeHref(place);
      expect(safeReturnPath(href)).toBe(href);
      expect(placeFromSearch(new URL(href, "https://x.test").searchParams)).toEqual(place);
    }
    expect(placeFromSearch(new URLSearchParams("show=everything&job=1%27--"))).toEqual({ show: "attention", job: null });
    for (const bad of ["/connections", "/connections/workflow-health?job=1", "/connections/workflow-health?next=//evil.test", "/connections/workflow-health/../admin"]) {
      expect(safeReturnPath(bad)).toBe("/today");
    }
  });
});

// ── the client and the proxy ────────────────────────────────────────────────────

describe("the workflow client", () => {
  const observer = () => ({ accessVersion: vi.fn(), refused: vi.fn(), ended: vi.fn() });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("sends a replay with the version on screen, the reason, the confirmation and the CSRF token", async () => {
    const { createWorkflowClient } = await import("@/lib/workflows/api");
    const calls: { url: string; init: RequestInit }[] = [];
    const client = createWorkflowClient(observer(), () => "csrf-token", {
      baseUrl: "https://datamatic.test",
      fetch: async (url, init) => { calls.push({ url: String(url), init: init ?? {} }); return reply(200, { job_id: JOB_ID, attempt: 6, version: 13, state: "queued" }); },
    });
    expect(await client.replay(JOB_ID, 12, "cause_fixed")).toMatchObject({ kind: "ok", data: { attempt: 6 } });
    await client.jobs("waiting");
    expect(calls[0]!.url).toBe(`/api/backend/workflows/jobs/${JOB_ID}/replay`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ expected_version: 12, reason: "cause_fixed", confirm: true });
    expect(new Headers(calls[0]!.init.headers).get("x-datamatic-csrf")).toBe("csrf-token");
    expect(calls[1]!.url).toBe("/api/backend/workflows/jobs?show=waiting&limit=50");
    expect(calls[1]!.init.cache).toBe("no-store");
  });

  it("passes on why a replay was refused, and claims nothing when no answer came", async () => {
    const { createWorkflowClient } = await import("@/lib/workflows/api");
    const answer = { current: reply(403, { code: "fresh_sign_in_required", message: "A replay needs a sign-in from the last 15 minutes." }) as Response | Error };
    const client = createWorkflowClient(observer(), () => "c", { baseUrl: "https://datamatic.test", fetch: async () => { if (answer.current instanceof Error) throw answer.current; return answer.current; } });
    expect(await client.replay(JOB_ID, 1, "cause_fixed")).toMatchObject({ kind: "refused", status: 403, code: "fresh_sign_in_required" });
    answer.current = new TypeError("network");
    expect(await client.replay(JOB_ID, 1, "cause_fixed")).toEqual({ kind: "unavailable" });
  });
});

describe("the proxy", () => {
  it("carries exactly the five workflow calls, and nothing of the engine or the service routes", async () => {
    const { ALLOWED_CALLS, allowedTarget } = await import("@/lib/server/proxy-policy");
    const none = new URLSearchParams();
    expect(ALLOWED_CALLS.filter((c) => c.path.startsWith("workflows")).map((c) => `${c.method} ${c.path}`).sort()).toEqual([
      "GET workflows/health", "GET workflows/jobs", "GET workflows/jobs/:id", "GET workflows/reviews", "POST workflows/jobs/:id/replay",
    ]);
    expect(allowedTarget("GET", ["workflows", "jobs"], new URLSearchParams("show=all&limit=50"))?.target).toBe("workflows/jobs?show=all&limit=50");
    expect(allowedTarget("POST", ["workflows", "jobs", JOB_ID, "replay"], none)?.call.write).toBe(true);
    for (const [method, path] of [
      ["GET", ["workflows", "jobs", "1"]], ["POST", ["workflows", "jobs", JOB_ID]], ["DELETE", ["workflows", "jobs", JOB_ID]],
      ["POST", ["internal", "workflow", "intake"]], ["POST", ["workflow", "v1", "intake"]], ["POST", ["webhook", "datamatic-intake"]],
      ["GET", ["rest", "workflows"]], ["GET", ["workflows", "executions"]],
    ] as const) expect(allowedTarget(method, [...path], none), `${method} ${path.join("/")}`).toBeNull();
    expect(allowedTarget("GET", ["workflows", "health"], new URLSearchParams("scope=all"))).toBeNull();
  });
});

// ── what each state renders ─────────────────────────────────────────────────────

describe("the runtime", () => {
  it("shows a stopped engine as stopped, with when it was last up, and never as empty", async () => {
    const { RuntimeCard } = await import("@/components/workflows/workflow-health");
    const down = { state: "down" as const, reason: { code: "unreachable", title: "No answer", detail: "It did not answer the last check." }, last_up_at: "2026-12-24T05:58:00Z" };
    const html = renderToStaticMarkup(<RuntimeCard now={NOW} health={health({
      runtime: { state: "outage", summary: "Workflows are not running. Queued work is kept.", last_checked_at: AS_OF, components: PARTS.map((p) => (p.key === "engine" || p.key === "round_trip" ? { ...p, ...down } : p)) },
    })} />);
    const t = text(html);
    expect(html).toContain('data-state="outage"');
    expect(t).toContain("Workflows are stopped");
    expect(t).toContain("Last up 13:58 SGT, 5 min ago");
    expect(t).toContain("Path not proven");
    expect(t).toContain("None yet"); // no delivery yet is said, not shown as a zero or a dash
  });

  it("calls the engine's database not known, never down, while the engine can't be asked", async () => {
    const { RuntimeCard } = await import("@/components/workflows/workflow-health");
    const unseen = { state: "stale" as const, reason: { code: "engine_down", title: "Not known", detail: "The engine is not answering, so this is not known." }, checked_at: AS_OF, last_up_at: "2026-12-24T05:58:00Z" };
    const html = renderToStaticMarkup(<RuntimeCard now={NOW} health={health({
      runtime: { state: "outage", summary: "Workflows are not running.", last_checked_at: AS_OF, components: PARTS.map((p) => (p.key === "engine_database" ? { ...p, ...unseen } : p)) },
    })} />);
    const row = text(/<li[^>]*data-testid="part-engine_database"[\s\S]*?<\/li>/.exec(html)![0]);
    expect(row).toContain("Not known");
    expect(row).not.toMatch(/\bDown\b/);
    expect(row).toContain("Last up 13:58 SGT, 5 min ago");
    expect(row).not.toContain("Last heard from"); // the check was made just now; it just could not see this part
  });

  it("does not keep saying that workflows run once the figures are no longer current", async () => {
    const { RuntimeCard } = await import("@/components/workflows/workflow-health");
    const t = text(renderToStaticMarkup(<RuntimeCard now={NOW} health={health()} old />));
    expect(t).toContain("Not current");
    expect(t).toContain("Last known: running");
    expect(t).not.toContain("Workflows are running");
  });

  it("says the state is not known when nothing has reported", async () => {
    const { RuntimeCard } = await import("@/components/workflows/workflow-health");
    const t = text(renderToStaticMarkup(<RuntimeCard now={NOW} health={health({
      runtime: { state: "stale", summary: "Nothing has reported recently.", last_checked_at: "2026-12-24T05:00:00Z", components: PARTS.map((p) => ({ ...p, state: "stale" as const, checked_at: "2026-12-24T05:00:00Z" })) },
    })} />));
    expect(t).toContain("Present state not known");
    expect(t).toContain("Last heard from 1 h 3 min ago");
    expect(t).not.toMatch(/\bUp\b/);
  });

  it("draws the parts in the order an update passes them", async () => {
    const { RuntimeCard } = await import("@/components/workflows/workflow-health");
    const html = renderToStaticMarkup(<RuntimeCard now={NOW} health={health()} />);
    const order = [...html.matchAll(/data-testid="part-([a-z_]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["gateway", "engine", "engine_database", "service", "worker", "round_trip"]);
  });
});

describe("counts and failures", () => {
  it("shows a counted zero as zero, and a failed read as not available", async () => {
    const { LoadProblem, QueueCard } = await import("@/components/workflows/workflow-health");
    const zero = text(renderToStaticMarkup(<QueueCard health={health()} now={NOW} />));
    expect(zero).toContain("Nothing is waiting.");
    const failed = renderToStaticMarkup(<LoadProblem problem={{ kind: "unavailable" }} shownFrom={null} onRetry={() => {}} retrying={false} />);
    expect(text(failed)).toContain("That is not the same as an empty queue.");
    expect(text(failed)).not.toMatch(/\b0\b/);
    const kept = text(renderToStaticMarkup(<LoadProblem problem={{ kind: "offline" }} shownFrom="24 Dec 2026 at 14:03 SGT" onRetry={() => {}} retrying={false} />));
    expect(kept).toContain("were loaded on 24 Dec 2026 at 14:03 SGT and may have changed since");
  });

  it("shows a backlog with its age and the next attempt in the outlets' time zone", async () => {
    const { QueueCard } = await import("@/components/workflows/workflow-health");
    const html = renderToStaticMarkup(<QueueCard now={NOW} health={health({ queue: { ...ZERO, waiting: 3, in_progress: 1, dead: 2, oldest_waiting_at: "2026-12-24T05:53:00Z", next_attempt_at: "2026-12-24T06:05:00Z" } })} />);
    const t = text(html);
    expect(html).toContain('data-count="4"');
    expect(t).toContain("The oldest has waited 10 min");
    expect(t).toContain("Next attempt at 14:05 SGT.");
    expect(html).toMatch(/data-testid="count-dead" data-count="2" data-tone="bad"/);
    expect(html).toMatch(/data-testid="count-rejected" data-count="0"(?! data-tone)/);
  });
});

describe("when a waiting message goes next", () => {
  it("counts tries without a limit that replays would pass, and never shows a past time as a plan", async () => {
    const { attemptWords, nextTryWords } = await import("@/lib/workflows/model");
    expect([0, 1, 4].map((attempts) => attemptWords({ attempts }))).toEqual(["Not tried yet", "Tried once", "Tried 4 times"]);
    expect(nextTryWords("2026-12-24T06:05:00Z", "Asia/Singapore", NOW)).toBe("Next try 14:05 SGT");
    expect(nextTryWords("2026-12-24T06:00:00Z", "Asia/Singapore", NOW)).toBe("Next try is due");
  });

  it("says a due attempt waits for the workflows while they are stopped", async () => {
    const { QueueCard } = await import("@/components/workflows/workflow-health");
    const queue = { ...ZERO, waiting: 1, oldest_waiting_at: "2026-12-24T05:53:00Z", next_attempt_at: "2026-12-24T06:00:00Z" };
    const at = (state: "running" | "outage") => text(renderToStaticMarkup(<QueueCard now={NOW} health={health({ queue, runtime: { ...health().runtime, state } })} />));
    expect(at("running")).toContain("The next attempt is due now.");
    expect(at("outage")).toContain("The next attempt waits until workflows run again.");
  });
});

describe("one message", () => {
  const detail = async (over: Partial<Job>) => {
    const { Replay, Summary } = await import("@/components/workflows/job-panel");
    const { createWorkflowClient } = await import("@/lib/workflows/api");
    const client = createWorkflowClient({ accessVersion() {}, refused() {}, ended() {} }, () => "c", { baseUrl: "https://x.test", fetch: vi.fn() });
    const html = renderToStaticMarkup(<><Summary job={job(over)} now={NOW} /><Replay client={client} job={job(over)} signOut={() => {}} onQueued={() => {}} onReload={() => {}} /></>);
    return { html, t: text(html) };
  };

  it("says that delivery never closes the matter, and hides the order from someone who may not read it", async () => {
    const seen = await detail({ state: "delivered", reason: null });
    expect(seen.t).toContain("Still open. Sending or delivering an answer never closes it.");
    expect(seen.t).toContain("Answer about PO-1182");
    const hidden = await detail({ order_ref: null });
    expect(hidden.t).toContain("Answer to a supplier update");
    expect(hidden.t).not.toContain("PO-");
  });

  it("offers a replay only when it is permitted and possible", async () => {
    const { html } = await detail({});
    expect(html).toMatch(/<button[^>]*data-testid="replay-open"/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="replay-open"/);
  });

  it("never offers to send again when the outcome is in doubt, and says why", async () => {
    const { html, t } = await detail({ state: "unknown", replay: { permitted: true, blocked: { code: "outcome_unknown", title: "Outcome unknown", detail: "The message may already have been sent, so it is never sent again on a guess." } } });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="replay-why"[^>]*data-testid="replay-open"/);
    expect(t).toContain("never sent again on a guess");
  });

  it("shows an observer no replay button, only who can give the right", async () => {
    const { html, t } = await detail({ replay: { permitted: false, blocked: null } });
    expect(html).not.toContain("replay-open");
    expect(t).toContain("Replay is a separate right that an access administrator gives.");
  });

  it("lists what happened with its time, zone and actor", async () => {
    const { Timeline } = await import("@/components/workflows/job-panel");
    const d: JobDetail = { as_of: AS_OF, job: job(), timeline: [
      { at: "2026-12-24T05:00:00Z", title: "Approved answer queued", detail: null, attempt: null, actor: "system" },
      { at: "2026-12-24T05:00:02Z", title: "Attempt started", detail: null, attempt: 1, actor: "service" },
    ] };
    const t = text(renderToStaticMarkup(<Timeline detail={d} />));
    expect(t).toContain("24 Dec 2026 at 13:00 SGT · Workflow service · attempt 1");
  });
});

describe("the page itself", () => {
  const source = (name: string) => readFileSync(new URL(`../components/workflows/${name}`, import.meta.url), "utf8");

  it("shows nothing to someone without the right, and asks for nothing", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    vi.doMock("@/components/auth/company-session", () => ({ useCompanySession: () => ({ me: { capabilities: ["today.read"], employee: { display_name: "A B", role_label: "Manager" } } }) }));
    const { WorkflowHealthView } = await import("@/components/workflows/workflow-health");
    const t = text(renderToStaticMarkup(<WorkflowHealthView />));
    expect(t).toContain("Workflow health isn't part of your access");
    expect(t).not.toMatch(/Queue|Runtime/);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("has no refresh timer that would keep an unattended session alive, and never names the engine's address", () => {
    const page = source("workflow-health.tsx");
    const timers = [...page.matchAll(/setInterval\(([^\n]*)/g)].map((m) => m[1]!);
    expect(timers).toHaveLength(1);
    expect(timers[0]).toContain("setElapsed");
    for (const file of ["workflow-health.tsx", "job-panel.tsx"]) expect(source(file)).not.toMatch(/n8n|5678|webhook|localStorage|sessionStorage|dangerouslySetInnerHTML/i);
  });
});
