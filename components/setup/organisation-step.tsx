"use client";

/**
 * DM-05: the organisation. Markets, brands, legal entities, outlets, kitchens and opening
 * projects, each with a stable key, its parents, time zone, trading-day cutoff and currency.
 * An outlet or project cannot be activated without an accountable owner; an owner who left
 * is flagged, never silently replaced. Every change is confirmed with a reason, saved with
 * the person's name and the time, and kept in history.
 *
 * DM-05R-F: managing the organisation does not open the people directory. An owner is chosen
 * from a server-filtered list for that one record (people whose access covers it), by an
 * opaque selection that only this record's owner assignment accepts.
 *
 * DM-05A: an owner whose access ended is shown as "Needs owner review" as soon as it is true,
 * and someone who doesn't manage the whole company is never told that a record doesn't exist,
 * only that none is visible in their scope.
 */

import { History, Pencil, Plus, UserRoundCheck } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { settle, timeout, type Schemas, type SetupClient } from "@/lib/setup/api";
import {
  CURRENCY, CUTOFF, KIND_WORDS, PARENT_KINDS, REASONS, TIMEZONE, emptyNodeDraft, managesCompany, nodeCreateBody, nodeDraftProblems,
  outsideScopeWords, ownershipWords,
  type NodeDraft, type NodeKind, type Tone,
} from "@/lib/setup/model";
import { ErrorSummary, Field, Loading, Outcome, Recovered, Saved, StateBadge, useConfirmedChange, useFocusTarget, useOpenedHeading, useResource, useRevalidation } from "./common";
import { PAGE_SIZE, PersonPicker, type Candidate, type OwnerChoice, type PickerSource, type PickerWords } from "./owner-picker";
import type { StepProps } from "./setup-wizard";

type OrgNode = Schemas["OrgNode"];

const ORDER = ["company", "market", "brand", "legal_entity", "outlet", "kitchen", "project"] as const;
const CREATABLE: readonly NodeKind[] = ["market", "brand", "legal_entity", "outlet", "kitchen", "project"];

const STATUS: Record<OrgNode["status"], { word: string; tone: Tone }> = {
  draft: { word: "Draft", tone: "warn" },
  active: { word: "Active", tone: "good" },
  inactive: { word: "Inactive", tone: "quiet" },
};

/** The record kinds an organisation is built from, and so worth naming when none is visible. */
const STRUCTURE = ["market", "brand", "legal_entity", "outlet"] as const;

export function OrganisationStep({ client, status, refreshStatus, focusTarget }: StepProps) {
  const org = useResource(() => settle(() => client.GET("/api/v1/setup/organisation", { signal: timeout() })), [client]);
  const may = status.capabilities.includes("organisation.manage");
  const change = useConfirmedChange();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [owning, setOwning] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  useFocusTarget(focusTarget, Boolean(org.data));

  const nodes = useMemo(() => org.data?.nodes ?? [], [org.data]);
  // The company record exists from the claim; "empty" means nothing has been added under it.
  const added = nodes.filter((n) => n.kind !== "company").length;
  const whole = managesCompany(nodes);
  const unseen = STRUCTURE.filter((kind) => !nodes.some((n) => n.kind === kind));
  const grouped = useMemo(() => ORDER.map((kind) => [kind, nodes.filter((n) => n.kind === kind)] as const).filter(([, list]) => list.length), [nodes]);
  const after = async () => { await org.reload(); refreshStatus(); };

  if (!org.data && org.loading) return <Loading label="Loading the organisation" />;
  if (!org.data && org.problem) return <Outcome result={org.problem} onRetry={() => void org.reload()} retrying={org.loading} />;

  return (
    <section className="dm-section" aria-label="Organisation records" data-testid="organisation-step">
      {org.recovered && <Recovered onDismiss={org.dismissRecovered} />}
      {org.problem && <Outcome result={org.problem} onRetry={() => void org.reload()} retrying={org.loading} />}
      {change.saved && <Saved>{change.saved}</Saved>}
      {!may && (
        <p className="dm-notice dm-notice-info" role="note" data-testid="organisation-read-only">
          You can see the records your work needs. Changing them is for an administrator.
        </p>
      )}
      {may && !adding && (
        <div>
          <button type="button" className="dm-btn" onClick={() => setAdding(true)} data-testid="org-add">
            <Plus className="size-4" aria-hidden="true" /> Add a record
          </button>
        </div>
      )}
      {may && adding && (
        <NodeForm
          nodes={nodes}
          companyKey={status.company?.key ?? ""}
          onCancel={() => setAdding(false)}
          onSubmit={(draft) => change.ask({
            title: `Add ${KIND_WORDS[draft.kind]!.toLowerCase()} “${draft.name.trim()}”`,
            lines: [
              ["Record", `${KIND_WORDS[draft.kind]} ${draft.key}`],
              ["Belongs to", PARENT_KINDS[draft.kind].map((k) => k === "company" ? status.company?.name ?? "Company" : nameOf(nodes, k, draft.parents[k])).join(", ")],
              ...(draft.kind === "outlet" ? [["Trading day", `Starts ${draft.cutoff} ${draft.timezone}, ${draft.currency}`] as const] : []),
              ["Saved as", "Draft (activate it once it has an owner)"],
            ],
            reasons: REASONS.organisation,
            confirmLabel: "Save record",
            send: (reason) => settle(() => client.POST("/api/v1/setup/organisation/nodes", { body: nodeCreateBody({ ...draft, parents: { ...draft.parents, company: status.company?.key ?? "" } }, reason), signal: timeout() })),
            done: async () => { setAdding(false); await after(); },
            savedText: `Saved ${draft.name.trim()} as a draft.`,
          })}
        />
      )}

      {!whole && unseen.length > 0 && (
        <p className="dm-notice dm-notice-info" role="note" data-testid="organisation-scope-note">
          {outsideScopeWords(unseen)} Records outside your scope aren&apos;t shown or counted here.
        </p>
      )}
      {added === 0 && whole && (
        <div className="dm-card dm-state" data-testid="organisation-empty">
          <h2 className="dm-state-title">No records yet</h2>
          <p className="dm-muted">Start with a market, a brand and a legal entity; outlets and opening projects sit under them.</p>
        </div>
      )}
      {nodes.length > 0 && (
        grouped.map(([kind, list]) => (
          <section key={kind} className="dm-card" aria-labelledby={`org-${kind}`}>
            <div className="dm-card-head"><h2 id={`org-${kind}`} className="dm-h2">{plural(kind)} <span className="dm-muted dm-small">({list.length})</span></h2></div>
            <ul className="dm-setup-list">
              {list.map((n) => {
                const id = `${n.kind}:${n.key}`;
                const own = ownershipWords(n);
                return (
                  <li key={id} id={`item-${id}`} tabIndex={-1} data-testid={`node-${n.kind}-${n.key}`}>
                    <div className="dm-setup-row">
                      <div className="dm-setup-row-main">
                        <span className="dm-setup-row-name">{n.name}</span>
                        <span className="dm-xs dm-muted">
                          {KIND_WORDS[n.kind]} · {n.key}
                          {n.parents.length > 0 && ` · under ${n.parents.map((p) => describeParent(nodes, p)).join(", ")}`}
                        </span>
                        {(n.timezone || n.currency || n.trading_day_cutoff || n.opens_on) && (
                          <span className="dm-xs dm-muted">
                            {[n.timezone, n.currency, n.trading_day_cutoff && `trading day starts ${n.trading_day_cutoff}`, n.opens_on && `opens ${n.opens_on}`].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        {n.owner && <span className="dm-xs">Owner: {n.owner.display_name}</span>}
                      </div>
                      <div className="dm-setup-tags">
                        <StateBadge tone={STATUS[n.status].tone} word={STATUS[n.status].word} />
                        {own && <StateBadge tone={own.tone} word={own.word} testId={`ownership-${n.kind}-${n.key}`} />}
                      </div>
                    </div>
                    {own?.why && (
                      <p className="dm-xs dm-field-error" style={{ margin: "6px 0 0" }} data-testid={`ownership-why-${n.kind}-${n.key}`}>
                        {own.why} {n.may_manage ? "Activating it waits until then." : "An organisation administrator chooses the new owner."}
                      </p>
                    )}
                    {n.may_manage && n.kind !== "company" && (
                      <div className="dm-setup-actions" style={{ marginTop: 8 }}>
                        <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setEditing(editing === id ? null : id)} aria-expanded={editing === id} data-testid={`edit-${n.kind}-${n.key}`}>
                          <Pencil className="size-4" aria-hidden="true" /> Edit
                        </button>
                        {(n.kind === "outlet" || n.kind === "project") && (
                          <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setOwning(owning === id ? null : id)} aria-expanded={owning === id} data-testid={`owner-${n.kind}-${n.key}`}>
                            <UserRoundCheck className="size-4" aria-hidden="true" /> {own?.why ? "Choose a new owner" : n.owner ? "Change owner" : "Assign owner"}
                          </button>
                        )}
                        <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setHistory(history === id ? null : id)} aria-expanded={history === id} data-testid={`history-${n.kind}-${n.key}`}>
                          <History className="size-4" aria-hidden="true" /> Owner history
                        </button>
                      </div>
                    )}
                    {editing === id && (
                      <EditForm node={n} onCancel={() => setEditing(null)} onSubmit={(next) => change.ask({
                        title: `Change ${n.name}`,
                        lines: changeLines(n, next),
                        reasons: REASONS.organisation,
                        confirmLabel: "Save change",
                        send: (reason) => settle(() => client.POST("/api/v1/setup/organisation/nodes/{kind}/{key}", {
                          params: { path: { kind: n.kind, key: n.key } },
                          body: { expected_revision: n.revision, reason, ...next },
                          signal: timeout(),
                        })),
                        done: async () => { setEditing(null); await after(); },
                        savedText: `Saved the change to ${n.name}.`,
                        reload: () => void org.reload(),
                      })} />
                    )}
                    {owning === id && (
                      <OwnerForm client={client} node={n} onCancel={() => setOwning(null)} onSubmit={(person) => change.ask({
                        title: `Make ${person.display_name} accountable for ${n.name}`,
                        lines: [
                          ["Record", `${KIND_WORDS[n.kind]} ${n.name}`],
                          ["Previous owner", n.owner?.display_name ?? "None"],
                          ["New owner", person.display_name],
                          ["Access", "Ownership grants no access. Assign access in People and access."],
                        ],
                        reasons: REASONS.owner,
                        confirmLabel: "Assign owner",
                        send: (reason) => settle(() => client.POST("/api/v1/setup/organisation/nodes/{kind}/{key}/owner", {
                          params: { path: { kind: n.kind, key: n.key } },
                          body: { expected_revision: n.revision, owner_selection: person.selection_id, reason },
                          signal: timeout(),
                        })),
                        done: async () => { setOwning(null); await after(); },
                        savedText: `${person.display_name} is now accountable for ${n.name}.`,
                        reload: () => void org.reload(),
                      })} />
                    )}
                    {history === id && <OwnerHistoryView client={client} node={n} />}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {change.dialog}
    </section>
  );
}

function plural(kind: string): string {
  return ({ company: "Company", market: "Markets", brand: "Brands", legal_entity: "Legal entities", outlet: "Outlets", kitchen: "Kitchens", project: "Opening projects" } as Record<string, string>)[kind] ?? kind;
}

function nameOf(nodes: readonly OrgNode[], kind: string, key: string | undefined): string {
  return nodes.find((n) => n.kind === kind && n.key === key)?.name ?? key ?? "";
}

function describeParent(nodes: readonly OrgNode[], parent: string): string {
  const [kind, key] = parent.split(":");
  return nameOf(nodes, kind ?? "", key);
}

function NodeForm({ nodes, companyKey, onCancel, onSubmit }: { nodes: readonly OrgNode[]; companyKey: string; onCancel: () => void; onSubmit: (draft: NodeDraft) => void }) {
  const [draft, setDraft] = useState<NodeDraft>(() => emptyNodeDraft("market"));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const heading = useOpenedHeading<HTMLHeadingElement>();
  const parents = PARENT_KINDS[draft.kind].filter((k) => k !== "company");
  const whole = managesCompany(nodes);
  const located = draft.kind === "outlet" || draft.kind === "project";
  const set = (patch: Partial<NodeDraft>) => setDraft({ ...draft, ...patch });
  const fresh = nodeDraftProblems({ ...draft, parents: { ...draft.parents, company: companyKey } });
  useRevalidation(attempt, problems, setProblems, fresh);
  return (
    <form className="dm-card dm-card-body dm-form" aria-labelledby="org-form-title" data-testid="org-form" noValidate onSubmit={(e) => {
      e.preventDefault();
      const next = fresh;
      setProblems(next);
      setAttempt((n) => n + 1);
      // DM-05R: the summary at the top takes focus and lists each problem with a link to it.
      if (Object.keys(next).length === 0) onSubmit(draft);
    }}>
      <h2 id="org-form-title" ref={heading} tabIndex={-1} className="dm-h2 dm-form-title" data-testid="org-form-title">Add a record</h2>
      <ErrorSummary attempt={attempt} problems={Object.entries(problems).map(([k, v]) => [`org-field-${k}`, v] as const)} />
      <div className="dm-form-grid">
        <Field label="Kind" id="org-field-kind">
          {(f) => (
            <select id={f.id} className="dm-select" value={draft.kind} onChange={(e) => set({ kind: e.target.value as NodeKind, parents: {} })} data-testid="org-kind">
              {CREATABLE.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}
            </select>
          )}
        </Field>
        <Field label="Name" error={problems.name} id="org-field-name">
          {(f) => <input id={f.id} className="dm-input" value={draft.name} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => set({ name: e.target.value })} data-testid="org-name" />}
        </Field>
        <Field label="Code" hint="Stable and unique for its kind; names may repeat." error={problems.key} id="org-field-key">
          {(f) => <input id={f.id} className="dm-input" value={draft.key} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => set({ key: e.target.value.trim() })} data-testid="org-key" />}
        </Field>
        {parents.map((kind) => {
          const options = nodes.filter((n) => n.kind === kind && n.status !== "inactive");
          return (
            <Field key={kind} label={KIND_WORDS[kind]!} error={problems[`parent_${kind}`]} id={`org-field-parent_${kind}`}
              hint={options.length ? undefined : whole ? `Add a ${KIND_WORDS[kind]!.toLowerCase()} first.` : outsideScopeWords([kind])}>
              {(f) => (
                <select id={f.id} className="dm-select" value={draft.parents[kind] ?? ""} aria-invalid={f.invalid} aria-describedby={f.describedBy}
                  onChange={(e) => set({ parents: { ...draft.parents, [kind]: e.target.value } })} data-testid={`org-parent-${kind}`}>
                  <option value="">Choose…</option>
                  {options.map((n) => <option key={n.key} value={n.key}>{n.name} ({n.key})</option>)}
                </select>
              )}
            </Field>
          );
        })}
        {located && (
          <Field label="Time zone" error={problems.timezone} id="org-field-timezone">
            {(f) => <input id={f.id} className="dm-input" value={draft.timezone} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => set({ timezone: e.target.value })} data-testid="org-timezone" />}
          </Field>
        )}
        {(draft.kind === "outlet" || draft.kind === "legal_entity" || draft.kind === "project") && (
          <Field label="Currency" error={problems.currency} id="org-field-currency">
            {(f) => <input id={f.id} className="dm-input" value={draft.currency} maxLength={3} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} data-testid="org-currency" />}
          </Field>
        )}
        {draft.kind === "outlet" && (
          <Field label="Trading day starts" hint="Sales before this local time count towards the previous day." error={problems.cutoff} id="org-field-cutoff">
            {(f) => <input id={f.id} className="dm-input" value={draft.cutoff} inputMode="numeric" aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => set({ cutoff: e.target.value })} data-testid="org-cutoff" />}
          </Field>
        )}
        {draft.kind === "project" && (
          <Field label="Planned opening" error={problems.opensOn} id="org-field-opensOn">
            {(f) => <input id={f.id} type="date" className="dm-input" value={draft.opensOn} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => set({ opensOn: e.target.value })} data-testid="org-opens" />}
          </Field>
        )}
      </div>
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" data-testid="org-submit">Review and save</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

type NodeEdit = Omit<Schemas["NodeUpdate"], "expected_revision" | "reason">;

function EditForm({ node, onCancel, onSubmit }: { node: OrgNode; onCancel: () => void; onSubmit: (next: NodeEdit) => void }) {
  const [draft, setDraft] = useState({
    name: node.name, status: node.status, timezone: node.timezone ?? "", currency: node.currency ?? "", cutoff: node.trading_day_cutoff ?? "", opensOn: node.opens_on ?? "",
  });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const heading = useOpenedHeading<HTMLHeadingElement>();
  const uid = useId().replace(/:/g, "");
  const fid = (k: string) => `${uid}-${k}`;
  const blocked = (node.kind === "outlet" || node.kind === "project") && node.ownership !== "assigned";
  const fresh: Record<string, string> = {};
  if (!draft.name.trim()) fresh.name = "Enter a name.";
  if (draft.timezone && !TIMEZONE.test(draft.timezone)) fresh.timezone = "Choose a time zone such as Asia/Singapore.";
  if (draft.currency && !CURRENCY.test(draft.currency)) fresh.currency = "Use a three-letter currency code.";
  if (node.kind === "outlet" && !CUTOFF.test(draft.cutoff)) fresh.cutoff = "Use 24-hour time, for example 04:00.";
  if (draft.status === "active" && blocked) fresh.status = "Assign an accountable owner before activating.";
  useRevalidation(attempt, problems, setProblems, fresh);
  return (
    <form className="dm-form" style={{ marginTop: 12 }} aria-labelledby={fid("title")} noValidate data-testid="edit-form" onSubmit={(e) => {
      e.preventDefault();
      const p = fresh;
      setProblems(p);
      setAttempt((n) => n + 1);
      if (Object.keys(p).length) return;
      onSubmit({
        name: draft.name.trim(),
        status: draft.status,
        timezone: draft.timezone || null,
        currency: draft.currency || null,
        trading_day_cutoff: node.kind === "outlet" ? draft.cutoff : null,
        opens_on: node.kind === "project" ? draft.opensOn || null : null,
      });
    }}>
      <h3 id={fid("title")} ref={heading} tabIndex={-1} className="dm-small dm-form-title" style={{ fontWeight: 700, margin: 0 }}>Change {node.name}</h3>
      <ErrorSummary attempt={attempt} problems={(["name", "status", "timezone", "currency", "cutoff"] as const).filter((k) => problems[k]).map((k) => [fid(k), problems[k]!] as const)} />
      <div className="dm-form-grid">
        <Field label="Name" error={problems.name} id={fid("name")}>
          {(f) => <input id={f.id} className="dm-input" value={draft.name} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDraft({ ...draft, name: e.target.value })} data-testid="edit-name" />}
        </Field>
        <Field label="Status" error={problems.status} id={fid("status")} hint={blocked ? "Activation needs an accountable owner." : undefined}>
          {(f) => (
            <select id={f.id} className="dm-select" value={draft.status} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDraft({ ...draft, status: e.target.value as OrgNode["status"] })} data-testid="edit-status">
              <option value="draft">Draft</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          )}
        </Field>
        {(node.kind === "outlet" || node.kind === "project") && (
          <Field label="Time zone" error={problems.timezone} id={fid("timezone")}>
            {(f) => <input id={f.id} className="dm-input" value={draft.timezone} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} />}
          </Field>
        )}
        {(node.kind === "outlet" || node.kind === "legal_entity" || node.kind === "project") && (
          <Field label="Currency" error={problems.currency} id={fid("currency")}>
            {(f) => <input id={f.id} className="dm-input" value={draft.currency} maxLength={3} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })} />}
          </Field>
        )}
        {node.kind === "outlet" && (
          <Field label="Trading day starts" error={problems.cutoff} id={fid("cutoff")}>
            {(f) => <input id={f.id} className="dm-input" value={draft.cutoff} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDraft({ ...draft, cutoff: e.target.value })} data-testid="edit-cutoff" />}
          </Field>
        )}
        {node.kind === "project" && (
          <Field label="Planned opening">
            {(f) => <input id={f.id} type="date" className="dm-input" value={draft.opensOn} onChange={(e) => setDraft({ ...draft, opensOn: e.target.value })} />}
          </Field>
        )}
      </div>
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" data-testid="edit-submit">Review change</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function changeLines(node: OrgNode, next: NodeEdit): (readonly [string, string])[] {
  const lines: (readonly [string, string])[] = [["Record", `${KIND_WORDS[node.kind]} ${node.name} (${node.key})`]];
  if (next.name !== node.name) lines.push(["Name", `${node.name} → ${next.name}`]);
  if (next.status !== node.status) lines.push(["Status", `${STATUS[node.status].word} → ${STATUS[next.status].word}`]);
  if ((next.timezone ?? null) !== node.timezone) lines.push(["Time zone", `${node.timezone ?? "None"} → ${next.timezone ?? "None"}`]);
  if ((next.currency ?? null) !== node.currency) lines.push(["Currency", `${node.currency ?? "None"} → ${next.currency ?? "None"}`]);
  if ((next.trading_day_cutoff ?? null) !== node.trading_day_cutoff) lines.push(["Trading day starts", `${node.trading_day_cutoff ?? "None"} → ${next.trading_day_cutoff ?? "None"}`]);
  if (lines.length === 1) lines.push(["Change", "Nothing differs from the saved version"]);
  return lines;
}

const NODE_OWNER_WORDS: PickerWords = {
  subject: "Owner",
  legend: "Accountable owner",
  hint: "Only active people whose access covers this record are listed. Ownership grants no access.",
  notReady: "This record can't have an owner yet.",
  search: "Search eligible people",
  options: "Eligible people",
  none: "No one whose access covers this record matches. An administrator gives access in People and access.",
  choose: "Choose an owner",
  scopeChanged: "The record changed, so the owner you chose was cleared. Choose again from the new list.",
};

/** The outlet or project owner source: POST /setup/organisation/nodes/{kind}/{key}/owner-candidates. */
export function nodeOwnerSource(client: SetupClient, node: Pick<OrgNode, "kind" | "key" | "revision">): PickerSource {
  return {
    key: `${node.kind}:${node.key}:${node.revision}`,
    ready: node.kind === "outlet" || node.kind === "project",
    find: (q, signal) => settle(() => client.POST("/api/v1/setup/organisation/nodes/{kind}/{key}/owner-candidates", {
      params: { path: { kind: node.kind, key: node.key } },
      body: { query: q, limit: PAGE_SIZE },
      signal,
    })),
  };
}

function OwnerForm({ client, node, onCancel, onSubmit }: { client: SetupClient; node: OrgNode; onCancel: () => void; onSubmit: (p: Candidate) => void }) {
  const [choice, setChoice] = useState<OwnerChoice>({ action: "clear" });
  const [problem, setProblem] = useState<string | undefined>();
  const heading = useOpenedHeading<HTMLHeadingElement>();
  const uid = useId().replace(/:/g, "");
  const source = useMemo(() => nodeOwnerSource(client, node), [client, node]);
  return (
    <form className="dm-form" style={{ marginTop: 12 }} aria-labelledby={`${uid}-title`} noValidate data-testid="owner-form" onSubmit={(e) => {
      e.preventDefault();
      if (choice.action !== "set") { setProblem("Choose an eligible owner."); document.getElementById(`${uid}-choice`)?.focus(); return; }
      onSubmit(choice.candidate);
    }}>
      <h3 id={`${uid}-title`} ref={heading} tabIndex={-1} className="dm-small dm-form-title" style={{ fontWeight: 700, margin: 0 }}>Owner of {node.name}</h3>
      {node.owner && <p className="dm-xs dm-muted" style={{ margin: 0 }} data-testid="node-owner-existing">Current owner: {node.owner.display_name}</p>}
      <PersonPicker
        source={source}
        words={NODE_OWNER_WORDS}
        allowClear={false}
        testPrefix="node-owner"
        editing={false}
        current={null}
        review={false}
        value={choice}
        onChange={(next) => { setChoice(next); if (next.action === "set") setProblem(undefined); }}
        error={problem}
        id={`${uid}-choice`}
      />
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" data-testid="owner-submit">Review owner</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function OwnerHistoryView({ client, node }: { client: StepProps["client"]; node: OrgNode }) {
  const h = useResource(() => settle(() => client.GET("/api/v1/setup/organisation/nodes/{kind}/{key}/owners", {
    params: { path: { kind: node.kind, key: node.key } }, signal: timeout(),
  })), [client, node.kind, node.key, node.revision]);
  if (!h.data && h.loading) return <p className="dm-xs dm-muted" role="status">Loading history…</p>;
  if (h.problem) return <Outcome result={h.problem} onRetry={() => void h.reload()} retrying={h.loading} />;
  const entries = h.data?.entries ?? [];
  return (
    <div className="dm-table-wrap" style={{ marginTop: 12 }} data-testid={`owner-history-${node.kind}-${node.key}`}>
      {entries.length === 0 ? <p className="dm-xs dm-muted">No owner has been assigned yet.</p> : (
        <table className="dm-table">
          <caption className="sr-only">Owner history of {node.name}</caption>
          <thead><tr><th scope="col">Owner</th><th scope="col">From</th><th scope="col">Until</th><th scope="col">Reason</th></tr></thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={i}><td>{e.owner}</td><td>{when(e.assigned_at)}</td><td>{e.ended_at ? when(e.ended_at) : "Current"}</td><td>{e.reason.replace(/_/g, " ")}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function when(iso: string): string {
  return new Intl.DateTimeFormat("en-SG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
