"use client";

/**
 * DM-05R: the accountable-owner picker for a connection. It never reads the people directory.
 * It asks the API (POST /api/v1/setup/owner-candidates) for the people whose access covers the
 * draft's scope, and gets back an opaque selection ID and a display name each, with a label
 * only when two names are the same. Nothing is cached: options live in this component, are
 * cleared the moment the scope changes, and a reply to an earlier scope or search is dropped.
 * The API rechecks everything again when the connection is saved.
 *
 * DM-05R-F: the same picker serves every purpose-specific lookup. Each purpose has its own
 * server route and its own selection format: a connection owner (os_), an outlet or project
 * owner (oo_) and a person whose access is being administered (ga_). A selection from one
 * purpose is refused by the others, so the picker only ever carries one source at a time.
 */

import { ChevronDown, ChevronUp, UserRoundCheck, UserRoundX, Undo2 } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { SETUP_TIMEOUT_MS, settle, type Result, type Schemas, type SetupClient } from "@/lib/setup/api";
import { Outcome } from "./common";

/** One person as a lookup returns them: an opaque selection, a name, a label only for twins. */
export interface Candidate { selection_id: string; display_name: string; label: string | null }
export interface CandidateList { candidates: Candidate[]; truncated: boolean }

/** Where a picker's people come from: one purpose, one scope. */
export interface PickerSource {
  /** Changes whenever the scope changes: options and any choice from them are dropped. */
  key: string;
  /** Whether the scope is complete enough to ask. */
  ready: boolean;
  find: (query: string, signal: AbortSignal) => Promise<Result<CandidateList>>;
}

export interface PickerWords {
  /** What the chosen person is, before their name ("Owner", "Person"). */
  subject: string;
  legend: string;
  hint: string;
  notReady: string;
  search: string;
  options: string;
  none: string;
  choose: string;
  scopeChanged: string;
  reviewNote?: string;
}

export const CONNECTION_WORDS: PickerWords = {
  subject: "Owner",
  legend: "Accountable owner",
  hint: "Who answers for this account. Only people whose access covers its outlets or brand are listed. Ownership grants no access.",
  notReady: "Choose the provider and where the account belongs first; the list depends on them.",
  search: "Search eligible people",
  options: "Eligible people",
  none: "No one whose access covers this scope matches. An administrator gives access in People and access.",
  choose: "Choose an owner",
  scopeChanged: "The account's scope changed, so the owner you chose was cleared. Choose again from the new list.",
  reviewNote: "The current owner is no longer eligible for this account's scope. Choose an eligible owner or clear it; local checks and enabling wait until you do.",
};
export type OwnerChoice =
  | { action: "keep" }
  | { action: "clear" }
  | { action: "set"; candidate: Candidate };

export interface OwnerScope {
  provider: string;
  connectionId: string | null;
  parent: string;
  outlets: readonly string[];
}

/** One string per scope: a change of provider, connection, parent or outlets changes it. */
export function scopeKey(s: OwnerScope): string {
  return JSON.stringify([s.provider, s.connectionId, s.parent, [...s.outlets].sort()]);
}

/** Whether the scope is complete enough to ask for candidates. */
export function scopeReady(s: OwnerScope): boolean {
  const [kind, key] = s.parent.split(":");
  return Boolean(s.provider && (kind === "company" || kind === "brand") && key);
}

/** The latest request wins: a reply to an earlier one is ignored. */
export function createLatest() {
  let current = 0;
  return { next: () => ++current, isCurrent: (n: number) => n === current, invalidate: () => { current += 1; } };
}

/** How the choice reads in the confirmation and on the card. */
export function ownerWords(choice: OwnerChoice, current: string | null): string {
  if (choice.action === "set") return choice.candidate.label ? `${choice.candidate.display_name} (${choice.candidate.label})` : choice.candidate.display_name;
  if (choice.action === "clear") return "None";
  return current ? `${current} (unchanged)` : "None";
}

/** The owner part of a create body. */
export function createOwner(choice: OwnerChoice): { owner_selection: string | null } {
  return { owner_selection: choice.action === "set" ? choice.candidate.selection_id : null };
}

/** The owner part of an update body. */
export function updateOwner(choice: OwnerChoice): { owner_action: "keep" | "clear" | "set"; owner_selection: string | null } {
  return choice.action === "set"
    ? { owner_action: "set", owner_selection: choice.candidate.selection_id }
    : { owner_action: choice.action, owner_selection: null };
}

export const PAGE_SIZE = 10;

/** The connection-owner source: POST /setup/owner-candidates with the draft's scope. */
export function connectionSource(client: SetupClient, scope: OwnerScope): PickerSource {
  return {
    key: scopeKey(scope),
    ready: scopeReady(scope),
    find: (q, signal) => {
      const [parentKind, parentKey] = scope.parent.split(":");
      return settle(() => client.POST("/api/v1/setup/owner-candidates", {
        body: {
          provider: scope.provider as Schemas["OwnerCandidatesRequest"]["provider"],
          connection_id: scope.connectionId,
          parent_kind: parentKind as "company" | "brand",
          parent_key: parentKey!,
          outlets: [...scope.outlets],
          query: q.trim().slice(0, 60),
          limit: PAGE_SIZE,
        },
        signal,
      }));
    },
  };
}

export function OwnerPicker({ client, scope, ...rest }: {
  client: SetupClient;
  scope: OwnerScope;
  editing: boolean;
  current: string | null;
  review: boolean;
  value: OwnerChoice;
  onChange: (next: OwnerChoice) => void;
  error?: string;
  id: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const key = scopeKey(scope);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const source = useMemo(() => connectionSource(client, scope), [client, key]);
  return <PersonPicker source={source} words={CONNECTION_WORDS} allowClear testPrefix="owner" {...rest} />;
}

export function PersonPicker({ source, words, allowClear, testPrefix, editing, current, review, value, onChange, error, id, onOpenChange }: {
  source: PickerSource;
  words: PickerWords;
  /** Whether "no one" is a valid choice (a connection draft); never for a required owner. */
  allowClear: boolean;
  /** data-testid prefix: one per purpose, so journeys can tell the pickers apart. */
  testPrefix: string;
  /** Editing an existing connection: "keep" is the starting choice. */
  editing: boolean;
  /** The saved owner's name (editing only). */
  current: string | null;
  /** The saved owner is no longer eligible. */
  review: boolean;
  value: OwnerChoice;
  onChange: (next: OwnerChoice) => void;
  error?: string;
  /** The toggle's id, for the form's error summary. */
  id: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<Exclude<Result<unknown>, { kind: "ok" }> | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Outside the list, so it is seen and announced whether the list is open or closed.
  const [notice, setNotice] = useState("");
  const latest = useRef(createLatest());
  const inFlight = useRef<AbortController | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const uid = useId().replace(/:/g, "");
  const panelId = `${uid}-panel`;
  const searchId = `${uid}-search`;
  const statusId = `${uid}-status`;
  const hintId = `${uid}-hint`;
  const errorId = `${uid}-error`;
  const key = source.key;
  const ready = source.ready;

  const setOpen = useCallback((next: boolean) => { setOpenState(next); onOpenChange?.(next); }, [onOpenChange]);

  const search = useCallback(async (q: string) => {
    if (!source.ready) return;
    const n = latest.current.next();
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const deadline = setTimeout(() => controller.abort(), SETUP_TIMEOUT_MS);
    setLoading(true);
    const outcome = await source.find(q.trim().slice(0, 60), controller.signal);
    clearTimeout(deadline);
    // A reply to an earlier scope or search changes nothing.
    if (!latest.current.isCurrent(n)) return;
    setLoading(false);
    if (outcome.kind === "ok") {
      setCandidates(outcome.data.candidates);
      setTruncated(outcome.data.truncated);
      setProblem(null);
      const count = outcome.data.candidates.length;
      setAnnouncement(count === 0
        ? "No eligible people match."
        : `${count} eligible ${count === 1 ? "person" : "people"} listed${outcome.data.truncated ? "; more match, so type more of the name" : ""}.`);
    } else {
      // Access may have changed: nothing from before is kept on screen.
      setCandidates(null);
      setTruncated(false);
      setProblem(outcome);
      setAnnouncement("");
    }
  }, [source]);

  // The scope changed: drop every option and any choice made from them, at once.
  const firstKey = useRef(key);
  useEffect(() => {
    if (key === firstKey.current) return;
    firstKey.current = key;
    latest.current.invalidate();
    inFlight.current?.abort();
    setCandidates(null);
    setTruncated(false);
    setProblem(null);
    setLoading(false);
    if (value.action === "set") {
      onChange(editing ? { action: "keep" } : { action: "clear" });
      setNotice(words.scopeChanged);
    } else {
      setNotice(open ? "The account's scope changed. The list now shows people for the new scope." : "");
    }
    setAnnouncement("");
    if (open && source.ready) void search(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => () => {
    inFlight.current?.abort();
    if (debounce.current) clearTimeout(debounce.current);
  }, []);

  const openPanel = () => {
    setOpen(true);
    void search(query);
    requestAnimationFrame(() => searchRef.current?.focus());
  };
  const closePanel = () => {
    setOpen(false);
    latest.current.invalidate();
    inFlight.current?.abort();
    setLoading(false);
    requestAnimationFrame(() => toggleRef.current?.focus());
  };
  const onQuery = (q: string) => {
    setQuery(q);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { void search(q); }, 250);
  };

  const describedBy = [hintId, error ? errorId : null].filter(Boolean).join(" ");
  const chosenId = value.action === "set" ? value.candidate.selection_id : null;

  return (
    <fieldset className="dm-field dm-owner" data-testid={`${testPrefix}-picker-field`} aria-describedby={describedBy}>
      <legend className="dm-field-label">{words.legend}</legend>
      <p className="dm-owner-current" data-testid={`${testPrefix}-current`}>
        <span className="dm-muted">{value.action === "set" ? "Chosen: " : editing ? "Current: " : `${words.subject}: `}</span>
        <strong>{ownerWords(value, current)}</strong>
      </p>
      {review && value.action === "keep" && words.reviewNote && (
        <p className="dm-field-error" data-testid={`${testPrefix}-review-note`}>{words.reviewNote}</p>
      )}
      <p role="status" className="dm-field-hint dm-owner-notice" data-testid={`${testPrefix}-notice`}>{notice}</p>
      <span id={hintId} className="dm-field-hint">{ready ? words.hint : words.notReady}</span>
      <div className="dm-setup-actions">
        <button
          ref={toggleRef}
          id={id}
          type="button"
          className="dm-btn dm-btn-quiet"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-describedby={describedBy}
          disabled={!ready}
          onClick={() => (open ? closePanel() : openPanel())}
          data-testid={`${testPrefix}-picker-toggle`}
        >
          <UserRoundCheck className="size-4" aria-hidden="true" />
          {open ? "Close the list" : value.action === "set" ? "Choose someone else" : words.choose}
          {open ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
        </button>
        {editing && value.action !== "keep" && (
          <button type="button" className="dm-btn dm-btn-quiet" onClick={() => onChange({ action: "keep" })} data-testid={`${testPrefix}-keep`}>
            <Undo2 className="size-4" aria-hidden="true" /> Keep the current owner
          </button>
        )}
        {allowClear && (value.action === "set" || (editing && value.action === "keep" && current)) && (
          <button type="button" className="dm-btn dm-btn-quiet" onClick={() => onChange({ action: "clear" })} data-testid={`${testPrefix}-clear`}>
            <UserRoundX className="size-4" aria-hidden="true" /> No owner
          </button>
        )}
      </div>
      {open && (
        <div id={panelId} className="dm-owner-panel" data-testid={`${testPrefix}-picker`} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); closePanel(); } }}>
          <div className="dm-field">
            <label htmlFor={searchId}>{words.search}</label>
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              className="dm-input"
              value={query}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={statusId}
              onChange={(e) => onQuery(e.target.value)}
              data-testid={`${testPrefix}-search`}
            />
          </div>
          <p id={statusId} role="status" className="dm-field-hint" data-testid={`${testPrefix}-status`}>{loading ? "Searching…" : announcement}</p>
          {problem && <Outcome result={problem} onRetry={() => void search(query)} retrying={loading} />}
          {candidates && candidates.length === 0 && !loading && (
            <p className="dm-xs dm-muted" data-testid={`${testPrefix}-none`}>{words.none}</p>
          )}
          {candidates && candidates.length > 0 && (
            <fieldset className="dm-owner-options" aria-busy={loading}>
              <legend className="sr-only">{words.options}</legend>
              {candidates.map((c) => (
                <label key={c.selection_id} className="dm-check-row dm-owner-option">
                  <input
                    type="radio"
                    className="dm-check"
                    name={`${uid}-owner`}
                    checked={chosenId === c.selection_id}
                    onChange={() => { onChange({ action: "set", candidate: c }); setAnnouncement(`${c.display_name} chosen.`); setNotice(""); }}
                    data-testid={`${testPrefix}-option`}
                  />
                  <span className="dm-owner-name">
                    {c.display_name}
                    {c.label && <span className="dm-muted"> · {c.label}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {truncated && <p className="dm-xs dm-muted" data-testid={`${testPrefix}-more`}>More people match. Type more of the name to narrow the list.</p>}
          <div className="dm-setup-actions">
            <button type="button" className="dm-btn" onClick={closePanel} data-testid={`${testPrefix}-done`}>Done</button>
          </div>
        </div>
      )}
      {error && <span id={errorId} className="dm-field-error" data-testid={`${testPrefix}-error`}>{error}</span>}
    </fieldset>
  );
}
