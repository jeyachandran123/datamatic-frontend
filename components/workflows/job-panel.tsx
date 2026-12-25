"use client";

/**
 * DM-05A: one message: its state and reason in plain words, what happened when, and, for
 * people with the separate replay right, one new audited attempt on the same message.
 *
 * A panel beside the page on a desktop, a full sheet on a phone. A replay is never offered for
 * a message that may already have gone out; the panel says why instead. When it is offered the
 * person gives a reason and confirms, and the API checks everything again: a recent sign-in,
 * the right to replay, the version on screen, the approval, the connection and its owners.
 */

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, Loader2, LogOut, RefreshCw, RotateCcw, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ErrorSummary, Outcome, StateBadge, useAction, useResource, useRevalidation } from "@/components/setup/common";
import { pageMasked } from "@/lib/auth/privacy-mask";
import { formatDateTime } from "@/lib/today/format";
import type { Result, WorkflowClient } from "@/lib/workflows/api";
import { JOB_STATES, MOVING, REPLAY_REASONS, attemptWords, jobTitle, replayProblems, type Job, type JobDetail, type ReplayReason } from "@/lib/workflows/model";

/** After a replay the panel follows the message briefly: the person has just acted. */
const FOLLOW_MS = [1_500, 3_000, 5_000, 8_000, 12_000] as const;

export function JobPanel({ client, jobId, onClose, onCloseAutoFocus, onChanged, signOut }: {
  client: WorkflowClient; jobId: string | null; onClose: () => void; onCloseAutoFocus: (event: Event) => void; onChanged: () => void; signOut: () => void;
}) {
  return (
    <Dialog.Root open={jobId !== null} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dm-overlay" />
        <Dialog.Content
          className="dm-panel dm-root dm-setup dm-wf" data-testid="message-panel" aria-describedby="message-description" onCloseAutoFocus={onCloseAutoFocus}
          // While the privacy mask is up, using it must not close the panel behind it.
          onInteractOutside={(event) => { if (pageMasked()) event.preventDefault(); }}
          onEscapeKeyDown={(event) => { if (pageMasked()) event.preventDefault(); }}
        >
          <div className="dm-panel-head">
            <button type="button" className="dm-button-reset dm-panel-back" onClick={onClose} data-testid="message-back">
              <ChevronLeft className="size-4" aria-hidden="true" /> Messages
            </button>
            <Dialog.Title className="dm-panel-title">Message</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="dm-icon-btn" aria-label="Close message" data-testid="message-close"><X className="size-5" aria-hidden="true" /></button>
            </Dialog.Close>
          </div>
          <p id="message-description" className="sr-only">
            The state of one message, why it is in that state and what happened to it. Press Escape or use Back to return to the list.
          </p>
          {jobId && <Detail key={jobId} client={client} jobId={jobId} onChanged={onChanged} signOut={signOut} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Detail({ client, jobId, onChanged, signOut }: { client: WorkflowClient; jobId: string; onChanged: () => void; signOut: () => void }) {
  const detail = useResource(() => client.job(jobId), [client, jobId]);
  const [queued, setQueued] = useState<number | null>(null);
  const [following, setFollowing] = useState(0);
  const { reload } = detail;
  const data = detail.data;
  const moving = data ? MOVING.has(data.job.state) : false;
  const note = useRef<HTMLDivElement>(null);
  // The form is gone once the attempt is queued: focus lands, once, on the sentence that says so.
  useEffect(() => { if (queued !== null) note.current?.focus(); }, [queued]);

  // Follow a replay for a bounded number of reads, then leave the page as it is.
  useEffect(() => {
    if (queued === null || following >= FOLLOW_MS.length || (following > 0 && !moving)) return;
    const timer = setTimeout(() => {
      void reload().then(() => { setFollowing((n) => n + 1); onChanged(); });
    }, FOLLOW_MS[following]);
    return () => clearTimeout(timer);
  }, [queued, following, moving, reload, onChanged]);

  return (
    // Focusable, so that a panel without one usable control can still be scrolled from the keyboard.
    <div className="dm-panel-body" role="region" aria-label="Message details" tabIndex={0} aria-busy={detail.loading}>
      {!data && detail.loading && (
        <div role="status" aria-label="Loading the message" className="flex flex-col gap-3">
          <div className="dm-skeleton h-4 w-40" /><div className="dm-skeleton h-10 w-56" /><div className="dm-skeleton h-40 w-full" />
        </div>
      )}
      {detail.problem && <PanelProblem problem={detail.problem} stale={Boolean(data)} onRetry={() => void reload()} retrying={detail.loading} />}
      {data && (
        <>
          <Summary job={data.job} now={Date.parse(data.as_of)} />
          {queued !== null && (
            <div ref={note} tabIndex={-1} className="dm-notice dm-notice-good" data-testid="replay-queued">
              Attempt {queued} was queued on this message and recorded with your name.
              <span role="status" className="sr-only">Now: {JOB_STATES[data.job.state].word}.</span>
            </div>
          )}
          <Replay
            // A new version of the message starts the form again: an old reason never fits a new state.
            key={data.job.version}
            client={client} job={data.job} signOut={signOut} onReload={() => void reload()}
            onQueued={(attempt) => { setQueued(attempt); setFollowing(0); void reload(); onChanged(); }}
          />
          <Timeline detail={data} />
        </>
      )}
    </div>
  );
}

function PanelProblem({ problem, stale, onRetry, retrying }: { problem: Exclude<Result<unknown>, { kind: "ok" }>; stale: boolean; onRetry: () => void; retrying: boolean }) {
  const text = problem.kind === "refused"
    ? "This message isn't available to you, or it no longer exists."
    : problem.kind === "offline"
      ? "You're offline."
      : "This message couldn't be read.";
  return (
    <div className="dm-notice dm-notice-bad" role="alert" data-testid="message-problem" data-kind={problem.kind}>
      <span>{text}{stale && " What is shown below may have changed since."}</span>
      {problem.kind !== "refused" && (
        <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={onRetry} disabled={retrying}>
          <RefreshCw className="size-4" aria-hidden="true" /> Try again
        </button>
      )}
    </div>
  );
}

export function Summary({ job, now }: { job: Job; now: number }) {
  const st = JOB_STATES[job.state];
  const tz = job.timezone;
  return (
    <>
      <div className="wf-job-head">
        <p className="dm-small dm-muted">{job.outlet_name} · {job.provider_label}, {job.account_name}</p>
        <h2 className="wf-job-title" data-testid="message-title">{jobTitle(job)}</h2>
        <StateBadge tone={st.tone} word={st.word} glyph={st.glyph} testId="message-state" />
        {job.reason && (
          <p className="dm-small wf-measure" data-testid="message-reason" data-code={job.reason.code}>
            {job.reason.title !== st.word && <strong>{job.reason.title}. </strong>}{job.reason.detail}
          </p>
        )}
      </div>
      <section className="dm-ev-block" aria-label="Facts">
        <dl className="dm-meta">
          <dt>Attempts</dt><dd data-testid="message-attempts">{attemptWords(job)}. Datamatic retries by itself up to {job.max_attempts} times in all.</dd>
          {job.next_attempt_at && <><dt>Next attempt</dt><dd>{Date.parse(job.next_attempt_at) <= now ? "Due, as soon as workflows can take it" : formatDateTime(job.next_attempt_at, tz)}</dd></>}
          <dt>Queued</dt><dd>{formatDateTime(job.created_at, tz)}</dd>
          {job.accepted_at && <><dt>Accepted</dt><dd>{formatDateTime(job.accepted_at, tz)}</dd></>}
          <dt>Last change</dt><dd>{formatDateTime(job.updated_at, tz)}</dd>
          <dt>The order matter</dt>
          <dd data-testid="message-business">{job.business_state === "open" ? "Still open. Sending or delivering an answer never closes it." : "Closed by a person."}</dd>
        </dl>
      </section>
    </>
  );
}

export function Replay({ client, job, signOut, onQueued, onReload }: {
  client: WorkflowClient; job: Job; signOut: () => void; onQueued: (attempt: number) => void; onReload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { permitted, blocked } = job.replay;

  if (open && permitted) {
    return <ReplayForm client={client} job={job} signOut={signOut} onCancel={() => setOpen(false)} onQueued={onQueued} onReload={onReload} />;
  }
  return (
    <section className="dm-ev-block" aria-labelledby="replay-h" data-testid="replay" data-permitted={permitted} data-blocked={blocked?.code ?? ""}>
      <h3 id="replay-h" className="dm-ev-heading">Replay</h3>
      {!permitted && (
        <p className="dm-small dm-muted" id="replay-why" data-testid="replay-why">
          You can follow this message but not replay it. Replay is a separate right that an access administrator gives.
          {blocked && ` For anyone, a replay is not possible now: ${lowerFirst(blocked.title)}.`}
        </p>
      )}
      {permitted && blocked && (
        <p className="dm-small" id="replay-why" data-testid="replay-why"><strong>{blocked.title}.</strong> {blocked.detail}</p>
      )}
      {permitted && !blocked && (
        <p className="dm-small dm-muted" id="replay-why">
          Makes one new attempt on this same message, so the provider can&apos;t take it as a second one. The approval, the account and
          its owners are all checked again before anything is sent.
        </p>
      )}
      {permitted && (
        <div>
          <button type="button" className="dm-btn" disabled={Boolean(blocked)} aria-describedby="replay-why" onClick={() => setOpen(true)} data-testid="replay-open">
            <RotateCcw className="size-4" aria-hidden="true" /> Replay
          </button>
        </div>
      )}
    </section>
  );
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function ReplayForm({ client, job, signOut, onCancel, onQueued, onReload }: {
  client: WorkflowClient; job: Job; signOut: () => void; onCancel: () => void; onQueued: (attempt: number) => void; onReload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const action = useAction<{ attempt: number }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const fresh = replayProblems({ reason, confirmed });
  useRevalidation(attempt, problems, setProblems, fresh);
  useEffect(() => { heading.current?.focus(); }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (action.busy) return;
    setProblems(fresh);
    setAttempt((n) => n + 1);
    if (Object.keys(fresh).length) return;
    void action.run(() => client.replay(job.job_id, job.version, reason as ReplayReason)).then((outcome) => {
      if (outcome.kind === "ok") onQueued(outcome.data.attempt);
    });
  };
  const failed = action.result && action.result.kind !== "ok" ? action.result : null;
  return (
    <section className="dm-ev-block" aria-labelledby="replay-form-h" data-testid="replay-form">
      <h3 id="replay-form-h" ref={heading} tabIndex={-1} className="dm-ev-heading dm-form-title">Replay this message</h3>
      <form className="dm-form" noValidate onSubmit={submit}>
        <ErrorSummary attempt={attempt} problems={(["reason", "confirm"] as const).filter((k) => problems[k]).map((k) => [`replay-${k}`, problems[k]!] as const)} />
        <div className="dm-field">
          <label htmlFor="replay-reason">Why should another attempt work?</label>
          <select id="replay-reason" className="dm-select" value={reason} onChange={(e) => setReason(e.target.value)}
            aria-invalid={Boolean(problems.reason)} aria-describedby={problems.reason ? "replay-reason-hint replay-reason-error" : "replay-reason-hint"} data-testid="replay-reason">
            <option value="" disabled>Choose a reason</option>
            {REPLAY_REASONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <span id="replay-reason-hint" className="dm-field-hint">Recorded with your name and the time.</span>
          {problems.reason && <span id="replay-reason-error" className="dm-field-error">{problems.reason}</span>}
        </div>
        <div className="dm-field">
          <label className="dm-check-row" htmlFor="replay-confirm" style={{ fontWeight: 500 }}>
            <input id="replay-confirm" type="checkbox" className="dm-check" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}
              aria-invalid={Boolean(problems.confirm)} aria-describedby={problems.confirm ? "replay-confirm-error" : undefined} data-testid="replay-confirm" />
            <span>Make one new attempt to send “{jobTitle(job)}” for {job.outlet_name}.</span>
          </label>
          {problems.confirm && <span id="replay-confirm-error" className="dm-field-error">{problems.confirm}</span>}
        </div>
        {failed && <ReplayRefused result={failed} signOut={signOut} onReload={onReload} />}
        <div className="dm-dialog-foot">
          <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel} disabled={action.busy}>Cancel</button>
          <button type="submit" className="dm-btn" disabled={action.busy} data-testid="replay-submit">
            {action.busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="size-4" aria-hidden="true" />}
            {action.busy ? "Checking…" : failed && failed.kind !== "refused" ? "Try again" : "Replay message"}
          </button>
        </div>
      </form>
    </section>
  );
}

function ReplayRefused({ result, signOut, onReload }: { result: Exclude<Result<unknown>, { kind: "ok" }>; signOut: () => void; onReload: () => void }) {
  if (result.kind !== "refused") {
    return (
      <>
        <Outcome result={result} />
        {result.kind === "unavailable" && (
          <p className="dm-xs dm-muted">Trying again is safe: the version you are looking at can be replayed only once.</p>
        )}
      </>
    );
  }
  const signIn = result.code === "fresh_sign_in_required";
  return (
    <div role="alert" className={`dm-notice ${result.status === 403 ? "dm-notice-warn" : "dm-notice-bad"}`} data-testid="replay-refused" data-code={result.code}>
      <TriangleAlert className="size-4" aria-hidden="true" />
      <span>{result.message}</span>
      {signIn ? (
        <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={signOut} data-testid="replay-sign-out"><LogOut className="size-4" aria-hidden="true" /> Sign out</button>
      ) : (
        <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={onReload} data-testid="replay-reload"><RefreshCw className="size-4" aria-hidden="true" /> Show its current state</button>
      )}
    </div>
  );
}

const ACTORS: Record<JobDetail["timeline"][number]["actor"], string> = { service: "Workflow service", employee: "A person", system: "Datamatic" };

export function Timeline({ detail }: { detail: JobDetail }) {
  const tz = detail.job.timezone;
  return (
    <section className="dm-ev-block" aria-labelledby="timeline-h">
      <h3 id="timeline-h" className="dm-ev-heading">What happened</h3>
      {detail.timeline.length === 0 ? <p className="dm-small dm-muted">Nothing is recorded yet.</p> : (
        <ol className="wf-timeline" data-testid="timeline">
          {detail.timeline.map((e, i) => (
            <li key={`${e.at}-${i}`} data-testid="timeline-entry">
              <span className="wf-timeline-title">{e.title}</span>
              {e.detail && <span className="dm-small dm-muted">{e.detail}</span>}
              <span className="dm-xs dm-muted">{formatDateTime(e.at, tz)} · {ACTORS[e.actor]}{e.attempt !== null && ` · attempt ${e.attempt}`}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="dm-xs dm-muted">Message text, contacts and provider references are never shown here.</p>
    </section>
  );
}
