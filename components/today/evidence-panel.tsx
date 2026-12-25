"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, RefreshCw, X } from "lucide-react";
import { pageMasked } from "@/lib/auth/privacy-mask";
import type { EvidenceResponse } from "@/lib/today/schemas";
import type { TodayState } from "@/lib/today/controller";
import {
  formatCount, formatDate, formatDateTime, formatLine, formatMoney, formatSignedMoney, formatSignedPercent, formatUtc,
} from "@/lib/today/format";
import { EVIDENCE_FAILURES, gapText, RECORD_TYPES, recordRefText, UNAVAILABLE } from "@/lib/today/wording";

type Money = { amount: string; currency: string };

function valueText(v: { money: Money | null; count: number | null; percent?: string | null }, signed = false): string {
  if (v.percent != null) return formatSignedPercent(v.percent);
  if (v.money) return signed ? formatSignedMoney(v.money) : formatMoney(v.money);
  if (v.count != null) return formatCount(v.count);
  return "Not available";
}

/** The headline of the panel: the calculation's result, or the single input a definition rests on. */
function headline(ev: EvidenceResponse): string | null {
  const c = ev.calculation;
  if (c.status !== "available") return null;
  const result = c.steps.find((s) => s.key === "result");
  if (result) return valueText(result);
  const only = c.inputs[0];
  return only && c.inputs.length === 1 ? valueText(only) : null;
}

export function EvidenceDetails({ ev }: { ev: EvidenceResponse }) {
  const tz = ev.scope.timezone;
  const c = ev.calculation;
  const top = headline(ev);
  const synced = ev.records.map((r) => r.synced_at).sort().at(-1);
  return (
    <>
      <div>
        <p className="dm-small dm-muted" data-testid="evidence-scope">
          {ev.scope.outlet_name} · {formatDate(ev.scope.trading_date)} · {tz}
        </p>
        <p className="dm-figure-label mt-3">{ev.subject_label}</p>
        {top ? <p className="dm-ev-value dm-num" data-testid="evidence-value">{top}</p> : (
          <p className="dm-unavailable mt-1" data-testid="evidence-value">Not available</p>
        )}
        {c.status !== "available" && c.reason && <p className="dm-reason mt-1">{UNAVAILABLE[c.reason]}</p>}
      </div>

      <section className="dm-ev-block" aria-labelledby="ev-calc">
        <h3 id="ev-calc" className="dm-ev-heading">{c.kind === "formula" ? "How it's calculated" : "What this is"}</h3>
        {c.formula && <p className="dm-formula" data-testid="evidence-formula">{c.formula}</p>}
        <p className="dm-small dm-muted">{c.definition}</p>
        {c.steps.length > 0 && (
          <ul className="dm-rows dm-num" data-testid="evidence-steps">
            {c.steps.map((s) => (
              <li key={s.key} className={s.key === "result" ? "dm-row-total" : undefined}>
                <span className="dm-row-label">{s.label}</span>
                <span className="dm-row-value">{valueText(s, s.key === "difference")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {c.inputs.length > 0 && (
        <section className="dm-ev-block" aria-labelledby="ev-inputs">
          <h3 id="ev-inputs" className="dm-ev-heading">Inputs</h3>
          <ul className="dm-rows dm-num" data-testid="evidence-inputs">
            {c.inputs.map((i) => (
              <li key={i.key}>
                <span className="dm-row-label">
                  {i.trading_date ? formatDate(i.trading_date) : i.label}
                  <span className="block dm-xs dm-subtle">{i.trading_date ? `${i.label} · ` : ""}{recordRefText(i.source)}</span>
                </span>
                <span className="dm-row-value">{valueText(i)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {ev.records.map((r) => (
        <section key={`${r.ref.record_id}-${r.ref.revision}`} className="dm-ev-block" aria-label={`Source record ${r.ref.record_id}`} data-testid={`record-${r.ref.record_id}`}>
          <h3 className="dm-ev-heading">Source record</h3>
          <p className="dm-small">
            <strong>{RECORD_TYPES[r.ref.record_type]} {r.ref.record_id}</strong> · Revision {r.ref.revision}
          </p>
          <p className="dm-xs dm-subtle">{r.title}</p>
          <div role="list" aria-label={`Lines of ${r.ref.record_id}`}>
            {r.lines.map((l) => (
              <div role="listitem" key={l.line} className="dm-source-line dm-num" data-highlighted={l.highlighted ? "true" : "false"} data-line={formatLine(l.line)}>
                <span className="dm-line-no">{formatLine(l.line)}</span>
                <span className="min-w-0" style={{ overflowWrap: "anywhere" }}>
                  {l.label}{l.text ? `: ${l.text}` : ""}
                  {l.highlighted && <span className="sr-only"> (used in this figure)</span>}
                </span>
                <span className="text-right">{l.money ? formatMoney(l.money) : l.count != null ? formatCount(l.count) : ""}</span>
              </div>
            ))}
          </div>
          <dl className="dm-meta">
            <dt>Business date</dt><dd>{formatDate(r.business_date)}</dd>
            <dt>Synced</dt><dd>{formatDateTime(r.synced_at, tz)} <span className="dm-subtle">({formatUtc(r.synced_at)})</span></dd>
          </dl>
        </section>
      ))}

      {ev.gaps.length > 0 && (
        <section className="dm-ev-block" aria-labelledby="ev-gaps">
          <h3 id="ev-gaps" className="dm-ev-heading">Known gaps</h3>
          <ul className="dm-gaps dm-small">{ev.gaps.map((g, i) => <li key={`${g.code}-${i}`}>{gapText(g)}</li>)}</ul>
        </section>
      )}

      <section className="dm-ev-block" aria-labelledby="ev-version">
        <h3 id="ev-version" className="dm-ev-heading">Version</h3>
        <dl className="dm-meta">
          <dt>Snapshot</dt><dd className="dm-num" data-testid="evidence-snapshot">{ev.snapshot.snapshot_id}</dd>
          <dt>Revision</dt><dd>{ev.snapshot.revision}</dd>
          <dt>Published</dt><dd>{formatDateTime(ev.snapshot.published_at, tz)} <span className="dm-subtle">({formatUtc(ev.snapshot.published_at)})</span></dd>
          {ev.data_label === "sample" && <><dt>Data</dt><dd>Sample data ({ev.sample_set})</dd></>}
        </dl>
        {synced && <p className="dm-xs dm-subtle">Synced {formatDateTime(synced, tz)}</p>}
      </section>
    </>
  );
}

export function EvidencePanel({
  open, state, onClose, onRetry, onCloseAutoFocus,
}: {
  open: boolean;
  state: TodayState["evidence"];
  onClose: () => void;
  onRetry: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const title = state.data?.subject_label ?? "Evidence";
  const failure = state.phase !== "idle" && state.phase !== "loading" && state.phase !== "ready" ? state.phase : null;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dm-overlay" />
        <Dialog.Content
          className="dm-panel dm-root" onCloseAutoFocus={onCloseAutoFocus} data-testid="evidence-panel" aria-describedby="evidence-description"
          // DM-04A: while the privacy mask is up, using it (Check again) must not close the evidence.
          onInteractOutside={(event) => { if (pageMasked()) event.preventDefault(); }}
          onEscapeKeyDown={(event) => { if (pageMasked()) event.preventDefault(); }}
        >
          <div className="dm-panel-head">
            <button type="button" className="dm-button-reset dm-panel-back" onClick={onClose} data-testid="evidence-back">
              <ChevronLeft className="size-4" aria-hidden="true" /> Today
            </button>
            <Dialog.Title className="dm-panel-title">{state.phase === "ready" ? "Evidence" : title}</Dialog.Title>
            {state.data?.data_label === "sample" && <span className="dm-pill dm-pill-sample">Sample</span>}
            <Dialog.Close asChild>
              <button type="button" className="dm-icon-btn" aria-label="Close evidence" data-testid="evidence-close"><X className="size-5" aria-hidden="true" /></button>
            </Dialog.Close>
          </div>
          <div className="dm-panel-body" aria-busy={state.phase === "loading"}>
            <p id="evidence-description" className="sr-only">
              The calculation, inputs and source records behind one figure on Today. Press Escape or use Back to return.
            </p>
            {state.phase === "loading" && (
              <div role="status" aria-label="Loading evidence" className="flex flex-col gap-3">
                <div className="dm-skeleton h-4 w-40" /><div className="dm-skeleton h-10 w-56" /><div className="dm-skeleton h-40 w-full" />
              </div>
            )}
            {state.phase === "ready" && state.data && <EvidenceDetails ev={state.data} />}
            {failure && (
              <div className="dm-ev-block" role="alert" data-testid="evidence-failure">
                <p className="dm-small">{EVIDENCE_FAILURES[failure]}</p>
                {failure !== "not_found" && failure !== "denied" && (
                  <button type="button" className="dm-btn dm-btn-quiet self-start" onClick={onRetry}>
                    <RefreshCw className="size-4" aria-hidden="true" /> Try again
                  </button>
                )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
