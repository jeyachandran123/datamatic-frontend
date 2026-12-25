"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import type { AttentionItem, TodayResponse } from "@/lib/today/schemas";
import { formatTime, formatWeekdayDay, localDate } from "@/lib/today/format";
import { DEADLINE_STATUS } from "@/lib/today/wording";

function Deadline({ item, today }: { item: AttentionItem; today: TodayResponse }) {
  const d = item.deadline;
  const tz = today.scope.timezone;
  if (d.status === "unknown") {
    return <span className="dm-attn-line dm-deadline-unknown" data-testid="deadline">{DEADLINE_STATUS.unknown}</span>;
  }
  let when = "";
  let qualifier: string = DEADLINE_STATUS[d.status];
  if (d.due_at) {
    const sameDay = localDate(d.due_at, tz) === today.scope.business_date;
    when = sameDay ? formatTime(d.due_at, tz) : `${formatWeekdayDay(localDate(d.due_at, tz))}, ${formatTime(d.due_at, tz)}`;
    if (sameDay && d.status === "due") qualifier = "Due today";
  } else if (d.due_date) {
    when = formatWeekdayDay(d.due_date);
  }
  return (
    <span className="block" data-testid="deadline">
      <span className={`dm-attn-line dm-num ${d.status === "overdue" ? "dm-deadline-overdue" : ""}`} style={{ color: d.status === "overdue" ? undefined : "var(--dm-ink)" }}>
        {when}
      </span>
      <span className={`dm-attn-line ${d.status === "overdue" ? "dm-deadline-overdue" : ""}`}>{qualifier}</span>
    </span>
  );
}

export function AttentionSection({
  today, ownerFilter, onOwnerChange, onOpen,
}: {
  today: TodayResponse;
  ownerFilter: string | null;
  onOwnerChange: (owner: string | null) => void;
  onOpen: (subject: string) => void;
}) {
  const items = [...today.attention].sort((a, b) => a.rank - b.rank);
  const shown = ownerFilter ? items.filter((i) => i.owner.key === ownerFilter) : items;
  return (
    <section id="attention" tabIndex={-1} className="dm-section" aria-labelledby="attention-heading">
      <div className="dm-attn-head">
        <h2 id="attention-heading" className="dm-h2">
          Needs attention<span className="dm-count dm-num" aria-label={`${items.length} items`}>{items.length}</span>
        </h2>
        {items.length > 0 && (
          <span className="dm-filter">
            <label htmlFor="owner-filter" className="dm-muted">Owner</label>
            <span className="dm-select-wrap">
              <select
                id="owner-filter"
                className="dm-select"
                value={ownerFilter ?? ""}
                onChange={(e) => onOwnerChange(e.target.value || null)}
              >
                <option value="">All owners</option>
                {today.owners.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
              <ChevronDown className="dm-select-chevron size-4" aria-hidden="true" />
            </span>
          </span>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {ownerFilter ? `Showing ${shown.length} of ${items.length} items.` : ""}
      </p>
      {items.length === 0 ? (
        <div className="dm-card dm-state"><p className="dm-muted">Nothing needs attention for this trading day.</p></div>
      ) : (
        <div className="dm-card">
          {shown.length === 0 ? (
            <p className="dm-state dm-muted">Nothing for this owner. Choose All owners to see every item.</p>
          ) : (
            <ol className="dm-attn-list" data-testid="attention-list">
              {shown.map((item) => (
                <li key={item.item_id}>
                  <button
                    type="button"
                    className="dm-button-reset dm-attn-row"
                    data-evidence-trigger={item.subject}
                    data-testid={`attention-${item.item_id}`}
                    onClick={() => onOpen(item.subject)}
                  >
                    <span className="dm-attn-cells">
                      <span className="block min-w-0">
                        <span className="dm-attn-title">{item.title}</span>
                        <span className="dm-attn-line dm-num">{item.record.record_id} · {item.summary}</span>
                        <span className="dm-attn-line"><span className="dm-subtle">Next: </span>{item.next_step}</span>
                        <span className="dm-attn-line dm-xs dm-subtle">
                          Records: {item.supporting_records.map((r) => r.record_id).join(", ")}
                        </span>
                      </span>
                      <span className="block min-w-0">
                        <span className="dm-attn-label">Owner</span>
                        <span className="dm-attn-line" style={{ color: "var(--dm-ink)" }}>{item.owner.role}</span>
                        <span className="dm-attn-line">{item.owner.team}</span>
                      </span>
                      <span className="block min-w-0">
                        <span className="dm-attn-label">Deadline</span>
                        <Deadline item={item} today={today} />
                      </span>
                    </span>
                    <ChevronRight className="dm-attn-chevron size-5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
