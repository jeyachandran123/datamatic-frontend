/**
 * Runtime checks for the Today responses (DM-03). The types come from the pinned
 * contract (lib/api/generated/datamatic-preview-api.ts); these schemas make sure a reply
 * really has that shape before anything is shown. A reply that fails is "malformed":
 * nothing from it is displayed, and no field is guessed.
 *
 * The `Checked*` aliases below fail to compile if a schema accepts something the
 * contract's type does not, so the two cannot drift apart silently.
 */

import { z } from "zod";
import type { components } from "@/lib/api/generated/datamatic-preview-api";

type Schemas = components["schemas"];

const decimal = z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().datetime({ offset: true });
const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const subject = z.string().regex(/^(metric|exception):[a-z0-9_-]{1,64}$/);
const label = z.string().min(1).max(200);
const reason = z.enum(["zero_covers", "zero_base", "comparison_incomplete", "currency_mismatch", "missing_input", "stale"]);
const figureStatus = z.enum(["available", "unavailable"]);
const dataLabel = z.enum(["sample", "live"]);

export const moneySchema = z.object({ amount: decimal, currency });

export const recordRefSchema = z.object({
  record_type: z.enum(["pos_daily_close", "purchase_order", "goods_receipt", "supplier_message", "opening_checklist", "stock_count"]),
  record_id: z.string().regex(/^[A-Z]{2,4}-[0-9]{3,6}$/),
  revision: z.number().int().min(1),
  line: z.number().int().min(1).nullable().optional(),
});

export const scopeSchema = z.object({
  outlet_id: identifier,
  outlet_name: label,
  market: label,
  timezone: label,
  business_date: isoDate,
  trading_date: isoDate,
  currency,
});

export const snapshotSchema = z.object({
  snapshot_id: z.string().regex(/^snap-[a-z0-9-]{1,80}$/),
  revision: z.number().int().min(1),
  published_at: instant,
});

const gapSchema = z.object({
  code: z.enum(["comparison_day_missing", "source_not_current", "promise_date_unsupported", "figures_stale", "no_trading_recorded"]),
  subject: subject.nullable().optional(),
});

const moneyFigure = z.object({ subject, status: figureStatus, value: moneySchema.nullable(), reason: reason.nullable() });
const countFigure = z.object({ subject, status: figureStatus, value: z.number().int().nullable(), reason: reason.nullable() });

const performanceSchema = z.object({
  net_sales: moneyFigure,
  covers: countFigure,
  average_check: moneyFigure,
  comparison: z.object({
    subject,
    status: figureStatus,
    change_percent: decimal.nullable(),
    difference: moneySchema.nullable(),
    mean: moneySchema.nullable(),
    days_expected: z.number().int().min(1),
    days_available: z.number().int().min(0),
    reason: reason.nullable(),
  }),
  chart: z.array(z.object({
    trading_date: isoDate,
    status: z.enum(["available", "missing"]),
    net_sales: moneySchema.nullable(),
    is_current: z.boolean(),
  })),
});

const attentionSchema = z.object({
  item_id: identifier,
  subject,
  rank: z.number().int().min(1),
  kind: z.enum(["purchase_order", "checklist", "stock_count"]),
  title: label,
  record: recordRefSchema,
  summary: label,
  owner: z.object({ key: identifier, role: label, team: label }),
  next_step: label,
  deadline: z.object({
    status: z.enum(["promised", "due", "overdue", "unknown"]),
    due_at: instant.nullable(),
    due_date: isoDate.nullable(),
    basis: recordRefSchema.nullable(),
  }),
  facts: z.array(z.object({ key: z.enum(["ordered", "accepted", "outstanding", "expected", "counted", "variance"]), value: z.number().int() })),
  supporting_records: z.array(recordRefSchema),
});

export const todaySchema = z.object({
  data_label: dataLabel,
  sample_set: label.nullable(),
  status: z.enum(["ready", "partial", "stale", "empty"]),
  scope: scopeSchema,
  snapshot: snapshotSchema.nullable(),
  freshness: z.object({
    status: z.enum(["fresh", "stale"]),
    as_of: instant,
    last_synced_at: instant.nullable(),
    stale_after_hours: z.number().int().min(1),
  }),
  source_coverage: z.object({
    current: z.number().int().min(0),
    expected: z.number().int().min(0),
    sources: z.array(z.object({
      source_id: identifier,
      name: label,
      status: z.enum(["current", "stale", "missing"]),
      synced_at: instant.nullable(),
    })),
  }),
  outlet_coverage: z.object({ reporting: z.number().int().min(0), in_scope: z.number().int().min(0) }),
  performance: performanceSchema.nullable(),
  attention: z.array(attentionSchema),
  owners: z.array(z.object({ key: identifier, label })),
  gaps: z.array(gapSchema),
});

const lineSchema = z.object({
  line: z.number().int().min(1),
  label,
  money: moneySchema.nullable(),
  count: z.number().int().nullable(),
  text: z.string().max(500).nullable(),
  highlighted: z.boolean(),
});

export const evidenceSchema = z.object({
  data_label: dataLabel,
  sample_set: label.nullable(),
  scope: scopeSchema,
  snapshot: snapshotSchema,
  subject,
  subject_label: label,
  calculation: z.object({
    subject,
    kind: z.enum(["definition", "formula"]),
    definition: label,
    formula: label.nullable(),
    inputs: z.array(z.object({
      key: identifier,
      label,
      trading_date: isoDate.nullable(),
      money: moneySchema.nullable(),
      count: z.number().int().nullable(),
      source: recordRefSchema,
    })),
    steps: z.array(z.object({
      key: z.enum(["mean", "difference", "result"]),
      label,
      money: moneySchema.nullable(),
      count: z.number().int().nullable(),
      percent: decimal.nullable(),
    })),
    status: figureStatus,
    reason: reason.nullable(),
  }),
  records: z.array(z.object({
    ref: recordRefSchema,
    title: label,
    outlet_id: identifier,
    business_date: isoDate,
    synced_at: instant,
    lines: z.array(lineSchema),
  })),
  gaps: z.array(gapSchema),
});

export const outletsSchema = z.object({
  data_label: dataLabel,
  sample_set: label.nullable(),
  viewer: z.object({ display_name: label, role: label }),
  outlets: z.array(z.object({ outlet_id: identifier, name: label, market: label, timezone: label, currency })),
  default_outlet_id: identifier,
});

export type TodayResponse = Schemas["TodayResponse"];
export type EvidenceResponse = Schemas["EvidenceResponse"];
export type OutletsResponse = Schemas["OutletsResponse"];
export type AttentionItem = Schemas["AttentionItem"];
export type RecordRef = Schemas["RecordRef"];
export type Gap = Schemas["Gap"];
export type UnavailableReason = NonNullable<Schemas["MoneyFigure"]["reason"]>;

/** Compiles only when everything the schema accepts is a valid value of the contract type. */
type Assignable<Accepted extends Contract, Contract> = [Accepted, Contract];
export type CheckedToday = Assignable<z.infer<typeof todaySchema>, TodayResponse>;
export type CheckedEvidence = Assignable<z.infer<typeof evidenceSchema>, EvidenceResponse>;
export type CheckedOutlets = Assignable<z.infer<typeof outletsSchema>, OutletsResponse>;
