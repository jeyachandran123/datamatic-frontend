"use client";

/**
 * DM-05: source mappings. A bounded mapping file is checked first (checking saves nothing),
 * every row gets a status and a reason, and only a reviewer's explicit confirmation, with a
 * reason, applies it. Codes are never matched by name and there is no default outlet: what
 * cannot be mapped stays unmapped, with its accountable reviewer. Amounts appear only in the
 * reconciliation, and only for people allowed to see them.
 */

import { FileUp, ListChecks, Scale } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { settle, timeout, type Schemas } from "@/lib/setup/api";
import { CODE, KEY, MAX_MAPPING_BYTES, REASONS, ROW_REASONS, ROW_STATUSES, mappingFileProblem, type RowStatus } from "@/lib/setup/model";
import { ErrorSummary, Field, Loading, Outcome, Recovered, Saved, StateBadge, useAction, useConfirmedChange, useFocusTarget, useOpenedHeading, useResource, useRevalidation } from "./common";
import { when } from "./organisation-step";
import type { StepProps } from "./setup-wizard";

type Source = Schemas["MappingSourceView"];
type Preview = Schemas["MappingPreview"];
const FILTERS = ["all", "mapped", "unmapped", "ambiguous", "invalid", "excluded"] as const;
type Filter = (typeof FILTERS)[number];

export function MappingsStep({ client, refreshStatus, focusTarget }: StepProps) {
  const m = useResource(() => settle(() => client.GET("/api/v1/setup/mappings", { signal: timeout() })), [client]);
  useFocusTarget(focusTarget, Boolean(m.data));
  const after = async () => { await m.reload(); refreshStatus(); };

  if (!m.data && m.loading) return <Loading label="Loading mappings" />;
  if (!m.data && m.problem) return <Outcome result={m.problem} onRetry={() => void m.reload()} retrying={m.loading} />;
  const data = m.data!;

  return (
    <section className="dm-section" aria-label="Source mappings" data-testid="mappings-step">
      {m.recovered && <Recovered onDismiss={m.dismissRecovered} />}
      {m.problem && <Outcome result={m.problem} onRetry={() => void m.reload()} retrying={m.loading} />}
      <p className="dm-muted dm-small">
        Each source code is mapped to an outlet, kitchen or project by a reviewer, or excluded with a reason. Nothing is matched by name
        and nothing falls to a default outlet.
      </p>
      {data.may_review && <FileCheck client={client} sources={data.sources} onConfirmed={after} />}
      {data.sources.length === 0 ? (
        <div className="dm-card dm-state" data-testid="mappings-empty">
          {data.may_review || data.may_read_metadata || data.may_view_amounts ? (
            <>
              <h2 className="dm-state-title">No sources yet</h2>
              <p className="dm-muted">Sources appear once records from a till or another system have arrived. Until then there is nothing to map.</p>
            </>
          ) : (
            <>
              <h2 className="dm-state-title">No sources are visible in your current scope</h2>
              <p className="dm-muted">Source mappings are kept by a mapping reviewer.</p>
            </>
          )}
        </div>
      ) : (
        data.sources.map((s) => (
          <SourceCard key={`${s.source}:${s.account}`} client={client} source={s} destinations={data.destinations}
            mayReview={data.may_review} mayReadMetadata={data.may_read_metadata} mayViewAmounts={data.may_view_amounts} onChanged={after} reload={() => void m.reload()} />
        ))
      )}
    </section>
  );
}

function SourceCard({ client, source: s, destinations, mayReview, mayReadMetadata, mayViewAmounts, onChanged, reload }: {
  client: StepProps["client"]; source: Source; destinations: readonly Schemas["Destination"][]; mayReview: boolean; mayReadMetadata: boolean; mayViewAmounts: boolean;
  onChanged: () => Promise<void>; reload: () => void;
}) {
  const change = useConfirmedChange();
  const [mapping, setMapping] = useState<string | null>(null);
  const id = `${s.source}:${s.account}`;
  return (
    <section className="dm-card" id={`item-${id}`} tabIndex={-1} aria-labelledby={`src-${id}`} data-testid={`source-${s.source}-${s.account}`}>
      <div className="dm-card-head">
        <h2 id={`src-${id}`} className="dm-h2">{s.source} · {s.account}</h2>
        {/* Without the codes, empty lists say nothing about coverage: the reconciliation does. */}
        {mayReadMetadata && (
          <StateBadge tone={s.open_codes.length ? "warn" : s.revision ? "good" : "warn"}
            word={s.open_codes.length ? `${s.open_codes.length} unmapped` : s.revision ? "All mapped or excluded" : "Not reviewed"} />
        )}
      </div>
      <div className="dm-card-body flex flex-col gap-3">
        {change.saved && <Saved>{change.saved}</Saved>}
        <p className="dm-xs dm-muted">Revision {s.revision}. Accountable reviewer: {s.reviewer ?? "an administrator"}.</p>
        {s.open_codes.length > 0 && (
          <div className="dm-table-wrap">
            <table className="dm-table" data-testid="open-codes">
              <caption className="dm-small" style={{ textAlign: "left", fontWeight: 650 }}>Unmapped codes</caption>
              <thead><tr><th scope="col">Code</th><th scope="col">Seen</th><th scope="col" className="dm-num">Lines</th><th scope="col">Reviewer</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {s.open_codes.map((c) => (
                  <tr key={c.source_code}>
                    <td><code>{c.source_code}</code></td>
                    <td className="dm-xs">{c.first_seen === c.last_seen ? c.first_seen : `${c.first_seen} to ${c.last_seen}`}</td>
                    <td className="dm-num">{c.lines}</td>
                    <td className="dm-xs">{c.reviewer ?? "An administrator"}</td>
                    <td>{mayReview && <button type="button" className="dm-btn dm-btn-quiet" onClick={() => setMapping(c.source_code)} data-testid={`map-${c.source_code}`}>Map</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {mapping && (
          <DecisionForm code={mapping} first={s.open_codes.find((c) => c.source_code === mapping)?.first_seen ?? ""} destinations={destinations}
            onCancel={() => setMapping(null)} onSubmit={(d) => change.ask({
              title: `Map ${mapping} to ${d.name}`,
              lines: [["Source", `${s.source} · ${s.account}`], ["Code", mapping], ["Destination", d.name], ["From", d.from], ["Revision", `${s.revision} → ${s.revision + 1}`]],
              reasons: REASONS.mapping,
              confirmLabel: "Save mapping",
              send: (reason) => settle(() => client.POST("/api/v1/setup/mappings/decisions", {
                body: { source: s.source, account: s.account, source_code: mapping, destination_kind: d.kind, destination_key: d.key, effective_from: d.from, expected_revision: s.revision, reason },
                signal: timeout(),
              })),
              done: async () => { setMapping(null); await onChanged(); },
              savedText: `Mapped ${mapping} to ${d.name}.`,
              reload,
            })} />
        )}
        {!mayReadMetadata ? (
          <p className="dm-xs dm-muted" data-testid="amounts-only">You see this source&apos;s amounts. Its codes and mappings are kept by the reviewer.</p>
        ) : s.mappings.length > 0 ? (
          <details>
            <summary className="dm-small" style={{ cursor: "pointer", fontWeight: 650 }}>Reviewed mappings ({s.mappings.length})</summary>
            <div className="dm-table-wrap">
              <table className="dm-table" data-testid="mapping-history">
                <thead><tr><th scope="col">Code</th><th scope="col">Decision</th><th scope="col">Period</th><th scope="col">Decided</th></tr></thead>
                <tbody>
                  {s.mappings.map((e, i) => (
                    <tr key={`${e.source_code}-${i}`}>
                      <td><code>{e.source_code}</code></td>
                      <td>{e.decision === "mapped" ? `→ ${e.destination_name ?? e.destination_key}` : `Excluded (${(e.exclude_reason ?? "").replace(/_/g, " ")})`}</td>
                      <td className="dm-xs">{e.effective_from}{e.effective_to ? ` to ${e.effective_to}` : " onwards"}</td>
                      <td className="dm-xs">{e.decided_by ?? "Unknown"}, {when(e.decided_at)} · {e.reason.replace(/_/g, " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ) : <p className="dm-xs dm-muted">No reviewed mappings yet.</p>}
        {mayViewAmounts && <ReconciliationView client={client} source={s} />}
      </div>
      {change.dialog}
    </section>
  );
}

function DecisionForm({ code, first, destinations, onCancel, onSubmit }: {
  code: string; first: string; destinations: readonly Schemas["Destination"][]; onCancel: () => void;
  onSubmit: (d: { kind: "outlet" | "kitchen" | "project"; key: string; name: string; from: string }) => void;
}) {
  const [dest, setDest] = useState("");
  const [from, setFrom] = useState(first);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const heading = useOpenedHeading<HTMLHeadingElement>();
  const uid = useId().replace(/:/g, "");
  const fid = (k: string) => `${uid}-${k}`;
  const usable = destinations.filter((d) => d.status !== "inactive" && ["outlet", "kitchen", "project"].includes(d.kind));
  const d = usable.find((x) => `${x.kind}:${x.key}` === dest);
  const fresh: Record<string, string> = {};
  if (!d) fresh.dest = "Choose the destination.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) fresh.from = "Enter the first day it applies.";
  useRevalidation(attempt, problems, setProblems, fresh);
  return (
    <form className="dm-form" aria-labelledby={fid("title")} noValidate data-testid="decision-form" onSubmit={(e) => {
      e.preventDefault();
      const p = fresh;
      setProblems(p);
      setAttempt((n) => n + 1);
      if (!d || Object.keys(p).length) return;
      onSubmit({ kind: d.kind as "outlet" | "kitchen" | "project", key: d.key, name: d.name, from });
    }}>
      <h3 id={fid("title")} ref={heading} tabIndex={-1} className="dm-small dm-form-title" style={{ fontWeight: 700, margin: 0 }} data-testid="decision-form-title">Map {code}</h3>
      <ErrorSummary attempt={attempt} problems={(["dest", "from"] as const).filter((k) => problems[k]).map((k) => [fid(k), problems[k]!] as const)} />
      <div className="dm-form-grid">
        <Field label={`Destination for ${code}`} error={problems.dest} id={fid("dest")}>
          {(f) => (
            <select id={f.id} className="dm-select" value={dest} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setDest(e.target.value)} data-testid="decision-destination">
              <option value="">Choose…</option>
              {usable.map((d) => <option key={`${d.kind}:${d.key}`} value={`${d.kind}:${d.key}`}>{d.name} ({d.kind} {d.key})</option>)}
            </select>
          )}
        </Field>
        <Field label="Applies from" error={problems.from} id={fid("from")}>
          {(f) => <input id={f.id} type="date" className="dm-input" value={from} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setFrom(e.target.value)} />}
        </Field>
      </div>
      <div className="dm-setup-actions">
        <button type="submit" className="dm-btn" data-testid="decision-submit">Review mapping</button>
        <button type="button" className="dm-btn dm-btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function FileCheck({ client, sources, onConfirmed }: { client: StepProps["client"]; sources: readonly Source[]; onConfirmed: () => Promise<void> }) {
  const [source, setSource] = useState(sources[0]?.source ?? "");
  const [account, setAccount] = useState(sources[0]?.account ?? "");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<Filter>("all");
  const check = useAction<Preview>();
  const change = useConfirmedChange();
  const [preview, setPreview] = useState<Preview | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState(0);
  const uid = useId().replace(/:/g, "");
  const fid = (k: string) => `${uid}-${k}`;

  const rows = useMemo(() => (preview?.rows ?? []).filter((r) => filter === "all" || r.status === filter), [preview, filter]);
  const applicable = preview?.rows.filter((r) => r.apply).length ?? 0;

  const fresh: Record<string, string> = {};
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(source)) fresh.source = "Use the source's code, for example pos-synthetic.";
  if (!KEY.test(account)) fresh.account = "Use the account's code, for example main-till.";
  const fileProblem = mappingFileProblem(text);
  if (fileProblem) fresh.text = fileProblem;
  useRevalidation(attempt, problems, setProblems, fresh);

  const runCheck = async () => {
    const p = fresh;
    setProblems(p);
    setAttempt((n) => n + 1);
    if (Object.keys(p).length) return;
    const outcome = await check.run(() => settle(() => client.POST("/api/v1/setup/mappings/batches", { body: { source, account, csv: text }, signal: timeout() })));
    if (outcome.kind === "ok") { setPreview(outcome.data); setFilter("all"); change.clearSaved(); }
  };

  return (
    <section className="dm-card" aria-labelledby="file-check-heading" data-testid="file-check">
      <div className="dm-card-head"><h2 id="file-check-heading" className="dm-h2"><ListChecks className="inline size-4" aria-hidden="true" /> Check a mapping file</h2></div>
      <form className="dm-card-body dm-form" noValidate onSubmit={(e) => { e.preventDefault(); void runCheck(); }}>
        <p className="dm-xs dm-muted">
          A CSV with the columns source_code, destination_kind, destination_key, effective_from, effective_to, exclude_reason; up to {MAX_MAPPING_BYTES / 1024} KB and 200 rows.
          Checking it saves nothing. Cells are read as text, never as formulas.
        </p>
        <ErrorSummary attempt={attempt} problems={(["source", "account", "text"] as const).filter((k) => problems[k]).map((k) => [fid(k), problems[k]!] as const)} />
        <div className="dm-form-grid">
          <Field label="Source" error={problems.source} id={fid("source")}>
            {(f) => <input id={f.id} className="dm-input" value={source} list="mapping-sources" aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setSource(e.target.value.trim())} data-testid="file-source" />}
          </Field>
          <Field label="Account" error={problems.account} id={fid("account")}>
            {(f) => <input id={f.id} className="dm-input" value={account} aria-invalid={f.invalid} aria-describedby={f.describedBy} onChange={(e) => setAccount(e.target.value.trim())} data-testid="file-account" />}
          </Field>
        </div>
        <datalist id="mapping-sources">{sources.map((s) => <option key={`${s.source}:${s.account}`} value={s.source} />)}</datalist>
        <div className="dm-setup-actions">
          <input ref={fileInput} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="file-input"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              if (file.size > MAX_MAPPING_BYTES) { setProblems({ ...problems, text: "The file is larger than 32 KB." }); return; }
              setFileName(file.name);
              setText(await file.text());
            }} />
          <button type="button" className="dm-btn dm-btn-quiet" onClick={() => fileInput.current?.click()} data-testid="file-choose">
            <FileUp className="size-4" aria-hidden="true" /> Choose a CSV file
          </button>
          {fileName && <span className="dm-xs dm-muted">{fileName}</span>}
        </div>
        <Field label="Or paste the file" error={problems.text} id={fid("text")}>
          {(f) => <textarea id={f.id} className="dm-textarea" rows={5} spellCheck={false} value={text} aria-invalid={f.invalid} aria-describedby={f.describedBy}
            onChange={(e) => { setText(e.target.value); setFileName(null); }} data-testid="file-text" />}
        </Field>
        {check.result && check.result.kind !== "ok" && <Outcome result={check.result} onRetry={() => void check.retry()} retrying={check.busy} />}
        <div><button type="submit" className="dm-btn" disabled={check.busy} data-testid="file-check-submit">{check.busy ? "Checking…" : "Check file"}</button></div>
      </form>

      {preview && (
        <div className="dm-card-body flex flex-col gap-3" style={{ borderTop: "1px solid var(--dm-divider)" }} data-testid="file-preview">
          {change.saved && <Saved>{change.saved}</Saved>}
          <p className="dm-small" role="status">
            Checked {preview.rows.length} rows for {preview.source} · {preview.account}. Nothing has been saved.
            {" "}Reviewer: {preview.reviewer ?? "an administrator"}. This check can be confirmed until {when(preview.expires_at)}.
          </p>
          <div className="dm-filter-chips" role="group" aria-label="Show rows">
            {FILTERS.map((f) => (
              <button key={f} type="button" className="dm-filter-chip" aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`filter-${f}`}>
                {f === "all" ? `All ${preview.rows.length}` : `${ROW_STATUSES[f as RowStatus].word} ${preview.summary[f] ?? 0}`}
              </button>
            ))}
          </div>
          <div className="dm-table-wrap">
            <table className="dm-table" data-testid="preview-rows">
              <caption className="sr-only">Rows of the mapping file, filtered: {filter}</caption>
              <thead><tr><th scope="col" className="dm-num">Line</th><th scope="col">Code</th><th scope="col">Destination</th><th scope="col">Period</th><th scope="col">Status</th><th scope="col">Reason</th></tr></thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={6} className="dm-muted">No rows with this status.</td></tr>
                ) : rows.map((r) => (
                  <tr key={r.line} data-status={r.status}>
                    <td className="dm-num">{r.line}</td>
                    <td>{r.source_code ? <code>{CODE.test(r.source_code) ? r.source_code : r.source_code.slice(0, 64)}</code> : "—"}</td>
                    <td>{r.destination_name ?? (r.destination_key ? `${r.destination_kind ?? ""} ${r.destination_key}` : r.exclude_reason ? "Excluded" : "None")}</td>
                    <td className="dm-xs">{r.effective_from ?? "—"}{r.effective_to ? ` to ${r.effective_to}` : ""}</td>
                    <td><StateBadge tone={ROW_STATUSES[r.status].tone} word={ROW_STATUSES[r.status].word} /></td>
                    <td className="dm-xs">{ROW_REASONS[r.reason] ?? r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {applicable === 0 ? (
            <p className="dm-xs dm-muted" data-testid="nothing-to-apply">No row can be applied. Correct the file and check it again.</p>
          ) : (
            <div>
              <button type="button" className="dm-btn" data-testid="file-confirm" onClick={() => change.ask({
                title: `Apply ${applicable} ${applicable === 1 ? "row" : "rows"} to ${preview.source} · ${preview.account}`,
                lines: [
                  ["Source", `${preview.source} · ${preview.account}`],
                  ["Mapped", String(preview.rows.filter((r) => r.apply && r.status === "mapped").length)],
                  ["Excluded", String(preview.rows.filter((r) => r.apply && r.status === "excluded").length)],
                  ["Left for review", String(preview.rows.length - applicable)],
                ],
                reasons: REASONS.mapping,
                confirmLabel: "Apply mappings",
                send: (reason) => settle(() => client.POST("/api/v1/setup/mappings/batches/{batch_id}/confirm", {
                  params: { path: { batch_id: preview.batch_id } }, body: { digest: preview.digest, reason }, signal: timeout(),
                })),
                done: async () => { await onConfirmed(); },
                savedText: "Applied. Rows that weren't applied stay with the reviewer.",
              })}>Apply {applicable} {applicable === 1 ? "row" : "rows"}</button>
            </div>
          )}
        </div>
      )}
      {change.dialog}
    </section>
  );
}

function ReconciliationView({ client, source }: { client: StepProps["client"]; source: Source }) {
  const r = useResource(() => settle(() => client.GET("/api/v1/setup/mappings/reconciliation", {
    params: { query: { source: source.source, account: source.account } }, signal: timeout(),
  })), [client, source.source, source.account, source.revision]);
  if (!r.data && r.loading) return <p className="dm-xs dm-muted" role="status">Loading the reconciliation…</p>;
  if (r.problem) return <Outcome result={r.problem} onRetry={() => void r.reload()} retrying={r.loading} />;
  const data = r.data!;
  const coverage = { complete: ["good", "Complete coverage"], incomplete: ["warn", "Incomplete coverage"], no_records: ["quiet", "No records"] } as const;
  return (
    <div className="flex flex-col gap-2" data-testid="reconciliation">
      <div className="dm-setup-row">
        <h3 className="dm-small" style={{ fontWeight: 700, margin: 0 }}><Scale className="inline size-4" aria-hidden="true" /> Reconciliation (revision {data.revision})</h3>
        <StateBadge tone={coverage[data.coverage][0]} word={coverage[data.coverage][1]} testId="coverage" />
      </div>
      {data.lines.length > 0 && (
        <div className="dm-table-wrap">
          <table className="dm-table">
            <thead><tr><th scope="col">Currency</th><th scope="col" className="dm-num">Eligible</th><th scope="col" className="dm-num">Unmapped</th><th scope="col" className="dm-num">Excluded</th></tr></thead>
            <tbody>
              {data.lines.map((l) => (
                <tr key={l.currency}>
                  <td>{l.currency}</td>
                  <td className="dm-num" data-testid="eligible">{l.eligible} <span className="dm-xs dm-muted">({l.eligible_lines})</span></td>
                  <td className="dm-num">{l.unmapped} <span className="dm-xs dm-muted">({l.unmapped_lines})</span></td>
                  <td className="dm-num">{l.excluded} <span className="dm-xs dm-muted">({l.excluded_lines})</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="dm-xs dm-muted">{data.note}</p>
    </div>
  );
}
