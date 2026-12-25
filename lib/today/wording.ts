/**
 * Fixed wording for Today (DM-03). Every reason, gap and failure has one sentence here, so
 * the screen never shows server text and never guesses at a cause.
 */

import type { Gap, RecordRef, UnavailableReason } from "@/lib/today/schemas";
import { formatDate, formatDayMonth, formatLine } from "@/lib/today/format";

export const UNAVAILABLE: Record<UnavailableReason, string> = {
  zero_covers: "No covers were recorded, so an average check can't be calculated.",
  zero_base: "The comparison average is zero, so a percentage change can't be calculated.",
  comparison_incomplete: "Not every comparison day is available, so the four-week comparison is withheld.",
  currency_mismatch: "The figures are in different currencies, so they aren't combined.",
  missing_input: "An input this figure needs is missing.",
  stale: "The figures are out of date, so they aren't shown.",
};

export function gapText(gap: Gap, chartDates: string[] = []): string {
  switch (gap.code) {
    case "comparison_day_missing": {
      const missing = chartDates.length ? ` (${chartDates.map(formatDayMonth).join(", ")})` : "";
      return `A comparison day has no record${missing}, so the four-week comparison is withheld.`;
    }
    case "source_not_current":
      return "At least one source isn't current. Open the sources list to see which.";
    case "promise_date_unsupported":
      return "No supplier message supports a delivery date, so none is shown.";
    case "figures_stale":
      return "The latest figures are out of date, so they're hidden until a current sync arrives.";
    case "no_trading_recorded":
      return "No trading was recorded for this day.";
  }
}

export const RECORD_TYPES: Record<RecordRef["record_type"], string> = {
  pos_daily_close: "POS daily close",
  purchase_order: "Purchase order",
  goods_receipt: "Goods receipt",
  supplier_message: "Supplier message",
  opening_checklist: "Opening checklist",
  stock_count: "Stock count",
};

/** "AB-0001 · line 03 · revision 1" */
export function recordRefText(ref: RecordRef): string {
  return [ref.record_id, ref.line ? `line ${formatLine(ref.line)}` : null, `revision ${ref.revision}`].filter(Boolean).join(" · ");
}

export const DEADLINE_STATUS = {
  promised: "Promised",
  due: "Due",
  overdue: "Overdue",
  unknown: "No date known",
} as const;

export const TODAY_FAILURES = {
  denied: { title: "This outlet isn't available to you.", body: "Nothing from it is shown. Choose another outlet to continue." },
  malformed: { title: "Today couldn't be read.", body: "The reply wasn't in the expected format, so nothing from it is shown." },
  unavailable: { title: "Today is temporarily unavailable.", body: "Datamatic couldn't get today's figures. Your filters are kept." },
  offline: { title: "You're offline.", body: "Reconnect, then try again. Your filters are kept." },
  // DM-04: signed-in states.
  expired: { title: "Your session has ended.", body: "Nothing more is shown. Sign in again to continue." },
  no_outlets: { title: "No outlets are available to you.", body: "Your access doesn't include any outlet yet. Ask your administrator if you need one." },
} as const;

export const EVIDENCE_FAILURES = {
  mismatch: "This figure belongs to a different version of Today. Refresh Today and try again.",
  not_found: "There's no record behind this item in the current version of Today.",
  denied: "This outlet isn't available to you.",
  malformed: "The evidence couldn't be read, so nothing from it is shown.",
  unavailable: "The evidence is temporarily unavailable.",
  offline: "You're offline. Reconnect, then try again.",
  expired: "Your session has ended. Sign in again to see evidence.",
  empty: "There's no published briefing for this day yet.",
} as const;

export function tradingDayText(iso: string): string {
  return `Trading day ${formatDate(iso)}`;
}
