// DM-03: Today's request rules, without a browser. A slow reply for one outlet never
// shows after switching; denial and scope changes clear everything; evidence is bound to
// the reply on screen; retry recovers and keeps the outlet.
import { describe, expect, it } from "vitest";
import { bindingFor, evidenceMatches, subjectsOf, TodayController } from "@/lib/today/controller";
import type { EvidenceBinding, Outcome, TodaySource } from "@/lib/today/source";
import type { EvidenceResponse, OutletsResponse, TodayResponse } from "@/lib/today/schemas";
import { evidenceReply, outletsReply, todayReply } from "./support/today-sample";

interface Pending<T> { resolve: (o: Outcome<T>) => void; signal: AbortSignal; arg: unknown }

/** A source whose every call waits until the test answers it. */
function manualSource() {
  const calls = { outlets: [] as Pending<OutletsResponse>[], today: [] as Pending<TodayResponse>[], evidence: [] as Pending<EvidenceResponse>[] };
  const wait = <T,>(list: Pending<T>[], arg: unknown, signal: AbortSignal) =>
    new Promise<Outcome<T>>((resolve) => list.push({ resolve, signal, arg }));
  const source: TodaySource = {
    outlets: (signal) => wait(calls.outlets, null, signal),
    today: (outletId, signal) => wait(calls.today, outletId, signal),
    evidence: (binding: EvidenceBinding, signal) => wait(calls.evidence, binding, signal),
  };
  return { source, calls };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function readyController() {
  const { source, calls } = manualSource();
  const c = new TodayController(source);
  const outlets = c.loadOutlets();
  calls.outlets[0]!.resolve({ kind: "ok", data: outletsReply(), requestId: null });
  await outlets;
  return { c, calls };
}

describe("scope changes", () => {
  it("a delayed reply for outlet A never appears after switching to B", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    expect(c.getSnapshot().today.phase).toBe("loading");
    const b = c.select("outlet-b");
    expect(calls.today[0]!.signal.aborted).toBe(true);
    calls.today[1]!.resolve({ kind: "ok", data: todayReply("outlet-b"), requestId: null });
    await b;
    // A answers late, as if the abort had not reached it.
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await a;
    const s = c.getSnapshot();
    expect(s.outletId).toBe("outlet-b");
    expect(s.today.data?.scope.outlet_id).toBe("outlet-b");
  });

  it("clears figures and evidence the moment the outlet changes", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await a;
    const ev = c.openEvidence("metric:net_sales");
    calls.evidence[0]!.resolve({ kind: "ok", data: evidenceReply(todayReply("outlet-a"), "metric:net_sales"), requestId: null });
    await ev;
    expect(c.getSnapshot().evidence.phase).toBe("ready");
    void c.select("outlet-b");
    const s = c.getSnapshot();
    expect(s.today).toMatchObject({ phase: "loading", data: null });
    expect(s.evidence).toEqual({ subject: null, phase: "idle", data: null });
  });

  it("a denied outlet shows nothing from any outlet", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await a;
    const d = c.select("outlet-c");
    calls.today[1]!.resolve({ kind: "denied" });
    await d;
    expect(c.getSnapshot().today).toMatchObject({ phase: "denied", data: null });
    expect(c.getSnapshot().evidence.data).toBeNull();
  });

  it("refuses a reply about another outlet, whatever it contains", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-b"), requestId: null });
    await a;
    expect(c.getSnapshot().today).toMatchObject({ phase: "malformed", data: null });
  });
});

describe("evidence binding", () => {
  it("binds to outlet, trading date, snapshot and subject on screen", () => {
    const t = todayReply("outlet-a");
    expect(bindingFor(t, "metric:net_sales")).toEqual({ outletId: "outlet-a", tradingDate: "2027-01-18", snapshotId: "snap-outlet-a-20270118-r1", subject: "metric:net_sales" });
    expect(bindingFor(t, "metric:unknown")).toBeNull();
    expect(bindingFor({ ...t, snapshot: null }, "metric:net_sales")).toBeNull();
    expect([...subjectsOf(t)].sort()).toEqual(["exception:chk-1", "exception:po-1", "metric:average_check", "metric:change_vs_prior_mondays", "metric:covers", "metric:net_sales"]);
  });

  it("refuses evidence for another snapshot, outlet, date or subject", async () => {
    const t = todayReply("outlet-a");
    const b = bindingFor(t, "metric:net_sales")!;
    const good = evidenceReply(t, "metric:net_sales");
    expect(evidenceMatches(good, b)).toBe(true);
    expect(evidenceMatches({ ...good, snapshot: { ...good.snapshot, snapshot_id: "snap-outlet-a-20270118-r2" } }, b)).toBe(false);
    expect(evidenceMatches({ ...good, scope: { ...good.scope, outlet_id: "outlet-b" } }, b)).toBe(false);
    expect(evidenceMatches({ ...good, scope: { ...good.scope, trading_date: "2027-01-11" } }, b)).toBe(false);
    expect(evidenceMatches({ ...good, subject: "metric:covers" }, b)).toBe(false);

    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: t, requestId: null });
    await a;
    const ev = c.openEvidence("metric:net_sales");
    calls.evidence[0]!.resolve({ kind: "ok", data: { ...good, snapshot: { ...good.snapshot, snapshot_id: "snap-outlet-a-20270118-r2", revision: 2 } }, requestId: null });
    await ev;
    expect(c.getSnapshot().evidence).toEqual({ subject: "metric:net_sales", phase: "mismatch", data: null });
  });

  it("an unknown subject is not requested at all", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await a;
    await c.openEvidence("exception:someone-elses");
    expect(calls.evidence).toHaveLength(0);
    expect(c.getSnapshot().evidence.phase).toBe("not_found");
  });

  it("a retry that brings a new snapshot re-reads evidence for the new one", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    const r1 = todayReply("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: r1, requestId: null });
    await a;
    const ev = c.openEvidence("metric:net_sales");
    calls.evidence[0]!.resolve({ kind: "ok", data: evidenceReply(r1, "metric:net_sales"), requestId: null });
    await ev;
    const retry = c.retry();
    expect(c.getSnapshot().evidence).toMatchObject({ subject: "metric:net_sales", data: null });
    const r2 = todayReply("outlet-a", { snapshot: { snapshot_id: "snap-outlet-a-20270118-r2", revision: 2, published_at: "2027-01-19T00:30:00Z" } });
    calls.today[1]!.resolve({ kind: "ok", data: r2, requestId: null });
    await retry;
    await flush();
    expect((calls.evidence[1]!.arg as EvidenceBinding).snapshotId).toBe("snap-outlet-a-20270118-r2");
  });
});

describe("retry and recovery", () => {
  it("keeps the outlet and marks the first good reply after a failure as recovered", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "unavailable" });
    await a;
    expect(c.getSnapshot().today.phase).toBe("unavailable");
    const r = c.retry();
    expect(calls.today[1]!.arg).toBe("outlet-a");
    calls.today[1]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await r;
    expect(c.getSnapshot().today).toMatchObject({ phase: "ready", recovered: true, attempt: 1 });
    c.acknowledgeRecovery();
    expect(c.getSnapshot().today.recovered).toBe(false);
  });

  it("stale figures, then a current reply, count as recovered; offline and malformed are failures", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-a", { status: "stale", snapshot: null, performance: null, attention: [] }), requestId: null });
    await a;
    const r = c.retry();
    calls.today[1]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await r;
    expect(c.getSnapshot().today.recovered).toBe(true);

    const o = c.retry();
    calls.today[2]!.resolve({ kind: "offline" });
    await o;
    expect(c.getSnapshot().today).toMatchObject({ phase: "offline", data: null });
    const m = c.retry();
    calls.today[3]!.resolve({ kind: "malformed" });
    await m;
    expect(c.getSnapshot().today).toMatchObject({ phase: "malformed", data: null });
  });

  it("a first load that succeeds is not 'recovered'", async () => {
    const { c, calls } = await readyController();
    const a = c.select("outlet-a");
    calls.today[0]!.resolve({ kind: "ok", data: todayReply("outlet-a"), requestId: null });
    await a;
    expect(c.getSnapshot().today.recovered).toBe(false);
  });

  it("abortAll abandons everything and starts again from the beginning", async () => {
    const { c, calls } = await readyController();
    void c.select("outlet-a");
    c.abortAll();
    expect(calls.today[0]!.signal.aborted).toBe(true);
    expect(c.getSnapshot().outletId).toBeNull();
  });
});
