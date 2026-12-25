"use client";

import { useEffect, useState } from "react";
import { HEALTH_CHECKS, type ConnectionResult, type HealthCheckMode } from "@/lib/api/health";
import { useHealthCheckMode } from "@/components/auth/health-check-mode";

/** `reachable`: available. `unreachable`: temporarily unavailable. `recovered`: available again. */
export type ConnectionState = "idle" | "checking" | "reachable" | "unreachable" | "recovered";

/**
 * Says only whether Datamatic's service answers. A reachable service is not a sign-in, and
 * no message names a dependency, an address or a cause.
 */
export const CONNECTION_MESSAGES: Record<Exclude<ConnectionState, "idle">, string> = {
  checking: "Checking the connection…",
  reachable: "Datamatic's service is reachable.",
  unreachable: "Datamatic's service can't be reached right now.",
  recovered: "Datamatic's service is reachable again.",
};

/**
 * The Check connection rules, free of React so they can be tested on their own:
 * one check at a time (repeats are ignored, not queued), only the latest check may change
 * what is shown, a thrown check counts as unavailable, and the first success after an
 * unavailable answer is reported as "recovered".
 */
export class ConnectionChecker {
  private latest = 0;
  private inFlight = false;
  private wasUnavailable = false;

  get running(): boolean {
    return this.inFlight;
  }

  /** Runs `check` unless one is already running. Returns false when the click was ignored. */
  async run(check: () => Promise<ConnectionResult>, show: (state: ConnectionState) => void): Promise<boolean> {
    if (this.inFlight) return false;
    this.inFlight = true;
    const id = ++this.latest;
    // The previous answer is cleared first: a stale "reachable" must never stay on screen.
    show("checking");
    let result: ConnectionResult;
    try {
      result = await check();
    } catch {
      result = { reachable: false, requestId: null };
    }
    if (id !== this.latest) return true; // stale: the mode changed or the page went away
    this.inFlight = false;
    if (result.reachable) {
      show(this.wasUnavailable ? "recovered" : "reachable");
      this.wasUnavailable = false;
    } else {
      show("unreachable");
      this.wasUnavailable = true;
    }
    return true;
  }

  /** Makes any answer still on its way stale and starts afresh. */
  invalidate(): void {
    this.latest += 1;
    this.inFlight = false;
    this.wasUnavailable = false;
  }
}

export function ConnectionCheck({ check }: { check?: () => Promise<ConnectionResult> }) {
  // Liveness or readiness, chosen by server configuration (see HealthCheckModeProvider).
  const mode = useHealthCheckMode();
  const [checker] = useState(() => new ConnectionChecker());
  // What is shown belongs to the mode it was produced for; under any other mode it is idle.
  const [status, setStatus] = useState<{ state: ConnectionState; mode: HealthCheckMode }>({ state: "idle", mode });
  const state = status.mode === mode ? status.state : "idle";

  // A change of mode (or leaving the page) makes any answer still on its way stale.
  useEffect(() => () => checker.invalidate(), [checker, mode]);

  function onCheck() {
    // The button is never `disabled`: a disabled button drops keyboard focus to the page,
    // and the user would lose their place. Repeats while a check runs are ignored instead.
    const forMode = mode;
    void checker.run(check ?? HEALTH_CHECKS[forMode], (next) => setStatus({ state: next, mode: forMode }));
  }

  return (
    <div className="flex flex-col items-center gap-1">
      <button
        type="button"
        onClick={onCheck}
        aria-disabled={state === "checking"}
        aria-describedby="connection-status"
        className="link-quiet rounded px-1 text-[11px] font-medium underline-offset-2 hover:underline aria-disabled:cursor-wait"
      >
        Check connection
      </button>
      <p
        id="connection-status"
        role="status"
        aria-live="polite"
        data-state={state}
        className="min-h-[16px] text-center text-[11px]"
        style={{ color: state === "unreachable" ? "var(--danger)" : "var(--text-secondary)" }}
      >
        {state === "idle" ? "" : CONNECTION_MESSAGES[state]}
      </p>
    </div>
  );
}
