"use client";

/**
 * DM-05: people and access. Employees are pre-provisioned by the identity provider; here an
 * administrator assigns roles at a scope within their own delegated scope, and expires or
 * revokes them. Effective access is shown with why each part was granted. Nobody changes
 * their own access, nobody grants outside their scope, and the last administrator cannot be
 * removed: the API refuses each of these even if the page were bypassed.
 *
 * DM-05R-F: only a company-wide people administrator (access.employees.manage) gets the
 * directory. A delegated access administrator (access.grants.manage) finds one person at a
 * time through a server-filtered lookup and works with an opaque selection, never an ID;
 * managing the organisation alone opens neither.
 *
 * DM-05A: someone with no access in the delegated administrator's scope is not found at all, and
 * the page says who gives a first role instead of hinting that anyone was left out.
 */

import { CalendarX, Plus, ShieldOff, UserRound } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { settle, timeout, type Schemas, type SetupClient } from "@/lib/setup/api";
import { KIND_WORDS, REASONS, outsideScopeWords, type Tone } from "@/lib/setup/model";
import { ErrorSummary, Field, Loading, Outcome, Recovered, Saved, StateBadge, useConfirmedChange, useFocusTarget, useOpenedHeading, useResource, useRevalidation } from "./common";
import { when } from "./organisation-step";
import { PAGE_SIZE, PersonPicker, type OwnerChoice, type PickerSource, type PickerWords } from "./owner-picker";
import type { StepProps } from "./setup-wizard";

type Person = Schemas["Person"];
type Grant = Schemas["AccessGrantView"];

const PERSON_STATUS: Record<Person["status"], { word: string; tone: Tone }> = {
  active: { word: "Active", tone: "good" },
  pending: { word: "Pending", tone: "warn" },
  disabled: { word: "Disabled", tone: "quiet" },
  exited: { word: "Left", tone: "quiet" },
};

export function PeopleStep(props: StepProps) {
  // Someone who can't assign access (an IT administrator, for one) gets no list of people and
  // no Access buttons that would lead nowhere: the step says whose it is instead.
  const step = props.status.steps.find((s) => s.id === "people");
  if (step?.state === "not_yours") {
    return (
      <section className="dm-section" aria-label="People and access" data-testid="people-step">
        <div className="dm-card dm-state" data-testid="people-not-yours">
          <h2 className="dm-state-title">Access is assigned by an administrator</h2>
          <p className="dm-muted">You can&apos;t see or change anyone&apos;s access here. {step.next_owner ? `Next step: ${step.next_owner}.` : null}</p>
        </div>
      </section>
    );
  }
  const caps = props.status.capabilities;
  const delegated = caps.includes("access.grants.manage");
  if (delegated && !caps.includes("access.employees.manage")) return <AssigneeLookup {...props} />;
  return <PeopleDirectory {...props} delegated={delegated} />;
}

const ASSIGNEE_WORDS: PickerWords = {
  subject: "Person",
  legend: "Find a person",
  hint: "Only people who have access in the part you administer are listed. A company administrator gives someone their first role.",
  notReady: "",
  search: "Search by name",
  options: "People you can administer",
  none: "No one you administer matches. A company administrator gives someone their first role.",
  choose: "Find a person",
  scopeChanged: "",
};

/** The delegated lookup: POST /setup/people/assignees. Role templates arrive with each answer. */
export function assigneeSource(client: SetupClient, onRoles: (roles: Schemas["RoleTemplateView"][]) => void): PickerSource {
  return {
    key: "assignees",
    ready: true,
    find: async (q, signal) => {
      const r = await settle(() => client.POST("/api/v1/setup/people/assignees", { body: { query: q, limit: PAGE_SIZE }, signal }));
      if (r.kind === "ok") onRoles(r.data.roles);
      return r;
    },
  };
}

function AssigneeLookup({ client, status, refreshStatus }: StepProps) {
  const [choice, setChoice] = useState<OwnerChoice>({ action: "clear" });
  const [roles, setRoles] = useState<Schemas["RoleTemplateView"][]>([]);
  const [left, setLeft] = useState<string | null>(null);
  const source = useMemo(() => assigneeSource(client, setRoles), [client]);
  const uid = useId().replace(/:/g, "");
  const chosen = choice.action === "set" ? choice.candidate : null;
  return (
    <section className="dm-section" aria-label="People and access" data-testid="people-step">
      <p className="dm-muted dm-small" data-testid="assignee-intro">
        You administer access for part of the company. Find a person by name to see what they can use and why, and to change it within your own scope.
      </p>
      <div className="dm-card dm-card-body" data-testid="assignee-lookup">
        <PersonPicker source={source} words={ASSIGNEE_WORDS} allowClear={false} testPrefix="assignee" editing={false} current={null} review={false}
          value={choice} onChange={(next) => { setChoice(next); setLeft(null); }} id={`${uid}-find`} />
      </div>
      {left && (
        <p role="status" className="dm-notice dm-notice-info" data-testid="assignee-left">
          {left} has no access left in the part you administer, so they are no longer listed here. A company administrator gives their next role.
        </p>
      )}
      {chosen && (
        <div className="dm-card dm-card-body" data-testid="assignee-person">
          <h2 className="dm-h2">{chosen.display_name}</h2>
          <PersonAccess key={chosen.selection_id} client={client} roles={roles} status={status} onChanged={async () => refreshStatus()}
            onHidden={() => { setLeft(chosen.display_name); setChoice({ action: "clear" }); }}
            person={{ employee_id: chosen.selection_id, display_name: chosen.display_name, role_label: null, status: "active", is_self: false, is_administrator: false }} />
        </div>
      )}
    </section>
  );
}

function PeopleDirectory(props: StepProps & { delegated: boolean }) {
  const { client, status, refreshStatus, focusTarget, delegated } = props;
  const people = useResource(() => settle(() => client.GET("/api/v1/setup/people", { signal: timeout() })), [client]);
  const [selected, setSelected] = useState<string | null>(null);
  useFocusTarget(focusTarget, Boolean(people.data));

  // People administration scoped below the company is not the directory: find people instead.
  if (!people.data && delegated && people.problem?.kind === "refused" && people.problem.status === 403) {
    return <AssigneeLookup {...props} />;
  }
  if (!people.data && people.loading) return <Loading label="Loading people" />;
  if (!people.data && people.problem) return <Outcome result={people.problem} onRetry={() => void people.reload()} retrying={people.loading} />;
  const list = people.data?.people ?? [];

  return (
    <section className="dm-section" aria-label="People and access" data-testid="people-step">
      {people.recovered && <Recovered onDismiss={people.dismissRecovered} />}
      {people.problem && <Outcome result={people.problem} onRetry={() => void people.reload()} retrying={people.loading} />}
      <p className="dm-muted dm-small">
        People are added by your sign-in provider. Choose a person to see what they can use and why, and to change it within your own scope.
      </p>
      {list.length === 0 ? (
        <div className="dm-card dm-state" data-testid="people-empty">
          <h2 className="dm-state-title">No people yet</h2>
          <p className="dm-muted">Employees appear here once your sign-in provider has created them.</p>
        </div>
      ) : (
        <div className="dm-card">
          <ul className="dm-setup-list">
            {list.map((p) => (
              <li key={p.employee_id} id={`item-person:${p.employee_id}`} tabIndex={-1} data-testid={`person-${p.display_name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
                <div className="dm-setup-row">
                  <div className="dm-setup-row-main">
                    <span className="dm-setup-row-name">{p.display_name}{p.is_self && <span className="dm-muted dm-small"> (you)</span>}</span>
                    <span className="dm-xs dm-muted">{p.role_label}</span>
                  </div>
                  <div className="dm-setup-tags">
                    <StateBadge tone={PERSON_STATUS[p.status].tone} word={PERSON_STATUS[p.status].word} />
                    {p.is_administrator && <StateBadge tone="info" word="Administrator" glyph="shield" />}
                    <button type="button" className="dm-btn dm-btn-quiet" aria-expanded={selected === p.employee_id}
                      onClick={() => setSelected(selected === p.employee_id ? null : p.employee_id)} data-testid={`open-person-${p.employee_id}`}>
                      <UserRound className="size-4" aria-hidden="true" /> {selected === p.employee_id ? "Close" : "Access"}
                    </button>
                  </div>
                </div>
                {selected === p.employee_id && (
                  <PersonAccess client={client} person={p} roles={people.data?.roles ?? []} status={status}
                    onChanged={async () => { await people.reload(); refreshStatus(); }} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

interface Group { key: string; title: string; scope: string; live: boolean; grants: Grant[] }

function groupGrants(grants: readonly Grant[], roles: readonly Schemas["RoleTemplateView"][]): Group[] {
  const groups = new Map<string, Group>();
  for (const g of grants) {
    const key = `${g.role ?? g.capability}|${g.scope_kind}:${g.scope_key}|${g.live}`;
    const title = g.role ? roles.find((r) => r.key === g.role)?.title ?? g.role.replace(/_/g, " ") : g.capability;
    const existing = groups.get(key);
    if (existing) existing.grants.push(g);
    else groups.set(key, { key, title, scope: `${KIND_WORDS[g.scope_kind] ?? g.scope_kind} ${g.scope_name}`, live: g.live, grants: [g] });
  }
  return [...groups.values()].sort((a, b) => Number(b.live) - Number(a.live));
}

function PersonAccess({ client, person, roles, status, onChanged, onHidden }: {
  client: StepProps["client"]; person: Person; roles: readonly Schemas["RoleTemplateView"][]; status: Schemas["SetupStatus"]; onChanged: () => Promise<void>;
  /** After a change that ended this person's last access in the administrator's scope. */
  onHidden?: () => void;
}) {
  const access = useResource(() => settle(() => client.GET("/api/v1/setup/people/{employee_id}/access", {
    params: { path: { employee_id: person.employee_id } }, signal: timeout(),
  })), [client, person.employee_id]);
  const org = useResource(() => settle(() => client.GET("/api/v1/setup/organisation", { signal: timeout() })), [client]);
  const change = useConfirmedChange();
  const [assigning, setAssigning] = useState(false);
  const groups = useMemo(() => groupGrants(access.data?.grants ?? [], roles), [access.data, roles]);
  const self = person.is_self;
  const mayChange = !self && person.status !== "exited" && (status.capabilities.includes("access.grants.manage") || status.capabilities.includes("access.administrators.manage"));
  const after = async () => {
    const now = await access.reload();
    await onChanged();
    if (onHidden && now.kind === "refused" && now.status === 403) onHidden();
  };

  const send = (body: Schemas["AccessChange"]) => settle(() => client.POST("/api/v1/setup/people/{employee_id}/access", {
    params: { path: { employee_id: person.employee_id } }, body, signal: timeout(),
  }));

  return (
    <div className="flex flex-col gap-3" style={{ marginTop: 12 }} data-testid="person-access">
      {change.saved && <Saved>{change.saved}</Saved>}
      {access.problem && <Outcome result={access.problem} onRetry={() => void access.reload()} retrying={access.loading} />}
      {self && <p className="dm-notice dm-notice-info" role="note" data-testid="self-note">You can&apos;t change your own access. Another administrator can.</p>}
      {!access.data && access.loading && <p className="dm-xs dm-muted" role="status">Loading access…</p>}
      {access.data && (
        <>
          <div>
            <h3 className="dm-small" style={{ fontWeight: 700, margin: 0 }}>Effective access</h3>
            {access.data.effective.length === 0 ? (
              <p className="dm-xs dm-muted" data-testid="effective-none">None. This person can sign in but sees nothing until a role is assigned.</p>
            ) : (
              <ul className="dm-setup-tags" style={{ listStyle: "none", padding: 0, margin: "6px 0 0" }} data-testid="effective-access">
                {access.data.effective.map((c) => <li key={c}><span className="dm-pill">{c}</span></li>)}
              </ul>
            )}
          </div>
          {groups.length > 0 && (
            <div className="dm-table-wrap">
              <table className="dm-table" data-testid="grant-table">
                <caption className="sr-only">Access of {person.display_name}, with why each part was granted</caption>
                <thead><tr><th scope="col">Role</th><th scope="col">Where</th><th scope="col">Why</th><th scope="col">Until</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.key}>
                      <td>
                        <span style={{ fontWeight: 650 }}>{g.title}</span>
                        {!g.live && <> <StateBadge tone="quiet" word="Ended" /></>}
                        <span className="dm-xs dm-muted block">{g.grants.map((x) => x.capability).join(", ")}</span>
                      </td>
                      <td>{g.scope}</td>
                      <td className="dm-xs">{g.grants[0]!.why}</td>
                      <td className="dm-xs">{g.grants[0]!.valid_until ? when(g.grants[0]!.valid_until) : "No end date"}</td>
                      <td>
                        {g.live && mayChange && (
                          <div className="dm-setup-actions">
                            <ExpireButton group={g} person={person} onAsk={(until) => change.ask({
                              title: `End ${g.title} for ${person.display_name}`,
                              lines: [["Person", person.display_name], ["Role", g.title], ["Where", g.scope], ["Ends", when(until)]],
                              reasons: REASONS.access,
                              confirmLabel: "Set end date",
                              send: (reason) => send({ action: "expire", grant_ids: g.grants.map((x) => x.grant_id), valid_until: until, reason }),
                              done: after,
                              savedText: `${g.title} for ${person.display_name} now ends ${when(until)}.`,
                              reload: () => void access.reload(),
                            })} />
                            <button type="button" className="dm-btn dm-btn-quiet" data-testid={`revoke-${g.key}`} onClick={() => change.ask({
                              title: `Revoke ${g.title} from ${person.display_name}`,
                              lines: [["Person", person.display_name], ["Role", g.title], ["Where", g.scope], ["Takes effect", "Immediately, including open sessions"]],
                              reasons: REASONS.access,
                              confirmLabel: "Revoke",
                              danger: true,
                              send: (reason) => send({ action: "revoke", grant_ids: g.grants.map((x) => x.grant_id), reason }),
                              done: after,
                              savedText: `Revoked ${g.title} from ${person.display_name}.`,
                              reload: () => void access.reload(),
                            })}>
                              <ShieldOff className="size-4" aria-hidden="true" /> Revoke
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {mayChange && person.status === "active" && !assigning && (
            <div><button type="button" className="dm-btn dm-btn-quiet" onClick={() => setAssigning(true)} data-testid="assign-role"><Plus className="size-4" aria-hidden="true" /> Assign a role</button></div>
          )}
          {mayChange && person.status !== "active" && <p className="dm-xs dm-muted">Only active employees can be given a role.</p>}
          {assigning && (
            <AssignForm roles={roles} nodes={org.data?.nodes ?? null} onCancel={() => setAssigning(false)} onSubmit={(a) => change.ask({
              title: `Give ${person.display_name} the ${a.role.title} role`,
              lines: [
                ["Person", person.display_name],
                ["Role", a.role.title],
                ["Where", `${KIND_WORDS[a.scopeKind]} ${a.scopeName}`],
                ["Allows", a.role.capabilities.join(", ")],
                ["Until", a.until ? when(a.until) : "No end date"],
              ],
              reasons: REASONS.access,
              confirmLabel: "Assign role",
              send: (reason) => send({ action: "assign", grant_ids: [], role: a.role.key, scope_kind: a.scopeKind as Schemas["AccessChange"]["scope_kind"], scope_key: a.scopeKey, valid_until: a.until, reason }),
              done: async () => { setAssigning(false); await after(); },
              savedText: `${person.display_name} now has the ${a.role.title} role at ${a.scopeName}.`,
            })} />
          )}
        </>
      )}
      {change.dialog}
    </div>
  );
}

function endOfDay(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = new Date(`${day}T23:59:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function ExpireButton({ group, person, onAsk }: { group: Group; person: Person; onAsk: (until: string) => void }) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  if (!open) {
    return (
      <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setOpen(true)} data-testid={`expire-${group.key}`}>
        <CalendarX className="size-4" aria-hidden="true" /> Set end date
      </button>
    );
  }
  return (
    <form className="dm-setup-actions" aria-label={`End date for ${group.title}, ${person.display_name}`} noValidate onSubmit={(e) => {
      e.preventDefault();
      const until = endOfDay(day);
      if (!until || new Date(until).getTime() <= Date.now()) { setProblem("Choose a date from today onwards."); return; }
      setProblem(undefined);
      onAsk(until);
    }}>
      <Field label="Last day" error={problem}>
        {(f) => <input id={f.id} type="date" className="dm-input" value={day} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDay(e.target.value)} data-testid="expire-date" />}
      </Field>
      <button type="submit" className="dm-btn dm-btn-quiet">Review</button>
      <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

interface Assignment { role: Schemas["RoleTemplateView"]; scopeKind: string; scopeKey: string; scopeName: string; until: string | null }

function AssignForm({ roles, nodes, onCancel, onSubmit }: {
  roles: readonly Schemas["RoleTemplateView"][]; nodes: readonly Schemas["OrgNode"][] | null; onCancel: () => void; onSubmit: (a: Assignment) => void;
}) {
  const [roleKey, setRoleKey] = useState("");
  const [scope, setScope] = useState("");
  const [day, setDay] = useState("");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const heading = useOpenedHeading<HTMLHeadingElement>();
  const uid = useId().replace(/:/g, "");
  const fid = (k: string) => `${uid}-${k}`;
  const role = roles.find((r) => r.key === roleKey);
  const scopes = (nodes ?? []).filter((n) => role?.scope_kinds.includes(n.kind) && n.status !== "inactive");
  const node = scopes.find((n) => `${n.kind}:${n.key}` === scope);
  const until = day ? endOfDay(day) : null;
  const fresh: Record<string, string> = {};
  if (!role) fresh.role = "Choose a role.";
  if (!node) fresh.scope = "Choose where the role applies.";
  if (day && (!until || new Date(until).getTime() <= Date.now())) fresh.until = "Choose a date from today onwards, or leave it empty.";
  useRevalidation(attempt, problems, setProblems, fresh);
  return (
    <form className="dm-card dm-card-body dm-form" aria-labelledby={fid("title")} noValidate data-testid="assign-form" onSubmit={(e) => {
      e.preventDefault();
      const p = fresh;
      setProblems(p);
      setAttempt((n) => n + 1);
      if (Object.keys(p).length || !role || !node) return;
      onSubmit({ role, scopeKind: node.kind, scopeKey: node.key, scopeName: node.name, until });
    }}>
      <h3 id={fid("title")} ref={heading} tabIndex={-1} className="dm-small dm-form-title" style={{ fontWeight: 700, margin: 0 }} data-testid="assign-form-title">Assign a role</h3>
      <ErrorSummary attempt={attempt} problems={(["role", "scope", "until"] as const).filter((k) => problems[k]).map((k) => [fid(k), problems[k]!] as const)} />
      <div className="dm-form-grid">
        <Field label="Role" error={problems.role} hint={role?.description} id={fid("role")}>
          {(f) => (
            <select id={f.id} className="dm-select" value={roleKey} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => { setRoleKey(e.target.value); setScope(""); }} data-testid="assign-role-choice">
              <option value="">Choose…</option>
              {roles.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
            </select>
          )}
        </Field>
        <Field label="Where it applies" error={problems.scope} id={fid("scope")} hint={nodes === null ? "The organisation isn't available right now." : role && scopes.length === 0 ? outsideScopeWords(role.scope_kinds) : role ? `${role.scope_kinds.map((k) => KIND_WORDS[k] ?? k).join(" or ")} within your scope.` : undefined}>
          {(f) => (
            <select id={f.id} className="dm-select" value={scope} disabled={!role} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setScope(e.target.value)} data-testid="assign-scope">
              <option value="">Choose…</option>
              {scopes.map((n) => <option key={`${n.kind}:${n.key}`} value={`${n.kind}:${n.key}`}>{KIND_WORDS[n.kind]} {n.name} ({n.key})</option>)}
            </select>
          )}
        </Field>
        <Field label="Last day (optional)" error={problems.until} id={fid("until")}>
          {(f) => <input id={f.id} type="date" className="dm-input" value={day} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDay(e.target.value)} />}
        </Field>
      </div>
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" data-testid="assign-submit">Review role</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
