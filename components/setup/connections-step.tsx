"use client";

/**
 * DM-05: the connections registry. One entry per channel account (WhatsApp Business, Gmail,
 * Outlook, Instagram, Facebook Pages, Google Business Profile) with its owner, outlets or
 * brand, allowed operations, state, revision, last local check and last sync. Credentials
 * are opaque references chosen by label; no value is ever shown. A local check is bound to
 * the revision it started from, so a revocation is immediate and a late result cannot bring
 * a connection back. No provider is contacted in this phase: live operations are shown
 * disabled with the reason.
 *
 * DM-05R: the accountable owner is chosen with the owner picker (./owner-picker), which asks
 * the API for the people whose access covers the account's scope. This step never reads the
 * people directory; a connection lists its owner by name only, flagged when they need review.
 * DM-05R-F: an account without an eligible owner (none, or one no longer eligible) can't be
 * checked, made ready or enabled; the card says so and leads to the fix.
 */

import { Ban, CirclePlay, KeyRound, Pencil, Plus, Power, ShieldCheck, Undo2, UserRoundCheck } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { settle, timeout, type Result, type Schemas } from "@/lib/setup/api";
import { CONNECTION_STATES, REASONS, syncWords } from "@/lib/setup/model";
import { ErrorSummary, Field, Loading, Outcome, Recovered, Saved, StateBadge, useAction, useConfirmedChange, useFocusTarget, useOpenedHeading, useResource, useRevalidation } from "./common";
import { OwnerPicker, createOwner, ownerWords, updateOwner, type OwnerChoice } from "./owner-picker";
import { when } from "./organisation-step";
import type { StepProps } from "./setup-wizard";

type Connection = Schemas["ConnectionView"];
type Provider = Schemas["ProviderView"];
type Routing = Connection["routing"];

const LOCAL_CHECK: Record<Schemas["Readiness"]["local_check"], string> = {
  verified: "Verified on this installation",
  not_checked: "Not checked",
  expired: "Authorisation expired",
  failed: "Check failed",
  unavailable: "Check unavailable",
};

const ROUTING_WORDS: Record<Routing, string> = {
  single_outlet: "One outlet",
  brand: "The whole brand",
  explicit: "Several outlets, each with its own route key",
};

export function ConnectionsStep({ client, refreshStatus, focusTarget }: StepProps) {
  const list = useResource(() => settle(() => client.GET("/api/v1/setup/connections", { signal: timeout() })), [client]);
  const org = useResource(() => settle(() => client.GET("/api/v1/setup/organisation", { signal: timeout() })), [client]);
  const [registering, setRegistering] = useState<{ provider?: Provider["key"]; account?: string } | null>(null);
  const change = useConfirmedChange();
  useFocusTarget(focusTarget, Boolean(list.data));
  const after = async () => { await list.reload(); refreshStatus(); };

  if (!list.data && list.loading) return <Loading label="Loading connections" />;
  if (!list.data && list.problem) return <Outcome result={list.problem} onRetry={() => void list.reload()} retrying={list.loading} />;
  const data = list.data!;
  const manageable = data.providers.filter((p) => p.may_manage);
  // The company record is visible only to someone whose connection work covers all of it.
  const whole = Boolean(org.data?.nodes.some((n) => n.kind === "company"));

  return (
    <section className="dm-section" aria-label="Connections" data-testid="connections-step">
      {list.recovered && <Recovered onDismiss={list.dismissRecovered} />}
      {list.problem && <Outcome result={list.problem} onRetry={() => void list.reload()} retrying={list.loading} />}
      {change.saved && <Saved>{change.saved}</Saved>}
      <p className="dm-notice dm-notice-info" role="note">
        No provider is contacted in this phase. A local check confirms that the credential reference resolves on this installation;
        live access arrives with each provider&apos;s adapter (DM-05A to DM-05C).
      </p>

      {data.reviews.length > 0 && (
        <section className="dm-card" aria-labelledby="reviews-heading" data-testid="connection-reviews">
          <div className="dm-card-head"><h2 id="reviews-heading" className="dm-h2">Accounts to review ({data.reviews.length})</h2></div>
          <ul className="dm-setup-list">
            {data.reviews.map((r) => (
              <li key={r.review_id} id={`item-review-${r.review_id}`} tabIndex={-1}>
                <div className="dm-setup-row">
                  <div className="dm-setup-row-main">
                    <span className="dm-setup-row-name">{data.providers.find((p) => p.key === r.provider)?.label ?? r.provider} · {r.provider_account_id}</span>
                    <span className="dm-xs dm-muted">
                      {r.reason === "unknown_account" ? "A credential reaches this account, but it isn't registered. Nothing from it is used." : "Its scope is ambiguous. Nothing is routed until it is mapped."}
                      {" "}Found {when(r.found_at)}.
                    </span>
                  </div>
                  {r.reason === "unknown_account" && manageable.some((p) => p.key === r.provider) && (
                    <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setRegistering({ provider: r.provider, account: r.provider_account_id })}>Register it</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {manageable.length > 0 && !registering && (
        <div><button type="button" className="dm-btn" onClick={() => setRegistering({})} data-testid="connection-add"><Plus className="size-4" aria-hidden="true" /> Register an account</button></div>
      )}
      {registering && (
        <ConnectionForm
          client={client}
          providers={manageable}
          nodes={org.data?.nodes ?? []}
          initial={registering}
          onCancel={() => setRegistering(null)}
          onSubmit={(draft) => change.ask({
            title: `Register ${draft.display_name}`,
            lines: formLines(draft, manageable, org.data?.nodes ?? [], null),
            reasons: REASONS.connection,
            confirmLabel: "Register",
            send: (reason) => {
              const { owner, ...rest } = draft;
              return settle(() => client.POST("/api/v1/setup/connections", { body: { ...rest, ...createOwner(owner), reason }, signal: timeout() }));
            },
            done: async () => { setRegistering(null); await after(); },
            savedText: `Registered ${draft.display_name}. Run a local check when it's ready.`,
          })}
        />
      )}

      {data.connections.length === 0 ? (
        <div className="dm-card dm-state" data-testid="connections-empty">
          <h2 className="dm-state-title">{whole && manageable.length ? "No connections yet" : "No connections are visible in your current scope"}</h2>
          <p className="dm-muted">{manageable.length ? "Register the company's channel accounts, one at a time." : "Connections are registered by the IT administrator."}</p>
        </div>
      ) : (
        data.connections.map((c) => (
          <ConnectionCard key={c.connection_id} client={client} c={c} provider={data.providers.find((p) => p.key === c.provider)}
            nodes={org.data?.nodes ?? []} ask={change.ask} onChanged={after} reload={() => void list.reload()} />
        ))
      )}
      {change.dialog}
    </section>
  );
}

/** What the form hands over: the API fields plus the owner choice (sent as a selection ID). */
type Draft = Omit<Schemas["ConnectionCreate"], "reason" | "owner_selection"> & { owner: OwnerChoice };

function formLines(d: Draft, providers: readonly Provider[], nodes: readonly Schemas["OrgNode"][], current: string | null): (readonly [string, string])[] {
  const provider = providers.find((p) => p.key === (d as Draft).provider);
  const parent = nodes.find((n) => n.kind === d.parent_kind && n.key === d.parent_key);
  return [
    ...(provider ? [["Provider", provider.label] as const] : []),
    ...("provider_account_id" in d ? [["Account", d.provider_account_id] as const] : []),
    ["Belongs to", parent?.name ?? d.parent_key],
    ["Routes to", d.routing === "brand" ? "The whole brand" : (d.outlets ?? []).map((o) => nodes.find((n) => n.kind === "outlet" && n.key === o.outlet_key)?.name ?? o.outlet_key).join(", ") || "Not set"],
    ["Accountable owner", ownerWords(d.owner, current)],
    ...(d.owner.action === "clear" ? [["Readiness", "Without an eligible owner it can't be checked, made ready or enabled"] as const] : []),
    ["Access", "Ownership grants no access to the account or its messages"],
    ["Allowed operations", (d.allowed_operations ?? []).length ? (d.allowed_operations ?? []).join(", ") : "None"],
    ["Live access", "Not enabled in this phase"],
  ];
}

function ConnectionCard({ client, c, provider, nodes, ask, onChanged, reload }: {
  client: StepProps["client"]; c: Connection; provider: Provider | undefined; nodes: readonly Schemas["OrgNode"][];
  ask: ReturnType<typeof useConfirmedChange>["ask"]; onChanged: () => Promise<void>; reload: () => void;
}) {
  const st = CONNECTION_STATES[c.state];
  const check = useAction<Schemas["ConnectionCheck"]>();
  const [editing, setEditing] = useState(false);
  const [reauth, setReauth] = useState(false);
  const may = provider?.may_manage ?? false;
  const ended = c.state === "revoked";
  const reviewId = `owner-review-${c.connection_id}`;
  // An operational connection always has an eligible, accountable owner.
  const ownerBlocked = !ended && (c.owner_state === "missing" || c.owner_state === "review");

  const setState = (state: "disabled" | "enabled" | "revoked") => ask({
    title: state === "revoked" ? `Revoke ${c.display_name}` : state === "disabled" ? `Disable ${c.display_name}` : `Enable ${c.display_name}`,
    lines: [
      ["Connection", `${c.provider_label} · ${c.display_name}`],
      ["Account", c.provider_account_id],
      ["Revision", `${c.revision} → ${c.revision + 1}`],
      ["Takes effect", state === "revoked" ? "Immediately and permanently; a check still running is ignored" : "Immediately"],
    ],
    reasons: REASONS.connection,
    confirmLabel: state === "revoked" ? "Revoke" : state === "disabled" ? "Disable" : "Enable",
    danger: state !== "enabled",
    send: (reason) => settle(() => client.POST("/api/v1/setup/connections/{connection_id}/state", {
      params: { path: { connection_id: c.connection_id } }, body: { expected_revision: c.revision, state, reason }, signal: timeout(),
    })),
    done: onChanged,
    savedText: state === "revoked" ? `Revoked ${c.display_name}.` : state === "disabled" ? `Disabled ${c.display_name}.` : `Enabled ${c.display_name}.`,
    reload,
  });

  const verify = async () => {
    const outcome = await check.run(() => settle(() => client.POST("/api/v1/setup/connections/{connection_id}/verify", {
      params: { path: { connection_id: c.connection_id } }, signal: AbortSignal.timeout(30_000),
    })));
    if (outcome.kind === "ok") await onChanged();
  };

  return (
    <section className="dm-card" id={`item-${c.connection_id}`} tabIndex={-1} aria-labelledby={`conn-${c.connection_id}`} data-testid={`connection-${c.provider}-${c.provider_account_id}`}>
      <div className="dm-card-head">
        <h2 id={`conn-${c.connection_id}`} className="dm-h2">{c.provider_label} · {c.display_name}</h2>
        <StateBadge tone={st.tone} word={st.word} testId="connection-state" />
      </div>
      <div className="dm-card-body flex flex-col gap-3">
        <p className="dm-xs dm-muted">{st.meaning}{c.failure ? ` ${c.failure}` : ""}</p>
        {ownerBlocked && (
          <div id={reviewId} className="dm-notice dm-notice-warn" role="note" data-owner-state={c.owner_state}
            data-testid={c.owner_state === "review" ? "owner-review-notice" : "owner-missing-notice"}>
            <p style={{ margin: 0 }}><strong>Choose an eligible owner.</strong>{" "}
              {c.owner_state === "review"
                ? "The accountable owner is no longer eligible for this account's scope. Nothing was reassigned."
                : "This account has no accountable owner."}
              {" "}Until an eligible owner is chosen it can&apos;t be checked, made ready, enabled or used.
            </p>
            {may && !editing && (
              <button type="button" className="dm-btn dm-btn-quiet" style={{ marginTop: 8 }} onClick={() => setEditing(true)} data-testid="owner-fix">
                <UserRoundCheck className="size-4" aria-hidden="true" /> Choose an eligible owner
              </button>
            )}
          </div>
        )}
        <dl className="dm-meta">
          <dt>Account</dt><dd>{c.provider_account_id}</dd>
          <dt>Belongs to</dt><dd>{nodes.find((n) => n.kind === c.parent_kind && n.key === c.parent_key)?.name ?? c.parent_key}</dd>
          <dt>Routes to</dt><dd>{c.routing === "brand" ? "The whole brand" : c.outlets.map((o) => `${nodes.find((n) => n.kind === "outlet" && n.key === o.outlet_key)?.name ?? o.outlet_key}${o.route_key ? ` (${o.route_key})` : ""}`).join(", ") || "Not set"}</dd>
          <dt>Owner</dt>
          <dd data-testid="connection-owner-name">
            {c.owner ? c.owner.display_name : "None"}
            {!ended && c.owner_state === "review" && <> <StateBadge tone="bad" word="Needs review" glyph="warn" testId="owner-review" /></>}
            {!ended && c.owner_state === "missing" && <> <StateBadge tone="warn" word="Owner needed" glyph="warn" testId="owner-missing" /></>}
          </dd>
          <dt>Credential</dt><dd>{c.credential_label ?? "None attached"}{c.authorised_until ? `, authorised until ${when(c.authorised_until)}` : ""}</dd>
          <dt>Local check</dt><dd>{LOCAL_CHECK[c.readiness.local_check]}{c.last_verified_at ? `, ${when(c.last_verified_at)}` : ""}</dd>
          <dt>Provider</dt><dd>Not verified with the provider</dd>
          <dt>Sync</dt><dd data-testid="sync-label">{c.sync_label || syncWords(c.last_sync_at)}</dd>
          <dt>Revision</dt><dd>{c.revision}</dd>
        </dl>
        <div>
          <h3 className="dm-small" style={{ fontWeight: 700, margin: "0 0 6px" }}>Operations</h3>
          <ul className="dm-setup-list" style={{ border: "1px solid var(--dm-divider)", borderRadius: 8 }}>
            {c.operations.map((o) => (
              <li key={o.key} style={{ padding: "8px 12px" }}>
                <div className="dm-setup-row">
                  <span className="dm-small">{o.label}</span>
                  <div className="dm-setup-tags">
                    <StateBadge tone={o.allowed ? "info" : "quiet"} word={o.allowed ? "Allowed" : "Not allowed"} />
                    <button type="button" className="dm-btn dm-btn-quiet" disabled aria-describedby={`live-${c.connection_id}-${o.key}`}>Use live</button>
                  </div>
                </div>
                <span id={`live-${c.connection_id}-${o.key}`} className="dm-explain">{o.explanation}</span>
              </li>
            ))}
          </ul>
        </div>
        {check.result && (
          check.result.kind === "ok" ? (
            <p role="status" className={`dm-notice ${check.result.data.outcome === "ok" ? "dm-notice-good" : check.result.data.outcome === "stale" || check.result.data.outcome === "expired" ? "dm-notice-warn" : "dm-notice-bad"}`} data-testid="check-outcome" data-outcome={check.result.data.outcome}>
              {check.result.data.message}
            </p>
          ) : <Outcome result={check.result} onRetry={() => void verify()} retrying={check.busy} onReload={reload} />
        )}
        {may && !ended && (
          <div className="dm-setup-actions">
            {c.state !== "disabled" && c.state !== "needs_mapping" && (
              <button type="button" className="dm-btn" onClick={() => void verify()} disabled={check.busy || ownerBlocked} aria-describedby={ownerBlocked ? reviewId : undefined} data-testid="connection-verify">
                <CirclePlay className="size-4" aria-hidden="true" /> {check.busy ? "Checking…" : "Run local check"}
              </button>
            )}
            <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setEditing(!editing)} aria-expanded={editing} data-testid="connection-edit">
              <Pencil className="size-4" aria-hidden="true" /> {c.state === "needs_mapping" ? "Map outlets" : "Edit"}
            </button>
            {(c.state === "needs_reauth" || c.state === "ready_local" || c.state === "owner_required" || c.state === "draft") && (
              <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setReauth(!reauth)} aria-expanded={reauth} data-testid="connection-reauth">
                <KeyRound className="size-4" aria-hidden="true" /> Reauthorise
              </button>
            )}
            {c.state === "disabled" ? (
              <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setState("enabled")} disabled={ownerBlocked} aria-describedby={ownerBlocked ? reviewId : undefined} data-testid="connection-enable"><Undo2 className="size-4" aria-hidden="true" /> Enable</button>
            ) : (
              <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setState("disabled")} data-testid="connection-disable"><Power className="size-4" aria-hidden="true" /> Disable</button>
            )}
            <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setState("revoked")} data-testid="connection-revoke"><Ban className="size-4" aria-hidden="true" /> Revoke</button>
          </div>
        )}
        {may && c.state === "disabled" && <p className="dm-xs dm-muted">A disabled connection can&apos;t be checked. Enable it first.</p>}
        {may && c.state === "needs_mapping" && <p className="dm-xs dm-muted">Map its outlets before running a local check.</p>}
        {editing && provider && (
          <ConnectionForm client={client} providers={[provider]} nodes={nodes} editing={c} onCancel={() => setEditing(false)} onSubmit={(d) => ask({
            title: `Change ${c.display_name}`,
            lines: [...formLines(d, [provider], nodes, c.owner?.display_name ?? null), ["Revision", `${c.revision} → ${c.revision + 1}`]],
            reasons: REASONS.connection,
            confirmLabel: "Save change",
            send: (reason) => settle(() => client.POST("/api/v1/setup/connections/{connection_id}", {
              params: { path: { connection_id: c.connection_id } },
              body: { expected_revision: c.revision, display_name: d.display_name, parent_kind: d.parent_kind, parent_key: d.parent_key, ...updateOwner(d.owner), allowed_operations: d.allowed_operations, routing: d.routing, outlets: d.outlets, reason },
              signal: timeout(),
            })),
            done: async () => { setEditing(false); await onChanged(); },
            savedText: `Saved the change to ${c.display_name}.`,
            reload,
          })} />
        )}
        {reauth && (
          <ReauthoriseForm client={client} c={c} onCancel={() => setReauth(false)} onSubmit={(choice) => ask({
            title: `Attach a renewed credential to ${c.display_name}`,
            lines: [["Connection", `${c.provider_label} · ${c.display_name}`], ["Credential", choice.label], ["Revision", `${c.revision} → ${c.revision + 1}`], ["Next", "Run a local check"]],
            reasons: REASONS.connection,
            confirmLabel: "Reauthorise",
            send: (reason) => settle(() => client.POST("/api/v1/setup/connections/{connection_id}/reauthorise", {
              params: { path: { connection_id: c.connection_id } }, body: { expected_revision: c.revision, credential_id: choice.credential_id, reason }, signal: timeout(),
            })),
            done: async () => { setReauth(false); await onChanged(); },
            savedText: `Attached ${choice.label}. Run a local check to confirm it.`,
            reload,
          })} />
        )}
      </div>
    </section>
  );
}

function useChoices(client: StepProps["client"], provider: string) {
  return useResource<Schemas["CredentialChoices"]>(
    () => provider
      ? settle(() => client.GET("/api/v1/setup/connections/credentials", { params: { query: { provider: provider as Provider["key"] } }, signal: timeout() }))
      : Promise.resolve({ kind: "ok", data: { choices: [] } } as Result<Schemas["CredentialChoices"]>),
    [client, provider],
  );
}

function ReauthoriseForm({ client, c, onCancel, onSubmit }: { client: StepProps["client"]; c: Connection; onCancel: () => void; onSubmit: (choice: Schemas["CredentialChoice"]) => void }) {
  const choices = useChoices(client, c.provider);
  const [chosen, setChosen] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const usable = (choices.data?.choices ?? []).filter((x) => x.provider_account_id === c.provider_account_id && x.label !== c.credential_label);
  return (
    <form className="dm-form" aria-label={`Reauthorise ${c.display_name}`} noValidate onSubmit={(e) => {
      e.preventDefault();
      const choice = usable.find((x) => x.credential_id === chosen);
      if (!choice) { setProblem("Choose the renewed credential reference."); return; }
      onSubmit(choice);
    }}>
      {choices.problem && <Outcome result={choices.problem} onRetry={() => void choices.reload()} retrying={choices.loading} />}
      <Field label="Renewed credential reference" error={problem} hint={usable.length ? "Shown by label; the value is never displayed." : "No other approved credential reference exists for this account."}>
        {(f) => (
          <select id={f.id} className="dm-select" value={chosen} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setChosen(e.target.value)} data-testid="reauth-choice">
            <option value="">Choose…</option>
            {usable.map((x) => <option key={x.credential_id} value={x.credential_id}>{x.label}</option>)}
          </select>
        )}
      </Field>
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" disabled={!usable.length} data-testid="reauth-submit"><ShieldCheck className="size-4" aria-hidden="true" /> Review</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ConnectionForm({ client, providers, nodes, initial, editing, onCancel, onSubmit }: {
  client: StepProps["client"]; providers: readonly Provider[]; nodes: readonly Schemas["OrgNode"][];
  initial?: { provider?: Provider["key"]; account?: string }; editing?: Connection; onCancel: () => void; onSubmit: (d: Draft) => void;
}) {
  const [provider, setProvider] = useState<Provider["key"] | "">(editing?.provider ?? initial?.provider ?? (providers.length === 1 ? providers[0]!.key : ""));
  const [credential, setCredential] = useState("");
  const [account, setAccount] = useState(editing?.provider_account_id ?? initial?.account ?? "");
  const [name, setName] = useState(editing?.display_name ?? "");
  const [parent, setParent] = useState(editing ? `${editing.parent_kind}:${editing.parent_key}` : "");
  const [routing, setRouting] = useState<Routing>(editing?.routing ?? "single_outlet");
  const [outlets, setOutlets] = useState<Record<string, string>>(() => Object.fromEntries((editing?.outlets ?? []).map((o) => [o.outlet_key, o.route_key ?? ""])));
  const [owner, setOwner] = useState<OwnerChoice>(editing ? { action: "keep" } : { action: "clear" });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [operations, setOperations] = useState<string[]>(editing?.operations.filter((o) => o.allowed).map((o) => o.key) ?? []);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const heading = useOpenedHeading<HTMLHeadingElement>();
  const uid = useId().replace(/:/g, "");
  const ids: Record<string, string> = {
    provider: `${uid}-provider`, account: `${uid}-account`, name: `${uid}-name`, parent: `${uid}-parent`, owner: `${uid}-owner`, outlets: `${uid}-outlets`,
  };
  const choices = useChoices(client, editing ? "" : provider);
  const spec = providers.find((p) => p.key === provider);
  const parents = nodes.filter((n) => (n.kind === "company" || n.kind === "brand") && n.status !== "inactive");
  const outletNodes = useMemo(() => nodes.filter((n) => n.kind === "outlet" && n.status !== "inactive"), [nodes]);
  const chosenOutlets = Object.keys(outlets);
  // The owner picker's scope: what this draft would route to right now.
  const scopeOutlets = routing === "brand" ? [] : chosenOutlets;

  const toggleOutlet = (key: string) => {
    const next = { ...outlets };
    if (key in next) delete next[key];
    else if (routing === "single_outlet") { for (const k of Object.keys(next)) delete next[k]; next[key] = ""; }
    else next[key] = "";
    setOutlets(next);
  };

  const [parentKind, parentKey] = parent.split(":");
  const fresh: Record<string, string> = {};
  if (!spec) fresh.provider = "Choose the provider.";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(account)) fresh.account = "Enter the account's identifier.";
  if (!name.trim() || name.length > 120) fresh.name = "Enter a display name.";
  if (!parentKind || !parentKey) fresh.parent = "Choose the company or brand.";
  if (routing === "single_outlet" && chosenOutlets.length !== 1) fresh.outlets = "Choose exactly one outlet.";
  if (routing === "brand" && parentKind !== "brand") fresh.parent = "Brand-wide routing needs a brand.";
  if (routing === "explicit") {
    const keys = chosenOutlets.map((k) => outlets[k]?.trim() ?? "");
    if (chosenOutlets.length < 2) fresh.outlets = "Choose at least two outlets.";
    else if (keys.some((k) => !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(k)) || new Set(keys).size !== keys.length) fresh.outlets = "Give each outlet its own route key.";
  }
  if (pickerOpen && owner.action !== "set") fresh.owner = "Choose one of the listed people, or select Done to leave the owner as it is.";
  useRevalidation(attempt, problems, setProblems, fresh);

  return (
    <form className="dm-card dm-card-body dm-form" aria-labelledby={`${uid}-heading`} noValidate data-testid="connection-form" onSubmit={(e) => {
      e.preventDefault();
      const p = fresh;
      setProblems(p);
      setAttempt((n) => n + 1);
      if (Object.keys(p).length || !spec) return;
      onSubmit({
        provider: spec.key,
        provider_account_id: account,
        display_name: name.trim(),
        parent_kind: parentKind as "company" | "brand",
        parent_key: parentKey!,
        owner,
        allowed_operations: operations,
        routing,
        outlets: routing === "brand" ? [] : chosenOutlets.map((k) => ({ outlet_key: k, route_key: routing === "explicit" ? outlets[k]!.trim() : null })),
        credential_id: editing ? null : credential || null,
      });
    }}>
      <h2 id={`${uid}-heading`} ref={heading} tabIndex={-1} className="dm-h2 dm-form-title" data-testid="connection-form-title">
        {editing ? `Change ${editing.display_name}` : "Register an account"}
      </h2>
      <ErrorSummary attempt={attempt} problems={(["provider", "account", "name", "parent", "outlets", "owner"] as const).filter((k) => problems[k]).map((k) => [ids[k]!, problems[k]!] as const)} />
      <div className="dm-form-grid">
        {!editing && (
          <Field label="Provider" error={problems.provider} id={ids.provider}>
            {(f) => (
              <select id={f.id} className="dm-select" value={provider} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => { setProvider(e.target.value as Provider["key"]); setCredential(""); setOperations([]); }} data-testid="connection-provider">
                <option value="">Choose…</option>
                {providers.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            )}
          </Field>
        )}
        {!editing && (
          <Field label="Credential reference" hint="Chosen by label from the approved references; the value is never shown.">
            {(f) => (
              <select id={f.id} className="dm-select" value={credential} disabled={!provider} aria-describedby={f.describedBy} onChange={(e) => {
                setCredential(e.target.value);
                const choice = choices.data?.choices.find((x) => x.credential_id === e.target.value);
                if (choice) setAccount(choice.provider_account_id);
              }} data-testid="connection-credential">
                <option value="">None yet</option>
                {(choices.data?.choices ?? []).map((x) => <option key={x.credential_id} value={x.credential_id}>{x.label}</option>)}
              </select>
            )}
          </Field>
        )}
        {!editing && (
          <Field label="Account identifier" error={problems.account} id={ids.account}>
            {(f) => <input id={f.id} className="dm-input" value={account} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setAccount(e.target.value.trim())} data-testid="connection-account" />}
          </Field>
        )}
        <Field label="Display name" error={problems.name} id={ids.name}>
          {(f) => <input id={f.id} className="dm-input" value={name} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setName(e.target.value)} data-testid="connection-name" />}
        </Field>
        <Field label="Belongs to" error={problems.parent} id={ids.parent}>
          {(f) => (
            <select id={f.id} className="dm-select" value={parent} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setParent(e.target.value)} data-testid="connection-parent">
              <option value="">Choose…</option>
              {parents.map((n) => <option key={`${n.kind}:${n.key}`} value={`${n.kind}:${n.key}`}>{n.kind === "company" ? "Company" : "Brand"}: {n.name}</option>)}
            </select>
          )}
        </Field>
        <Field label="Routing">
          {(f) => (
            <select id={f.id} className="dm-select" value={routing} onChange={(e) => { setRouting(e.target.value as Routing); setOutlets({}); }} data-testid="connection-routing">
              {(Object.keys(ROUTING_WORDS) as Routing[]).map((r) => <option key={r} value={r}>{ROUTING_WORDS[r]}</option>)}
            </select>
          )}
        </Field>
      </div>
      {routing !== "brand" && (
        <fieldset className="dm-field" aria-describedby={problems.outlets ? `${uid}-outlets-error` : undefined}>
          <legend className="dm-field-label">Outlets</legend>
          {outletNodes.length === 0 && <span className="dm-field-hint">No outlets are available to you.</span>}
          {outletNodes.map((n, i) => (
            <div key={n.key} className="dm-setup-actions">
              <label className="dm-check-row">
                <input type="checkbox" className="dm-check" id={i === 0 ? ids.outlets : undefined} checked={n.key in outlets} aria-invalid={problems.outlets ? true : undefined}
                  aria-describedby={problems.outlets ? `${uid}-outlets-error` : undefined} onChange={() => toggleOutlet(n.key)} data-testid={`connection-outlet-${n.key}`} />
                <span>{n.name} ({n.key})</span>
              </label>
              {routing === "explicit" && n.key in outlets && (
                <input className="dm-input" style={{ maxWidth: 220 }} aria-label={`Route key for ${n.name}`} value={outlets[n.key]} onChange={(e) => setOutlets({ ...outlets, [n.key]: e.target.value })} data-testid={`connection-route-${n.key}`} />
              )}
            </div>
          ))}
          {problems.outlets && <span id={`${uid}-outlets-error`} className="dm-field-error">{problems.outlets}</span>}
        </fieldset>
      )}
      <OwnerPicker
        client={client}
        id={ids.owner!}
        scope={{ provider, connectionId: editing?.connection_id ?? null, parent, outlets: scopeOutlets }}
        editing={Boolean(editing)}
        current={editing?.owner?.display_name ?? null}
        review={editing?.owner_state === "review"}
        value={owner}
        onChange={setOwner}
        onOpenChange={setPickerOpen}
        error={problems.owner}
      />
      {spec && (
        <fieldset className="dm-field">
          <legend className="dm-field-label">Allowed operations</legend>
          <span className="dm-field-hint">What Datamatic may do with this account once live access exists. None is live in this phase.</span>
          {spec.operations.map((o) => (
            <label key={o.key} className="dm-check-row">
              <input type="checkbox" className="dm-check" checked={operations.includes(o.key)} onChange={() => setOperations(operations.includes(o.key) ? operations.filter((x) => x !== o.key) : [...operations, o.key])} />
              <span>{o.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" data-testid="connection-submit">Review</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
