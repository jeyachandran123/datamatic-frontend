"use client";

/**
 * DM-05: Setup's shared pieces. States always carry a word and a glyph as well as a colour;
 * outcomes are reported only from the API's answer; a consequential change is confirmed in a
 * dialog that names what changes, where, and why, before anything is sent.
 */

import * as Dialog from "@radix-ui/react-dialog";
import { Check, CircleDashed, CloudOff, Loader2, Minus, OctagonX, RefreshCw, ServerCrash, ShieldCheck, ShieldQuestion, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Result } from "@/lib/setup/api";
import { refusalWords, type Tone } from "@/lib/setup/model";

const GLYPHS: Record<string, typeof Check> = {
  check: Check, dashed: CircleDashed, shield: ShieldCheck, question: ShieldQuestion, stop: OctagonX, minus: Minus, warn: TriangleAlert,
};

const TONE_GLYPH: Record<Tone, string> = { good: "check", info: "shield", warn: "dashed", bad: "stop", quiet: "minus" };

export function StateBadge({ tone, word, glyph, testId }: { tone: Tone; word: string; glyph?: string; testId?: string }) {
  const Icon = GLYPHS[glyph ?? TONE_GLYPH[tone]] ?? Minus;
  return (
    <span className={`dm-state-badge dm-tone-${tone}`} data-tone={tone} data-testid={testId}>
      <Icon className="size-3.5" aria-hidden="true" />
      {word}
    </span>
  );
}

/** What a finished call means for the person: fixed words, a retry where one helps. */
export function Outcome({ result, onRetry, onReload, retrying }: {
  result: Exclude<Result<unknown>, { kind: "ok" }>;
  onRetry?: () => void;
  onReload?: () => void;
  retrying?: boolean;
}) {
  if (result.kind === "offline") {
    return (
      <div role="alert" className="dm-notice dm-notice-warn" data-testid="setup-offline">
        <CloudOff className="size-4" aria-hidden="true" />
        <span>You&apos;re offline. Nothing was sent; what you entered is kept.</span>
        {onRetry && <RetryButton onRetry={onRetry} retrying={retrying} />}
      </div>
    );
  }
  if (result.kind === "unavailable") {
    return (
      <div role="alert" className="dm-notice dm-notice-bad" data-testid="setup-unavailable">
        <ServerCrash className="size-4" aria-hidden="true" />
        <span>Datamatic is temporarily unavailable. Nothing was confirmed; what you entered is kept.</span>
        {onRetry && <RetryButton onRetry={onRetry} retrying={retrying} />}
      </div>
    );
  }
  const stale = result.code === "stale";
  return (
    <div role="alert" className={`dm-notice ${result.status === 403 ? "dm-notice-warn" : "dm-notice-bad"}`} data-testid="setup-refused" data-code={result.code}>
      <TriangleAlert className="size-4" aria-hidden="true" />
      <span>{refusalWords(result.code, result.message)}</span>
      {stale && onReload && (
        <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={onReload}>
          <RefreshCw className="size-4" aria-hidden="true" /> Load the latest version
        </button>
      )}
    </div>
  );
}

function RetryButton({ onRetry, retrying }: { onRetry: () => void; retrying?: boolean }) {
  return (
    <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={onRetry} disabled={retrying} data-testid="setup-retry">
      {retrying ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />} Try again
    </button>
  );
}

export function Saved({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="dm-notice dm-notice-good" data-testid="setup-saved">
      <Check className="size-4" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="dm-card dm-card-body" data-testid="setup-loading">
      <div className="dm-skeleton" style={{ height: 18, width: "40%" }} />
      <div className="dm-skeleton" style={{ height: 14, width: "80%", marginTop: 12 }} />
      <div className="dm-skeleton" style={{ height: 14, width: "65%", marginTop: 8 }} />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function Field({ label, error, hint, children, id }: { label: string; error?: string; hint?: string; children: (props: { id: string; describedBy?: string; invalid: boolean }) => ReactNode; id?: string }) {
  const auto = useId();
  const fieldId = id ?? auto;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="dm-field">
      <label htmlFor={fieldId}>{label}</label>
      {children({ id: fieldId, describedBy, invalid: Boolean(error) })}
      {hint && <span id={hintId} className="dm-field-hint">{hint}</span>}
      {error && <span id={errorId} className="dm-field-error">{error}</span>}
    </div>
  );
}

/**
 * DM-05R: a form's problems in one place, at the top of the form. It takes focus after a
 * failed submit (so a screen reader announces it and a phone scrolls to it) and each line
 * moves focus to its field. The field keeps its own message and aria-describedby link.
 */
export function ErrorSummary({ problems, attempt }: { problems: readonly (readonly [string, string])[]; attempt: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  useEffect(() => {
    if (!attempt || !problems.length) return;
    ref.current?.focus();
    ref.current?.scrollIntoView({ block: "start" });
    // Only a new submit moves focus; correcting a field does not pull it back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  if (!problems.length) return null;
  return (
    <div ref={ref} tabIndex={-1} role="alert" aria-labelledby={headingId} className="dm-error-summary" data-testid="error-summary">
      <h3 id={headingId} className="dm-error-summary-title">
        {problems.length === 1 ? "There is a problem to fix" : `There are ${problems.length} problems to fix`}
      </h3>
      <ul>
        {problems.map(([id, message]) => (
          <li key={id}>
            <a href={`#${id}`} onClick={(e) => { e.preventDefault(); focusField(id); }}>{message}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * DM-05R-F: the problems after an edit. Only the fields flagged by the last submit are checked
 * again: a fixed one is dropped, one still wrong takes its current message, one fixed and then
 * broken again comes back. Nothing new appears while someone types, and a problem the browser
 * can't check (one not in `checked`, such as a pending server answer) stays as it was.
 * Returns null when nothing changed.
 */
export function revalidated(
  previous: Readonly<Record<string, string>>,
  fresh: Readonly<Record<string, string>>,
  flagged: ReadonlySet<string>,
  checked?: readonly string[],
): Record<string, string> | null {
  const isChecked = (k: string) => !checked || checked.includes(k);
  const next: Record<string, string> = {};
  for (const k of new Set([...Object.keys(previous), ...flagged])) {
    if (!isChecked(k)) { if (previous[k] !== undefined) next[k] = previous[k]!; continue; }
    if (flagged.has(k) && fresh[k]) next[k] = fresh[k]!;
  }
  const same = Object.keys(next).length === Object.keys(previous).length && Object.entries(next).every(([k, v]) => previous[k] === v);
  return same ? null : next;
}

/**
 * DM-05R-F: keep a form's problems in step with what is on screen after a failed submit. The
 * inline message, the summary (its count, lines and links) and each field's aria-invalid and
 * aria-describedby all come from the same problems, so they change together. Focus never
 * moves here: only a submit moves it (ErrorSummary keys its focus on `attempt`).
 */
export function useRevalidation(
  attempt: number,
  problems: Readonly<Record<string, string>>,
  setProblems: (next: Record<string, string>) => void,
  fresh: Readonly<Record<string, string>>,
  checked?: readonly string[],
) {
  const flagged = useRef<Set<string>>(new Set());
  useEffect(() => {
    flagged.current = new Set(Object.keys(problems));
    // Recorded once per submit: the set of fields this attempt flagged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  const signature = JSON.stringify(fresh);
  useEffect(() => {
    if (!attempt) return;
    const next = revalidated(problems, fresh, flagged.current, checked);
    if (next) setProblems(next);
    // Runs when what the form would say about its fields changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}

/** Focus a field by id and bring it clear of the sticky bars (scroll-padding does the rest). */
export function focusField(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center" });
}

/**
 * DM-05R: an opened form announces itself: its heading takes focus and scrolls into view.
 * Closing it (cancel or a completed save) returns focus to the control that opened it, or to
 * the same control drawn again, unless focus has already moved somewhere that still exists.
 */
export function useOpenedHeading<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  // Read during the first render, while the button that opened the form still has focus: the
  // commit that shows the form usually removes that button.
  const [opener] = useState<{ element: HTMLElement | null; again: string | null }>(() => {
    if (typeof document === "undefined") return { element: null, again: null };
    const active = document.activeElement;
    const element = active instanceof HTMLElement && active !== document.body ? active : null;
    const testId = element?.getAttribute("data-testid");
    return { element, again: element?.id ? `#${CSS.escape(element.id)}` : testId ? `[data-testid="${CSS.escape(testId)}"]` : null };
  });
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "start" });
    return () => {
      // Wait for a confirmation dialog to close (it returns focus first), then put focus back on
      // the opener, or on the same control drawn again, only if focus was left nowhere.
      let frames = 0;
      const settle = () => {
        if (document.querySelector('[role="dialog"]') && frames++ < 120) { requestAnimationFrame(settle); return; }
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        const target = opener.element?.isConnected ? opener.element : opener.again ? document.querySelector<HTMLElement>(opener.again) : null;
        target?.focus();
      };
      requestAnimationFrame(settle);
    };
  }, [opener]);
  return ref;
}

/** A consequential change: what, where and why, confirmed before anything is sent. */
export function ConfirmChange({
  open, title, lines, reasons, confirmLabel, danger, busy, onConfirm, onCancel, outcome,
}: {
  open: boolean;
  title: string;
  lines: readonly (readonly [string, string])[];
  reasons: readonly (readonly [string, string])[];
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
  outcome?: ReactNode;
}) {
  const [reason, setReason] = useState<string>(reasons[0]?.[0] ?? "");
  const reasonId = useId();
  // This dialog is opened by code, not by a Radix trigger, so Radix has nothing to return focus to.
  // Remember the control that had it, and give it back on close unless something else took it.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => { if (open) setReason((r) => (reasons.some(([k]) => k === r) ? r : reasons[0]?.[0] ?? "")); }, [open, reasons]);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dm-overlay" />
        <Dialog.Content className="dm-dialog dm-root dm-setup" data-testid="confirm-change" aria-describedby={undefined}
          onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const now = document.activeElement;
            if (opener.current?.isConnected && (!now || now === document.body)) opener.current.focus();
          }}>
          <Dialog.Title className="dm-dialog-title">{title}</Dialog.Title>
          <dl className="dm-meta">
            {lines.map(([k, v]) => (
              <FragmentRow key={k} term={k} value={v} />
            ))}
          </dl>
          <div className="dm-field">
            <label htmlFor={reasonId}>Reason</label>
            <select id={reasonId} className="dm-select" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="confirm-reason">
              {reasons.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            <span className="dm-field-hint">Recorded with your name and the time.</span>
          </div>
          {outcome}
          <div className="dm-dialog-foot">
            <Dialog.Close asChild>
              <button type="button" className="dm-btn dm-btn-quiet" disabled={busy}>Cancel</button>
            </Dialog.Close>
            <button
              type="button"
              className={`dm-btn ${danger ? "dm-btn-danger" : ""}`}
              disabled={busy || !reason}
              onClick={() => onConfirm(reason)}
              data-testid="confirm-submit"
            >
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              {busy ? "Saving…" : confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function FragmentRow({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{value}</dd>
    </>
  );
}

/**
 * One request at a time for a control: its pending flag, last outcome and a retry that
 * repeats the same call (a draft is never cleared by a failure).
 */
export function useAction<T>() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result<T> | null>(null);
  const last = useRef<(() => Promise<Result<T>>) | null>(null);
  const run = useCallback(async (call: () => Promise<Result<T>>): Promise<Result<T>> => {
    last.current = call;
    setBusy(true);
    try {
      const outcome = await call();
      setResult(outcome);
      return outcome;
    } finally {
      setBusy(false);
    }
  }, []);
  const retry = useCallback(() => (last.current ? run(last.current) : Promise.resolve(null)), [run]);
  const clear = useCallback(() => setResult(null), []);
  return { busy, result, run, retry, clear };
}

/** A loaded resource: the last good data stays on screen while a reload runs or fails. */
export function useResource<T>(load: () => Promise<Result<T>>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState<Exclude<Result<T>, { kind: "ok" }> | null>(null);
  const [loading, setLoading] = useState(true);
  const [recovered, setRecovered] = useState(false);
  const failedBefore = useRef(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    const outcome = await loadRef.current();
    // DM-05A: an older answer that arrives late never replaces a newer one.
    if (mine !== latest.current) return outcome;
    setLoading(false);
    if (outcome.kind === "ok") {
      setData(outcome.data);
      setProblem(null);
      setRecovered(failedBefore.current);
      failedBefore.current = false;
    } else {
      setProblem(outcome);
      failedBefore.current = true;
      setRecovered(false);
    }
    return outcome;
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void reload(); }, deps);
  return { data, problem, loading, recovered, reload, dismissRecovered: () => setRecovered(false) };
}

/** A change waiting for confirmation: what it is, where, the reasons offered, and the call. */
export interface PendingChange {
  title: string;
  lines: readonly (readonly [string, string])[];
  reasons: readonly (readonly [string, string])[];
  confirmLabel: string;
  danger?: boolean;
  /** Sends the change. Called only from the dialog's confirm button. */
  send: (reason: string) => Promise<Result<unknown>>;
  /** Runs after the API confirmed the change (reload what it touched). */
  done: () => void | Promise<void>;
  /** Shown after the API confirmed it, never before. */
  savedText: string;
  /** Loads the latest version after a stale refusal. */
  reload?: () => void;
}

/**
 * One confirmation dialog for a step. A failed send keeps the dialog, the reason and the
 * draft; the same button then says "Try again". A stale refusal offers the latest version.
 */
export function useConfirmedChange() {
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction<unknown>();
  const ask = useCallback((change: PendingChange) => {
    action.clear();
    setSaved(null);
    setPending(change);
  }, [action]);
  const failed = action.result && action.result.kind !== "ok" ? action.result : null;
  const transient = failed && failed.kind !== "refused";
  const dialog = pending ? (
    <ConfirmChange
      open
      title={pending.title}
      lines={pending.lines}
      reasons={pending.reasons}
      confirmLabel={transient ? "Try again" : pending.confirmLabel}
      danger={pending.danger}
      busy={action.busy}
      onCancel={() => setPending(null)}
      onConfirm={(reason) => {
        void (async () => {
          const outcome = await action.run(() => pending.send(reason));
          if (outcome.kind === "ok") {
            setPending(null);
            setSaved(pending.savedText);
            await pending.done();
          }
        })();
      }}
      outcome={failed ? (
        <Outcome
          result={failed}
          onReload={pending.reload ? () => { setPending(null); pending.reload?.(); } : undefined}
        />
      ) : null}
    />
  ) : null;
  return { ask, dialog, saved, clearSaved: () => setSaved(null) };
}

/** Moves focus to the item a "go to fix" link named, once the list it lives in has loaded. */
export function useFocusTarget(target: string | null, ready: boolean) {
  useEffect(() => {
    if (!target || !ready) return;
    const el = document.getElementById(`item-${target}`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.focus();
  }, [target, ready]);
}

export function Recovered({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div role="status" className="dm-notice dm-notice-good" data-testid="setup-recovered">
      <Check className="size-4" aria-hidden="true" />
      <span>Connection restored. This is the latest saved state.</span>
      <button type="button" className="dm-btn dm-btn-quiet dm-notice-action" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
