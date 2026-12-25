// Synthetic Today replies for frontend unit tests only (DM-03). They mirror the shape of
// the backend preview harness's sample; the authoritative figures live in the backend
// fixtures and are asserted there. Nothing here is real business data.
import type { EvidenceResponse, OutletsResponse, TodayResponse } from "@/lib/today/schemas";

const SGD = (amount: string) => ({ amount, currency: "SGD" });

export function outletsReply(): OutletsResponse {
  return {
    data_label: "sample",
    sample_set: "unit-test",
    viewer: { display_name: "Sample manager", role: "Outlet manager" },
    outlets: [
      { outlet_id: "outlet-a", name: "Outlet A", market: "Singapore", timezone: "Asia/Singapore", currency: "SGD" },
      { outlet_id: "outlet-b", name: "Outlet B", market: "Singapore", timezone: "Asia/Singapore", currency: "SGD" },
      { outlet_id: "outlet-c", name: "Outlet C", market: "Singapore", timezone: "Asia/Singapore", currency: "SGD" },
    ],
    default_outlet_id: "outlet-a",
  };
}

export function todayReply(outletId = "outlet-a", overrides: Partial<TodayResponse> = {}): TodayResponse {
  const name = outletId === "outlet-b" ? "Outlet B" : "Outlet A";
  return {
    data_label: "sample",
    sample_set: "unit-test",
    status: "ready",
    scope: { outlet_id: outletId, outlet_name: name, market: "Singapore", timezone: "Asia/Singapore", business_date: "2027-01-19", trading_date: "2027-01-18", currency: "SGD" },
    snapshot: { snapshot_id: `snap-${outletId}-20270118-r1`, revision: 1, published_at: "2027-01-18T23:54:00Z" },
    freshness: { status: "fresh", as_of: "2027-01-19T00:00:00Z", last_synced_at: "2027-01-18T23:54:00Z", stale_after_hours: 24 },
    source_coverage: {
      current: 3, expected: 3,
      sources: [
        { source_id: "pos", name: "POS", status: "current", synced_at: "2027-01-18T23:54:00Z" },
        { source_id: "purchasing", name: "Purchasing", status: "current", synced_at: "2027-01-18T23:50:00Z" },
        { source_id: "operations", name: "Operations", status: "current", synced_at: "2027-01-18T23:45:00Z" },
      ],
    },
    outlet_coverage: { reporting: 1, in_scope: 1 },
    performance: {
      net_sales: { subject: "metric:net_sales", status: "available", value: SGD("12480.00"), reason: null },
      covers: { subject: "metric:covers", status: "available", value: 312, reason: null },
      average_check: { subject: "metric:average_check", status: "available", value: SGD("40.00"), reason: null },
      comparison: {
        subject: "metric:change_vs_prior_mondays", status: "available", change_percent: "4.0",
        difference: SGD("480.00"), mean: SGD("12000.00"), days_expected: 4, days_available: 4, reason: null,
      },
      chart: [
        { trading_date: "2026-12-21", status: "available", net_sales: SGD("11400.00"), is_current: false },
        { trading_date: "2026-12-28", status: "available", net_sales: SGD("12300.00"), is_current: false },
        { trading_date: "2027-01-04", status: "available", net_sales: SGD("11700.00"), is_current: false },
        { trading_date: "2027-01-11", status: "available", net_sales: SGD("12600.00"), is_current: false },
        { trading_date: "2027-01-18", status: "available", net_sales: SGD("12480.00"), is_current: true },
      ],
    },
    attention: [
      {
        item_id: "po-1", subject: "exception:po-1", rank: 1, kind: "purchase_order", title: "Two units still due",
        record: { record_type: "purchase_order", record_id: "PO-0001", revision: 1, line: null },
        summary: "8 of 10 accepted", owner: { key: "buyer", role: "Buyer", team: "Procurement" },
        next_step: "Confirm the delivery with the supplier",
        deadline: { status: "promised", due_at: null, due_date: "2027-01-21", basis: { record_type: "supplier_message", record_id: "MSG-0001", revision: 1, line: 1 } },
        facts: [{ key: "ordered", value: 10 }, { key: "accepted", value: 8 }, { key: "outstanding", value: 2 }],
        supporting_records: [
          { record_type: "purchase_order", record_id: "PO-0001", revision: 1, line: 1 },
          { record_type: "goods_receipt", record_id: "GR-0001", revision: 1, line: 1 },
          { record_type: "supplier_message", record_id: "MSG-0001", revision: 1, line: 1 },
        ],
      },
      {
        item_id: "chk-1", subject: "exception:chk-1", rank: 2, kind: "checklist", title: "Opening checklist overdue",
        record: { record_type: "opening_checklist", record_id: "CHK-0001", revision: 1, line: null },
        summary: "One item incomplete", owner: { key: "shift-lead", role: "Shift lead", team: "Operations" },
        next_step: "Finish the remaining item",
        deadline: { status: "overdue", due_at: "2027-01-18T23:30:00Z", due_date: null, basis: { record_type: "opening_checklist", record_id: "CHK-0001", revision: 1, line: null } },
        facts: [], supporting_records: [{ record_type: "opening_checklist", record_id: "CHK-0001", revision: 1, line: 3 }],
      },
    ],
    owners: [{ key: "buyer", label: "Buyer" }, { key: "shift-lead", label: "Shift lead" }],
    gaps: [],
    ...overrides,
  };
}

export function evidenceReply(today: TodayResponse, subject: string, overrides: Partial<EvidenceResponse> = {}): EvidenceResponse {
  if (!today.snapshot) throw new Error("no snapshot");
  return {
    data_label: "sample",
    sample_set: "unit-test",
    scope: today.scope,
    snapshot: today.snapshot,
    subject,
    subject_label: "Net sales",
    calculation: {
      subject, kind: "definition", definition: "Net sales for the trading day.", formula: null,
      inputs: [{ key: "net-sales", label: "Net sales", trading_date: today.scope.trading_date, money: SGD("12480.00"), count: null, source: { record_type: "pos_daily_close", record_id: "TP-0001", revision: 1, line: 7 } }],
      steps: [], status: "available", reason: null,
    },
    records: [{
      ref: { record_type: "pos_daily_close", record_id: "TP-0001", revision: 1, line: null }, title: "Synthetic POS close",
      outlet_id: today.scope.outlet_id, business_date: today.scope.trading_date, synced_at: "2027-01-18T23:54:00Z",
      lines: [{ line: 7, label: "Net sales", money: SGD("12480.00"), count: null, text: null, highlighted: true }],
    }],
    gaps: [],
    ...overrides,
  };
}
