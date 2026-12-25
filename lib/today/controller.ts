/**
 * Today's request state, without the DOM (DM-03).
 *
 * Rules this class enforces, each covered by tests/dm03-today-controller.test.ts:
 * - Changing outlet clears figures, evidence and any reply in flight at once. Every
 *   request carries a sequence number; a reply for an older sequence is dropped, so a slow
 *   reply for outlet A can never appear after switching to B. The old request is aborted.
 * - A denied outlet shows nothing from any outlet.
 * - Evidence is bound to the outlet, trading date, snapshot and subject on screen. A reply
 *   for anything else is refused ("mismatch") and never shown against the older value.
 * - Retry keeps the outlet (filters live in the URL and are untouched). The first good
 *   reply after a failure, or after stale figures, is marked `recovered`.
 * - Nothing is cached across outlets: the controller holds only the current reply.
 * - DM-04: an ended session ("expired") and a day with no published briefing ("empty") are
 *   their own phases; neither shows any figure.
 */

import type { EvidenceResponse, TodayResponse } from "@/lib/today/schemas";
import type { EvidenceBinding, FailureKind, Outcome, OutletsView, TodaySource } from "@/lib/today/source";

export type TodayPhase = "idle" | "loading" | "ready" | Exclude<FailureKind, "aborted" | "mismatch" | "not_found">;
export type EvidencePhase = "idle" | "loading" | "ready" | Exclude<FailureKind, "aborted">;
export type OutletsPhase = "loading" | "ready" | "malformed" | "unavailable" | "offline" | "denied" | "expired";

export interface TodayState {
  outlets: { phase: OutletsPhase; data: OutletsView | null };
  outletId: string | null;
  today: { phase: TodayPhase; data: TodayResponse | null; recovered: boolean; attempt: number };
  evidence: { subject: string | null; phase: EvidencePhase; data: EvidenceResponse | null };
}

const INITIAL: TodayState = {
  outlets: { phase: "loading", data: null },
  outletId: null,
  today: { phase: "idle", data: null, recovered: false, attempt: 0 },
  evidence: { subject: null, phase: "idle", data: null },
};

/** Every subject a manager can inspect on this Today reply. */
export function subjectsOf(today: TodayResponse | null): Set<string> {
  const out = new Set<string>();
  if (!today) return out;
  const p = today.performance;
  if (p) for (const f of [p.net_sales, p.covers, p.average_check, p.comparison]) out.add(f.subject);
  for (const item of today.attention) out.add(item.subject);
  return out;
}

export function bindingFor(today: TodayResponse | null, subject: string): EvidenceBinding | null {
  if (!today?.snapshot || !subjectsOf(today).has(subject)) return null;
  return { outletId: today.scope.outlet_id, tradingDate: today.scope.trading_date, snapshotId: today.snapshot.snapshot_id, subject };
}

/** True only when the evidence reply is for exactly what was asked. */
export function evidenceMatches(evidence: EvidenceResponse, binding: EvidenceBinding): boolean {
  return (
    evidence.scope.outlet_id === binding.outletId &&
    evidence.scope.trading_date === binding.tradingDate &&
    evidence.snapshot.snapshot_id === binding.snapshotId &&
    evidence.subject === binding.subject &&
    evidence.calculation.subject === binding.subject
  );
}

const FAILING: ReadonlySet<TodayPhase> = new Set(["malformed", "unavailable", "offline"]);

export class TodayController {
  private state: TodayState = INITIAL;
  private listeners = new Set<() => void>();
  private seq = 0;
  private evidenceSeq = 0;
  private todayAbort: AbortController | null = null;
  private evidenceAbort: AbortController | null = null;
  private outletsAbort: AbortController | null = null;
  private evidenceBinding: EvidenceBinding | null = null;

  constructor(private readonly source: TodaySource) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): TodayState => this.state;

  private set(next: TodayState) {
    this.state = next;
    for (const l of this.listeners) l();
  }

  async loadOutlets(): Promise<void> {
    this.outletsAbort?.abort();
    const abort = (this.outletsAbort = new AbortController());
    this.set({ ...this.state, outlets: { phase: "loading", data: null } });
    const result = await this.source.outlets(abort.signal);
    if (abort.signal.aborted || result.kind === "aborted") return;
    if (result.kind === "ok") this.set({ ...this.state, outlets: { phase: "ready", data: result.data } });
    else {
      const phase: OutletsPhase =
        result.kind === "offline" || result.kind === "malformed" || result.kind === "denied" || result.kind === "expired" ? result.kind : "unavailable";
      this.set({ ...this.state, outlets: { phase, data: null } });
    }
  }

  /** Scope change: everything from the previous outlet goes, before the new request starts. */
  select(outletId: string): Promise<void> {
    return this.load(outletId, false);
  }

  /** Same outlet again. Marks the first good reply after a failure or stale figures as recovered. */
  retry(): Promise<void> {
    if (!this.state.outletId) return Promise.resolve();
    const { phase, data } = this.state.today;
    const wasFailing = FAILING.has(phase) || data?.status === "stale";
    return this.load(this.state.outletId, wasFailing);
  }

  private async load(outletId: string, wasFailing: boolean): Promise<void> {
    const seq = ++this.seq;
    this.todayAbort?.abort();
    this.cancelEvidence();
    const abort = (this.todayAbort = new AbortController());
    const sameOutlet = outletId === this.state.outletId;
    const keepSubject = sameOutlet ? this.state.evidence.subject : null;
    this.set({
      ...this.state,
      outletId,
      today: { phase: "loading", data: null, recovered: false, attempt: sameOutlet ? this.state.today.attempt + 1 : 0 },
      evidence: { subject: keepSubject, phase: keepSubject ? "loading" : "idle", data: null },
    });
    const result: Outcome<TodayResponse> = await this.source.today(outletId, abort.signal);
    if (seq !== this.seq || abort.signal.aborted || result.kind === "aborted") return;
    if (result.kind === "ok") {
      if (result.data.scope.outlet_id !== outletId) {
        // A reply about some other outlet is never shown, whatever it contains.
        this.set({ ...this.state, today: { ...this.state.today, phase: "malformed", data: null } });
        return;
      }
      const recovered = wasFailing && result.data.status !== "stale";
      this.set({ ...this.state, today: { ...this.state.today, phase: "ready", data: result.data, recovered } });
      if (keepSubject) void this.openEvidence(keepSubject, true);
      return;
    }
    const phase: TodayPhase =
      result.kind === "denied" || result.kind === "malformed" || result.kind === "offline" || result.kind === "expired" || result.kind === "empty"
        ? result.kind
        : "unavailable";
    this.set({
      ...this.state,
      today: { ...this.state.today, phase, data: null },
      evidence: { subject: null, phase: "idle", data: null },
    });
  }

  private cancelEvidence() {
    this.evidenceSeq++;
    this.evidenceAbort?.abort();
    this.evidenceAbort = null;
    this.evidenceBinding = null;
  }

  /** Opens (or re-reads) the evidence for one subject of the Today reply on screen. */
  async openEvidence(subject: string, force = false): Promise<void> {
    const binding = bindingFor(this.state.today.data, subject);
    const current = this.evidenceBinding;
    if (
      !force && current && binding && this.state.evidence.subject === subject &&
      current.snapshotId === binding.snapshotId && current.outletId === binding.outletId &&
      (this.state.evidence.phase === "loading" || this.state.evidence.phase === "ready")
    ) return;
    this.cancelEvidence();
    if (!binding) {
      this.set({ ...this.state, evidence: { subject, phase: "not_found", data: null } });
      return;
    }
    const seq = this.evidenceSeq;
    const abort = (this.evidenceAbort = new AbortController());
    this.evidenceBinding = binding;
    this.set({ ...this.state, evidence: { subject, phase: "loading", data: null } });
    const result = await this.source.evidence(binding, abort.signal);
    if (seq !== this.evidenceSeq || abort.signal.aborted || result.kind === "aborted") return;
    if (result.kind === "ok") {
      if (!evidenceMatches(result.data, binding)) {
        this.set({ ...this.state, evidence: { subject, phase: "mismatch", data: null } });
        return;
      }
      this.set({ ...this.state, evidence: { subject, phase: "ready", data: result.data } });
      return;
    }
    this.set({ ...this.state, evidence: { subject, phase: result.kind, data: null } });
  }

  retryEvidence(): Promise<void> {
    const subject = this.state.evidence.subject;
    return subject ? this.openEvidence(subject, true) : Promise.resolve();
  }

  closeEvidence(): void {
    if (this.state.evidence.subject === null && this.state.evidence.phase === "idle") return;
    this.cancelEvidence();
    this.set({ ...this.state, evidence: { subject: null, phase: "idle", data: null } });
  }

  /** Clears the recovered notice once it has been read or acted on. */
  acknowledgeRecovery(): void {
    if (!this.state.today.recovered) return;
    this.set({ ...this.state, today: { ...this.state.today, recovered: false } });
  }

  /** Abandons everything in flight. Subscribers stay: React may mount the view again. */
  abortAll(): void {
    this.seq++;
    this.cancelEvidence();
    this.todayAbort?.abort();
    this.outletsAbort?.abort();
    // Nothing half-loaded survives: a later mount starts from the beginning.
    this.set(INITIAL);
  }
}
