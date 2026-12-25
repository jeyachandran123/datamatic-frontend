"use client";

/**
 * DM-05A: Workflow health. For the people who keep supplier updates and approved answers
 * moving: is the runtime working, what is waiting, what is stuck and why, and (with a
 * separate right) one new audited attempt.
 *
 * What it never does:
 * - show a zero, an "up" or an empty list that the API did not just count. When a read fails
 *   the last figures stay, marked with their time, or nothing is shown and the page says so;
 * - call the workflow engine. The API answers from Datamatic's own records, so this page and
 *   Today work while the engine is stopped;
 * - refresh on a timer: a request would keep an unattended session alive past its idle limit.
 *   It refreshes when someone returns to it or asks, says how old it is, and follows a replay
 *   for a few seconds because the person has just acted.
 */

import "@/components/today/today.css";
import "@/components/setup/setup.css";
import "./workflows.css";
import { ChevronRight, CloudOff, Loader2, RefreshCw, ServerCrash } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCompanySession } from "@/components/auth/company-session";
import { Loading, StateBadge, useResource } from "@/components/setup/common";
import { NavSheet, Rail, type NavPage } from "@/components/today/shell";
import { ScopeChangedNotice } from "@/components/today/states";
import { ThemeToggle } from "@/components/today/theme-toggle";
import { formatDateTime, formatTime } from "@/lib/today/format";
import { setupEligible } from "@/lib/setup/model";
import { createWorkflowClient, type Result } from "@/lib/workflows/api";
import {
  JOB_STATES, OLD_AFTER_MS, PART_PURPOSE, PART_STATES, RUNTIME, SHOWS,
  agoWords, attemptWords, jobTitle, nextTryWords, pathParts, placeFromSearch, placeHref, showCounts, spanWords, workflowEligible,
  type Component, type Health, type Job, type Place, type Review, type Show,
} from "@/lib/workflows/model";
import { JobPanel } from "./job-panel";

const PAGE: NavPage = {
  id: "workflows",
  sections: [
    { id: "runtime", label: "Runtime" },
    { id: "queue", label: "Queue" },
    { id: "messages", label: "Messages" },
    { id: "accounts", label: "Accounts" },
    { id: "held", label: "Held for review" },
  ],
};

type Problem = Exclude<Result<unknown>, { kind: "ok" }>;

/** The server's clock, carried forward by this device's elapsed time (never its wall clock). */
export function useServerNow(asOf: string | null): number {
  const anchor = useMemo(() => ({ server: asOf ? Date.parse(asOf) : 0, local: typeof performance === "undefined" ? 0 : performance.now() }), [asOf]);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    setElapsed(0);
    // Redraws the ages on screen. It sends nothing.
    const tick = setInterval(() => setElapsed(performance.now() - anchor.local), 15_000);
    return () => clearInterval(tick);
  }, [anchor]);
  return anchor.server + elapsed;
}

function usePlace(): [Place, (next: Place, mode: "push" | "replace") => void] {
  const params = useSearchParams();
  const place = useMemo(() => placeFromSearch(params), [params]);
  const go = useCallback((next: Place, mode: "push" | "replace") => {
    if (mode === "push") window.history.pushState(null, "", placeHref(next));
    else window.history.replaceState(null, "", placeHref(next));
  }, []);
  return [place, go];
}

export function WorkflowHealthView() {
  const session = useCompanySession();
  const { me } = session;
  if (!workflowEligible(me.capabilities)) return <NotForYou />;
  return <Signed />;
}

function Signed() {
  const session = useCompanySession();
  const { me } = session;
  const client = useMemo(
    () => createWorkflowClient(
      { accessVersion: session.observeAccessVersion, refused: session.observeRefusal, ended: session.observeSessionEnded },
      () => me.csrf_token,
    ),
    [session.observeAccessVersion, session.observeRefusal, session.observeSessionEnded, me.csrf_token],
  );
  const [place, go] = usePlace();
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  const health = useResource(client.health, [client, round]);
  const reviews = useResource(client.reviews, [client, round]);
  const now = useServerNow(health.data?.as_of ?? null);
  const pushed = useRef(false);
  const trigger = useRef<string | null>(null);

  // Coming back to the page shows the present state, not the state when it was left.
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", back);
    };
  }, [refresh]);

  const open = (id: string) => {
    trigger.current = id;
    pushed.current = true;
    go({ ...place, job: id }, "push");
  };
  const close = useCallback(() => {
    if (pushed.current) { pushed.current = false; window.history.back(); }
    else go({ ...place, job: null }, "replace");
  }, [go, place]);
  const restoreFocus = useCallback((event: Event) => {
    event.preventDefault();
    const row = trigger.current ? document.querySelector<HTMLElement>(`[data-job="${CSS.escape(trigger.current)}"]`) : null;
    // A replayed message may have left this list: land on the list's own heading instead.
    (row ?? document.getElementById("messages") ?? document.getElementById("main"))?.focus({ preventScroll: Boolean(row) });
  }, []);

  const data = health.data;
  const problem = health.problem;
  const tz = data?.timezone ?? "UTC";
  const old = data ? now - Date.parse(data.as_of) > OLD_AFTER_MS : false;
  const viewer = { display_name: me.employee.display_name, role: me.employee.role_label ?? "" };
  const nav = {
    viewer,
    signOut: { onSignOut: session.signOut, signingOut: session.signingOut },
    setup: setupEligible(me.capabilities),
    workflows: true,
    page: PAGE,
  };

  return (
    <div className="dm-root dm-setup dm-wf" data-testid="workflows-root">
      <a href="#main" className="dm-skip">Skip to workflow health</a>
      <div className="dm-app">
        <Rail {...nav} />
        <div className="min-w-0">
          <header className="dm-topbar">
            <NavSheet {...nav} />
            <div className="dm-topbar-scope">
              <span className="dm-crumb">Connections <span className="dm-crumb-sep">/</span></span>
              <span className="dm-small" style={{ fontWeight: 650 }}>Workflow health</span>
            </div>
            <div className="dm-topbar-tools"><ThemeToggle /></div>
          </header>

          <main id="main" tabIndex={-1} className="dm-main" aria-busy={health.loading}>
            <div className="dm-head">
              <div className="min-w-0">
                <p className="dm-eyebrow">Connections</p>
                <h1 className="dm-h1">Workflow health</h1>
              </div>
              <div className="wf-fresh">
                {data && (
                  <p className="dm-fresh" data-testid="freshness" data-old={old || Boolean(problem)}>
                    <span className={`dm-dot ${old || problem ? "dm-dot-warn" : ""}`} aria-hidden="true" />
                    {old && "May have changed since "}{formatTime(data.as_of, tz)}, {agoWords(data.as_of, now)}
                  </p>
                )}
                <button type="button" className="dm-btn dm-btn-quiet" onClick={refresh} disabled={health.loading} data-testid="refresh">
                  {health.loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />}
                  {health.loading ? "Refreshing…" : "Refresh"}
                </button>
              </div>
            </div>

            {session.scopeChanged && <ScopeChangedNotice onDismiss={session.dismissScopeChange} />}
            {data && (
              <p className="dm-notice dm-notice-info" role="note" data-testid="simulated">
                The provider here is a simulation on this installation. No message on this page reached a real supplier.
              </p>
            )}
            {health.recovered && !problem && (
              <div role="status" className="dm-notice dm-notice-good" data-testid="workflows-recovered">
                <span>These figures are current again.</span>
                <button type="button" className="dm-button-reset dm-link dm-notice-action" onClick={health.dismissRecovered}>Dismiss</button>
              </div>
            )}
            {problem && <LoadProblem problem={problem} shownFrom={data ? formatDateTime(data.as_of, tz) : null} onRetry={refresh} retrying={health.loading} />}
            {!data && !problem && <Loading label="Loading workflow health" />}

            {data && (
              <>
                <RuntimeCard health={data} now={now} old={old || Boolean(problem)} />
                <QueueCard health={data} now={now} />
              </>
            )}
            {(data || !problem) && (
              <Messages key={place.show} client={client} round={round} show={place.show} counts={data && !problem ? showCounts(data.queue) : null}
                now={now} onShow={(show) => { pushed.current = false; go({ show, job: null }, "push"); }} onOpen={open} />
            )}
            {data && <Accounts health={data} canFix={nav.setup} />}
            {data && <Held list={reviews.data?.reviews ?? null} truncated={reviews.data?.truncated ?? false} problem={reviews.problem} tz={tz} now={now} onRetry={refresh} />}
          </main>
        </div>
      </div>
      <JobPanel client={client} jobId={place.job} onClose={close} onCloseAutoFocus={restoreFocus} onChanged={refresh} signOut={session.signOut} />
    </div>
  );
}

// ── the page's own failures ─────────────────────────────────────────────────────

export function LoadProblem({ problem, shownFrom, onRetry, retrying }: { problem: Problem; shownFrom: string | null; onRetry: () => void; retrying: boolean }) {
  const offline = problem.kind === "offline";
  const refused = problem.kind === "refused";
  const title = refused ? "This isn't available to you" : offline ? "You're offline" : "Workflow health isn't available";
  const why = refused
    ? "Your access may have changed. An access administrator can help."
    : shownFrom
      ? `The figures below were loaded on ${shownFrom} and may have changed since.`
      : "Nothing could be read, so nothing is shown. That is not the same as an empty queue.";
  const Icon = offline ? CloudOff : ServerCrash;
  return (
    <div className="dm-card dm-state dm-state-bad" role="alert" data-testid="workflows-problem" data-kind={problem.kind}>
      <Icon className="dm-state-icon size-6" aria-hidden="true" />
      <h2 className="dm-state-title">{title}</h2>
      <p className="dm-muted dm-small">{why}</p>
      {!refused && (
        <button type="button" className="dm-btn" onClick={onRetry} disabled={retrying} data-testid="workflows-retry">
          <RefreshCw className="size-4" aria-hidden="true" /> Try again
        </button>
      )}
    </div>
  );
}

function NotForYou() {
  return (
    <div className="dm-root dm-setup">
      <main id="main" className="dm-main">
        <div className="dm-card dm-state" role="alert" data-testid="workflows-not-available">
          <h1 className="dm-state-title">Workflow health isn&apos;t part of your access</h1>
          <p className="dm-muted">An access administrator decides who may observe workflows. Nothing here changes what you can see in Today.</p>
          <Link className="dm-btn" href="/today">Go to Today</Link>
        </div>
      </main>
    </div>
  );
}

// ── runtime ─────────────────────────────────────────────────────────────────────

/** `old`: the last read failed or is some time ago. A verdict must not outlive its proof. */
export function RuntimeCard({ health, now, old = false }: { health: Health; now: number; old?: boolean }) {
  const r = health.runtime;
  const words = RUNTIME[r.state];
  const { path, roundTrip } = pathParts(r.components);
  const tz = health.timezone;
  const lastWord = words.word.charAt(0).toLowerCase() + words.word.slice(1);
  return (
    <section id="runtime" tabIndex={-1} className="dm-section" aria-labelledby="runtime-h">
      <div className="dm-card" data-testid="runtime" data-state={r.state} data-old={old}>
        <div className="dm-card-body wf-runtime">
          <div className="wf-verdict">
            {old
              ? <StateBadge tone="warn" word="Not current" glyph="question" testId="runtime-state" />
              : <StateBadge tone={words.tone} word={words.word} glyph={words.glyph} testId="runtime-state" />}
            <h2 id="runtime-h" className="wf-verdict-title">{old ? `Last known: ${lastWord}` : words.title}</h2>
            <p className="dm-muted dm-small wf-measure">{old ? `Read at ${formatTime(health.as_of, tz)}. The parts below are as they were then.` : r.summary}</p>
          </div>
          <dl className="wf-facts" aria-label="Latest activity">
            <Fact label="Last update received" testId="last-event" at={health.last_event_at} tz={tz} now={now} none="None yet" />
            <Fact label="Last answer delivered" testId="last-delivered" at={health.last_delivered_at} tz={tz} now={now} none="None yet" />
            <Fact label="Last checked" testId="last-checked" at={r.last_checked_at} tz={tz} now={now} none="Never" />
          </dl>
        </div>
        {path.length > 0 && (
          <div className="wf-path-wrap">
            <h3 className="dm-attn-label">The path an update takes</h3>
            <ol className="wf-path" data-testid="runtime-path">
              {path.map((c) => <Part key={c.key} c={c} tz={tz} now={now} />)}
            </ol>
            {roundTrip && <RoundTrip c={roundTrip} tz={tz} now={now} />}
          </div>
        )}
      </div>
    </section>
  );
}

function Fact({ label, at, tz, now, none, testId }: { label: string; at: string | null; tz: string; now: number; none: string; testId: string }) {
  return (
    <div data-testid={testId}>
      <dt>{label}</dt>
      <dd>{at ? <>{formatDateTime(at, tz)}<span className="dm-muted"> · {agoWords(at, now)}</span></> : none}</dd>
    </div>
  );
}

function partLine(c: Component, tz: string, now: number): string {
  if (c.state === "stale" && c.reason?.code !== "engine_down") return `Last heard from ${agoWords(c.checked_at, now)}`;
  if (c.state === "up") return `Since ${formatTime(c.changed_at, tz)}, ${agoWords(c.changed_at, now)}`;
  return c.last_up_at ? `Last up ${formatTime(c.last_up_at, tz)}, ${agoWords(c.last_up_at, now)}` : "Not up since it was installed";
}

function Part({ c, tz, now }: { c: Component; tz: string; now: number }) {
  const st = PART_STATES[c.state];
  return (
    <li className="wf-part" data-state={c.state} data-testid={`part-${c.key}`}>
      <span className="wf-node" aria-hidden="true" />
      <div className="wf-part-text">
        <span className="wf-part-name">{c.title}</span>
        <span className="dm-xs dm-muted">{PART_PURPOSE[c.key]}</span>
        <span className="wf-part-state"><StateBadge tone={st.tone} word={st.word} glyph={st.glyph} /></span>
        <span className="dm-xs dm-muted">{partLine(c, tz, now)}</span>
        {c.reason && <span className="dm-xs">{c.reason.detail}</span>}
      </div>
    </li>
  );
}

function RoundTrip({ c, tz, now }: { c: Component; tz: string; now: number }) {
  const st = PART_STATES[c.state];
  return (
    <div className="wf-roundtrip" data-state={c.state} data-testid="part-round_trip">
      <StateBadge tone={st.tone} word={c.state === "up" ? "Path works" : c.state === "down" ? "Path not proven" : st.word} glyph={st.glyph} />
      <p className="dm-small">
        {c.state === "up"
          ? `A signed question went through the workflow engine and came back ${agoWords(c.checked_at, now)}.`
          : c.last_up_at
            ? `A signed question last came back at ${formatTime(c.last_up_at, tz)}, ${agoWords(c.last_up_at, now)}.`
            : "A signed question has not come back yet."}
        {c.reason && <span className="dm-muted"> {c.reason.detail}</span>}
      </p>
    </div>
  );
}

// ── queue ───────────────────────────────────────────────────────────────────────

export function QueueCard({ health, now }: { health: Health; now: number }) {
  const q = health.queue;
  const tz = health.timezone;
  const inHand = q.waiting + q.in_progress;
  const rows: readonly { key: string; label: string; n: number; tone?: "warn" | "bad" }[] = [
    { key: "dead", label: "Gave up after retries", n: q.dead, tone: "bad" },
    { key: "unknown", label: "Outcome unknown", n: q.unknown, tone: "warn" },
    { key: "blocked", label: "Stopped before sending", n: q.blocked, tone: "warn" },
    { key: "rejected", label: "Rejected by the provider", n: q.rejected, tone: "bad" },
    { key: "failed", label: "Could not be delivered", n: q.failed, tone: "bad" },
    { key: "awaiting_approval", label: "Waiting for an approval", n: q.awaiting_approval },
    { key: "accepted", label: "Accepted, no receipt yet", n: q.accepted },
    { key: "delivered", label: "Delivered", n: q.delivered },
  ];
  return (
    <section id="queue" tabIndex={-1} className="dm-section" aria-labelledby="queue-h">
      <h2 id="queue-h" className="dm-h2">Queue</h2>
      <div className="dm-card">
        <div className="dm-card-body wf-queue">
          <div className="wf-waiting" data-testid="queue-waiting" data-count={inHand}>
            <p className="dm-figure-label">Waiting to be sent</p>
            <p className="dm-hero wf-tabular">{inHand}</p>
            <p className="dm-small dm-muted">
              {inHand === 0
                ? "Nothing is waiting."
                : q.oldest_waiting_at
                  ? <>The oldest has waited <strong className="wf-strong">{spanWords((now - Date.parse(q.oldest_waiting_at)) / 1000)}</strong>.</>
                  : null}
            </p>
            {q.next_attempt_at && (
              <p className="dm-small dm-muted" data-testid="next-attempt">
                {Date.parse(q.next_attempt_at) <= now ? (health.runtime.state === "running" ? "The next attempt is due now." : "The next attempt waits until workflows run again.") : `Next attempt at ${formatTime(q.next_attempt_at, tz)}.`}
              </p>
            )}
          </div>
          <dl className="wf-counts">
            {rows.map((r) => (
              <div key={r.key} data-testid={`count-${r.key}`} data-count={r.n} data-tone={r.n > 0 ? r.tone : undefined}>
                <dt>{r.label}</dt>
                <dd className="wf-tabular">{r.n}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

// ── messages ────────────────────────────────────────────────────────────────────

function Messages({ client, round, show, counts, now, onShow, onOpen }: {
  client: ReturnType<typeof createWorkflowClient>; round: number; show: Show; counts: Record<Show, number | null> | null;
  now: number; onShow: (show: Show) => void; onOpen: (id: string) => void;
}) {
  const list = useResource(() => client.jobs(show), [client, round]);
  const words = SHOWS.find((s) => s.id === show)!;
  const jobs = list.data?.jobs ?? null;
  return (
    <section id="messages" tabIndex={-1} className="dm-section" aria-labelledby="messages-h" data-testid="messages" data-show={show}>
      <div className="dm-attn-head">
        <h2 id="messages-h" className="dm-h2">Messages</h2>
        <div className="dm-filter-chips" role="group" aria-label="Which messages">
          {SHOWS.map((s) => (
            <button key={s.id} type="button" className="dm-filter-chip wf-chip" aria-pressed={s.id === show} onClick={() => { if (s.id !== show) onShow(s.id); }} data-testid={`show-${s.id}`}>
              {s.label}{counts && counts[s.id] !== null && <span className="wf-tabular">{counts[s.id]}</span>}
            </button>
          ))}
        </div>
      </div>
      {!jobs && !list.problem && <Loading label="Loading messages" />}
      {list.problem && (
        <div className="dm-notice dm-notice-bad" role="alert" data-testid="messages-problem">
          <span>{jobs ? "This list couldn't be refreshed. It may have changed since." : "This list isn't available, so nothing is shown. It may not be empty."}</span>
          <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={() => void list.reload()} disabled={list.loading}>
            <RefreshCw className="size-4" aria-hidden="true" /> Try again
          </button>
        </div>
      )}
      {jobs && jobs.length === 0 && (
        <div className="dm-card dm-state" data-testid="messages-empty">
          <h3 className="dm-state-title">{words.empty}</h3>
          <p className="dm-muted dm-small">{words.emptyDetail}</p>
        </div>
      )}
      {jobs && jobs.length > 0 && (
        <div className="dm-card">
          <ul className="dm-attn-list">
            {jobs.map((j) => <Row key={j.job_id} job={j} now={now} onOpen={onOpen} />)}
          </ul>
        </div>
      )}
      {list.data?.truncated && <p className="dm-small dm-muted">Only the 50 most recently changed are shown.</p>}
    </section>
  );
}

export function Row({ job, now, onOpen }: { job: Job; now: number; onOpen: (id: string) => void }) {
  const st = JOB_STATES[job.state];
  const waiting = job.state === "queued" && job.next_attempt_at && job.attempts > 0;
  return (
    <li>
      <button type="button" className="dm-button-reset dm-attn-row" onClick={() => onOpen(job.job_id)} data-job={job.job_id} data-testid="message-row" data-state={job.state}>
        <span className="dm-attn-cells wf-cells">
          <span className="min-w-0">
            <span className="dm-attn-title">{jobTitle(job)}</span>
            <span className="dm-attn-line">{job.outlet_name} · {job.account_name}</span>
          </span>
          <span className="min-w-0 wf-row-state">
            <StateBadge tone={st.tone} word={st.word} glyph={st.glyph} />
            {job.reason && <span className="dm-attn-line">{job.reason.title}</span>}
          </span>
          <span className="min-w-0">
            <span className="dm-attn-line">{waiting ? nextTryWords(job.next_attempt_at!, job.timezone, now) : `Changed ${agoWords(job.updated_at, now)}`}</span>
            <span className="dm-attn-line">{attemptWords(job)}</span>
          </span>
        </span>
        <ChevronRight className="dm-attn-chevron size-4" aria-hidden="true" />
      </button>
    </li>
  );
}

// ── accounts ────────────────────────────────────────────────────────────────────

export function Accounts({ health, canFix }: { health: Health; canFix: boolean }) {
  return (
    <section id="accounts" tabIndex={-1} className="dm-section" aria-labelledby="accounts-h">
      <div className="dm-attn-head">
        <h2 id="accounts-h" className="dm-h2">Accounts</h2>
        {canFix && <Link className="dm-link" href="/setup?step=connections">Open connections</Link>}
      </div>
      {health.connections.length === 0 ? (
        <div className="dm-card dm-state" data-testid="accounts-empty">
          <h3 className="dm-state-title">No accounts are visible in your current scope</h3>
        </div>
      ) : (
        <div className="dm-card">
          <ul className="dm-setup-list">
            {health.connections.map((c) => (
              <li key={c.connection_id} data-testid="account" data-usable={c.usable}>
                <div className="dm-setup-row">
                  <div className="dm-setup-row-main">
                    <span className="dm-setup-row-name">{c.display_name}</span>
                    <span className="dm-xs dm-muted">{c.provider_label}{c.reason ? ` · ${c.reason.detail}` : " · Checked again before every send, retry and replay."}</span>
                  </div>
                  <StateBadge tone={c.usable ? "good" : "bad"} word={c.usable ? "Can be used" : c.reason?.title ?? "Can't be used"} glyph={c.usable ? "check" : "stop"} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ── held for review ─────────────────────────────────────────────────────────────

export function Held({ list, truncated, problem, tz, now, onRetry }: { list: readonly Review[] | null; truncated: boolean; problem: Problem | null; tz: string; now: number; onRetry: () => void }) {
  return (
    <section id="held" tabIndex={-1} className="dm-section" aria-labelledby="held-h">
      <h2 id="held-h" className="dm-h2">Held for review</h2>
      <p className="dm-small dm-muted wf-measure">Updates and receipts Datamatic could not place. They were kept aside and routed nowhere; their content is not shown here.</p>
      {problem && (
        <div className="dm-notice dm-notice-bad" role="alert" data-testid="held-problem">
          <span>{list ? "This list couldn't be refreshed. It may have changed since." : "This list isn't available, so nothing is shown. It may not be empty."}</span>
          <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={onRetry}><RefreshCw className="size-4" aria-hidden="true" /> Try again</button>
        </div>
      )}
      {!list && !problem && <Loading label="Loading held messages" />}
      {list && list.length === 0 && <div className="dm-card dm-state" data-testid="held-empty"><h3 className="dm-state-title">Nothing is held</h3></div>}
      {list && list.length > 0 && (
        <div className="dm-card">
          <ul className="dm-setup-list">
            {list.map((r) => (
              <li key={r.review_id} data-testid="held-item" data-code={r.reason.code}>
                <div className="dm-setup-row">
                  <div className="dm-setup-row-main">
                    <span className="dm-setup-row-name">{r.reason.title}</span>
                    <span className="dm-xs dm-muted">{r.reason.detail}</span>
                    <span className="dm-xs dm-muted">{r.direction === "intake" ? "Supplier update" : "Receipt"} · {r.provider_label} · {r.account}</span>
                  </div>
                  <span className="dm-xs dm-muted wf-row-when">
                    {formatDateTime(r.last_at, tz)}, {agoWords(r.last_at, now)}{r.seen > 1 ? ` · arrived ${r.seen} times` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {truncated && <p className="dm-small dm-muted">Only the 50 most recent are shown.</p>}
    </section>
  );
}
