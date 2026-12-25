"use client";

import { AlertTriangle, CircleSlash, CloudOff, FileWarning, Inbox, LockKeyhole, RefreshCw, ServerCrash, ShieldCheck } from "lucide-react";
import { TODAY_FAILURES } from "@/lib/today/wording";

export function LoadingToday({ outletName }: { outletName: string | null }) {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-6" data-testid="today-loading">
      <span className="sr-only">Loading Today{outletName ? ` for ${outletName}` : ""}…</span>
      <div className="dm-card" aria-hidden="true">
        <div className="dm-card-head"><div className="dm-skeleton h-4 w-48" /><div className="dm-skeleton h-6 w-40" /></div>
        <div className="dm-card-body dm-perf">
          <div className="flex flex-col gap-3"><div className="dm-skeleton h-4 w-24" /><div className="dm-skeleton h-12 w-56" /><div className="dm-skeleton h-4 w-44" /><div className="dm-skeleton mt-6 h-16 w-full" /></div>
          <div className="dm-skeleton h-[220px] w-full" />
        </div>
      </div>
      <div className="dm-card" aria-hidden="true"><div className="dm-state"><div className="dm-skeleton h-5 w-40" /><div className="dm-skeleton h-14 w-full" /><div className="dm-skeleton h-14 w-full" /></div></div>
    </div>
  );
}

const ICONS = { denied: CircleSlash, malformed: FileWarning, unavailable: ServerCrash, offline: CloudOff, expired: LockKeyhole, no_outlets: CircleSlash } as const;
const NO_RETRY: ReadonlySet<string> = new Set(["denied", "expired", "no_outlets"]);

export function TodayFailure({
  kind, onRetry, retrying,
}: {
  kind: keyof typeof TODAY_FAILURES;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const Icon = ICONS[kind];
  const text = TODAY_FAILURES[kind];
  return (
    <div className={`dm-card dm-state ${NO_RETRY.has(kind) ? "" : "dm-state-bad"}`} role="alert" data-testid={`today-${kind}`}>
      <Icon className="dm-state-icon size-6" aria-hidden="true" />
      <h2 className="dm-state-title">{text.title}</h2>
      <p className="dm-muted dm-small">{text.body}</p>
      {onRetry && !NO_RETRY.has(kind) && (
        <button type="button" className="dm-btn" onClick={onRetry} disabled={retrying} data-testid="today-retry">
          <RefreshCw className="size-4" aria-hidden="true" /> Try again
        </button>
      )}
    </div>
  );
}

export function StaleToday({ lastSync, onRetry }: { lastSync: string | null; onRetry: () => void }) {
  return (
    <div className="dm-card dm-state dm-state-warn" role="alert" data-testid="today-stale">
      <AlertTriangle className="dm-state-icon size-6" aria-hidden="true" />
      <h2 className="dm-state-title">These figures are out of date.</h2>
      <p className="dm-muted dm-small">
        {lastSync ? `The last sync was ${lastSync}. ` : "No sync has been recorded. "}
        Figures are hidden until a current sync arrives, so nothing old is shown as today&apos;s.
      </p>
      <button type="button" className="dm-btn" onClick={onRetry} data-testid="today-retry">
        <RefreshCw className="size-4" aria-hidden="true" /> Check again
      </button>
    </div>
  );
}

export function EmptyToday({ outletName, tradingDay }: { outletName: string; tradingDay: string }) {
  return (
    <div className="dm-card dm-state" data-testid="today-empty">
      <Inbox className="dm-state-icon size-6" aria-hidden="true" />
      <h2 className="dm-state-title">No trading recorded</h2>
      <p className="dm-muted dm-small">{outletName} has no POS close for {tradingDay}. Nothing is estimated in its place.</p>
    </div>
  );
}

/** DM-04: signed in, the outlet is allowed, and nothing has been published for it yet. */
export function NoBriefing({ outletName }: { outletName: string | null }) {
  return (
    <div className="dm-card dm-state" data-testid="today-no-briefing">
      <Inbox className="dm-state-icon size-6" aria-hidden="true" />
      <h2 className="dm-state-title">No briefing yet</h2>
      <p className="dm-muted dm-small">
        {outletName ?? "This outlet"} has no published Today briefing yet. Nothing is estimated or filled in while it&apos;s missing.
      </p>
    </div>
  );
}

/** DM-04: this employee's access changed; the view started again from the new scope. */
export function ScopeChangedNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="dm-notice dm-notice-warn" role="status" data-testid="scope-changed">
      <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
      <span>Your access changed. Today now shows only the outlets you can open, and anything from before was cleared.</span>
      <button type="button" className="dm-button-reset dm-link dm-notice-action" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

export function RecoveredNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="dm-notice dm-notice-good" role="status" data-testid="today-recovered">
      <span>Today is up to date again.</span>
      <button type="button" className="dm-button-reset dm-link dm-notice-action" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
