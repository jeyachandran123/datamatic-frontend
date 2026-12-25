"use client";

/**
 * Today (DM-03): scope and freshness, net sales against the prior four Mondays, the
 * figures under it and what needs attention, each inspectable down to its source line.
 *
 * Reusable: the data source is a prop. The preview build passes the synthetic preview
 * source; DM-04's signed-in page passes the production source, behind company sign-in, grants
 * and row-level security, plus a sign-out control and any notice about changed access. The
 * view never invents a value: whatever the API marks unavailable is shown as unavailable,
 * with the API's reason.
 */

import "./today.css";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { TodayController } from "@/lib/today/controller";
import type { TodaySource } from "@/lib/today/source";
import { formatDateTime, formatLongDate, formatTime } from "@/lib/today/format";
import { gapText } from "@/lib/today/wording";
import { AttentionSection } from "@/components/today/attention";
import { EvidencePanel } from "@/components/today/evidence-panel";
import { PerformanceCard } from "@/components/today/performance";
import { OutletSelect, Rail, TopBar, type SignOutControl } from "@/components/today/shell";
import { EmptyToday, LoadingToday, NoBriefing, RecoveredNotice, StaleToday, TodayFailure } from "@/components/today/states";
import { updateTodayUrl, useTodayUrl } from "@/components/today/url-state";

export function TodayView({ source, signOut, notice, setup, workflows }: { source: TodaySource; signOut?: SignOutControl; notice?: ReactNode; setup?: boolean; workflows?: boolean }) {
  const [controller] = useState(() => new TodayController(source));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const url = useTodayUrl();
  const pushedEvidence = useRef(false);
  const lastTrigger = useRef<string | null>(null);

  useEffect(() => {
    void controller.loadOutlets();
    return () => controller.abortAll();
  }, [controller]);

  // The outlet follows the URL (a reload, a shared link, Back/Forward).
  const outlets = state.outlets.data;
  const targetOutlet = url.outlet ?? outlets?.default_outlet_id ?? null;
  useEffect(() => {
    if (state.outlets.phase !== "ready" || !targetOutlet) return;
    if (targetOutlet !== controller.getSnapshot().outletId) void controller.select(targetOutlet);
  }, [controller, state.outlets.phase, targetOutlet]);

  // Evidence follows the URL too, bound to the Today reply on screen.
  const snapshotId = state.today.data?.snapshot?.snapshot_id ?? null;
  useEffect(() => {
    if (!url.evidence) {
      pushedEvidence.current = false;
      controller.closeEvidence();
      return;
    }
    if (lastTrigger.current === null) lastTrigger.current = url.evidence;
    if (state.today.phase === "ready") void controller.openEvidence(url.evidence);
  }, [controller, url.evidence, state.today.phase, snapshotId]);

  // Back online: try again without being asked.
  useEffect(() => {
    const onOnline = () => { if (controller.getSnapshot().today.phase === "offline") void controller.retry(); };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [controller]);

  const selectOutlet = useCallback((outletId: string) => {
    // Clear first, synchronously: nothing from the previous outlet is on screen for even one frame.
    void controller.select(outletId);
    pushedEvidence.current = false;
    updateTodayUrl({ outlet: outletId, owner: null, evidence: null }, "push");
  }, [controller]);

  const openEvidence = useCallback((subject: string) => {
    lastTrigger.current = subject;
    pushedEvidence.current = true;
    void controller.openEvidence(subject);
    updateTodayUrl({ evidence: subject }, "push");
  }, [controller]);

  const closeEvidence = useCallback(() => {
    controller.closeEvidence();
    if (pushedEvidence.current) {
      pushedEvidence.current = false;
      window.history.back();
    } else {
      updateTodayUrl({ evidence: null }, "replace");
    }
  }, [controller]);

  const restoreFocus = useCallback((event: Event) => {
    event.preventDefault();
    const subject = lastTrigger.current;
    lastTrigger.current = null;
    const trigger = subject ? document.querySelector<HTMLElement>(`[data-evidence-trigger="${CSS.escape(subject)}"]`) : null;
    (trigger ?? document.getElementById("main"))?.focus({ preventScroll: true });
  }, []);

  const retry = useCallback(() => {
    controller.acknowledgeRecovery();
    void controller.retry();
  }, [controller]);

  const today = state.today.data;
  const outletName = outlets?.outlets.find((o) => o.outlet_id === state.outletId)?.name ?? null;
  const market = today?.scope.market ?? outlets?.outlets.find((o) => o.outlet_id === state.outletId)?.market ?? null;
  const ownerFilter = today && url.owner && today.owners.some((o) => o.key === url.owner) ? url.owner : null;
  const evidenceOpen = Boolean(url.evidence) && state.evidence.subject !== null;
  const sample = (outlets?.data_label ?? today?.data_label) === "sample";

  return (
    <div className="dm-root" data-testid="today-root">
      <a href="#main" className="dm-skip">Skip to Today</a>
      <div className="dm-app">
        <Rail viewer={outlets?.viewer ?? null} signOut={signOut} setup={setup} workflows={workflows} />
        <div className="min-w-0">
          <TopBar
            market={market}
            sample={sample}
            viewer={outlets?.viewer ?? null}
            signOut={signOut}
            setup={setup}
            workflows={workflows}
            select={outlets && outlets.outlets.length > 0 ? <OutletSelect outlets={outlets.outlets} value={state.outletId} onChange={selectOutlet} /> : null}
          />
          <main id="main" tabIndex={-1} className="dm-main" aria-busy={state.today.phase === "loading"}>
            <div className="dm-head">
              <div className="min-w-0">
                {today && <p className="dm-eyebrow" data-testid="business-date">{formatLongDate(today.scope.business_date)}</p>}
                <h1 className="dm-h1">Today</h1>
              </div>
              {today && (
                <p className="dm-fresh" data-testid="freshness">
                  <span className={`dm-dot ${today.freshness.status === "stale" ? "dm-dot-warn" : ""}`} aria-hidden="true" />
                  {today.freshness.last_synced_at
                    ? `${today.freshness.status === "stale" ? "Last synced" : "Updated"} ${formatTime(today.freshness.last_synced_at, today.scope.timezone)}`
                    : "Not yet synced"}
                </p>
              )}
            </div>

            {notice}
            {state.today.recovered && <RecoveredNotice onDismiss={() => controller.acknowledgeRecovery()} />}

            {state.outlets.phase === "loading" && <LoadingToday outletName={null} />}
            {state.outlets.phase !== "loading" && state.outlets.phase !== "ready" && (
              <TodayFailure kind={state.outlets.phase} onRetry={() => void controller.loadOutlets()} />
            )}

            {state.outlets.phase === "ready" && outlets && outlets.outlets.length === 0 && <TodayFailure kind="no_outlets" />}
            {state.outlets.phase === "ready" && outlets && outlets.outlets.length > 0 && (
              <>
                {state.today.phase === "loading" && <LoadingToday outletName={outletName} />}
                {(state.today.phase === "denied" || state.today.phase === "malformed" || state.today.phase === "unavailable" || state.today.phase === "offline" || state.today.phase === "expired") && (
                  <TodayFailure kind={state.today.phase} onRetry={retry} />
                )}
                {state.today.phase === "empty" && <NoBriefing outletName={outletName} />}
                {state.today.phase === "ready" && today && (
                  <TodayBody
                    today={today}
                    ownerFilter={ownerFilter}
                    onOwnerChange={(owner) => updateTodayUrl({ owner }, "replace")}
                    onOpen={openEvidence}
                    onRetry={retry}
                  />
                )}
              </>
            )}
          </main>
        </div>
      </div>
      <EvidencePanel
        open={evidenceOpen}
        state={state.evidence}
        onClose={closeEvidence}
        onRetry={() => void controller.retryEvidence()}
        onCloseAutoFocus={restoreFocus}
      />
    </div>
  );
}

function TodayBody({
  today, ownerFilter, onOwnerChange, onOpen, onRetry,
}: {
  today: NonNullable<ReturnType<TodayController["getSnapshot"]>["today"]["data"]>;
  ownerFilter: string | null;
  onOwnerChange: (owner: string | null) => void;
  onOpen: (subject: string) => void;
  onRetry: () => void;
}) {
  if (today.status === "stale") {
    const last = today.freshness.last_synced_at ? formatDateTime(today.freshness.last_synced_at, today.scope.timezone) : null;
    return (
      <section id="performance" tabIndex={-1} className="dm-section" aria-labelledby="performance-heading">
        <h2 id="performance-heading" className="sr-only">Performance</h2>
        <StaleToday lastSync={last} onRetry={onRetry} />
      </section>
    );
  }
  const missing = today.performance?.chart.filter((d) => d.status === "missing").map((d) => d.trading_date) ?? [];
  // A missing comparison day is explained beside the withheld comparison itself; say it once.
  const gaps = today.gaps.filter((g) => g.code !== "no_trading_recorded" && !(g.code === "comparison_day_missing" && today.performance));
  return (
    <>
      <section id="performance" tabIndex={-1} className="dm-section" aria-labelledby="performance-heading">
        <h2 id="performance-heading" className="sr-only">Performance</h2>
        {today.status === "empty" || !today.performance ? (
          <EmptyToday outletName={today.scope.outlet_name} tradingDay={formatLongDate(today.scope.trading_date)} />
        ) : (
          <PerformanceCard today={today} onOpen={onOpen} />
        )}
        {gaps.length > 0 && (
          <div className="dm-notice dm-notice-warn" data-testid="gaps">
            <ul className="dm-gaps">
              {gaps.map((g, i) => <li key={`${g.code}-${i}`}>{gapText(g, g.code === "comparison_day_missing" ? missing : [])}</li>)}
            </ul>
          </div>
        )}
      </section>
      <AttentionSection today={today} ownerFilter={ownerFilter} onOwnerChange={onOwnerChange} onOpen={onOpen} />
    </>
  );
}
