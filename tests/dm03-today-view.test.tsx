// DM-03: what Today renders from a reply, by server rendering. Figures are the API's own,
// formatted; unavailable stays unavailable with its reason; the chart has a text equivalent;
// every figure and row is inspectable; nothing is fabricated for a missing value.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttentionSection } from "@/components/today/attention";
import { EvidenceDetails } from "@/components/today/evidence-panel";
import { PerformanceCard } from "@/components/today/performance";
import { evidenceReply, todayReply } from "./support/today-sample";

const noop = () => {};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("performance", () => {
  it("shows net sales, the change, covers and average check, each inspectable", () => {
    const html = renderToStaticMarkup(<PerformanceCard today={todayReply()} onOpen={noop} />);
    const t = text(html);
    expect(t).toContain("Trading day Mon, 18 Jan 2027");
    expect(t).toContain("3 of 3 sources current");
    expect(t).toContain("1 of 1 outlet reporting");
    expect(t).toContain("SGD 12,480");
    expect(t).toContain("+4.0%");
    expect(t).toContain("SGD +480.00 vs prior four Mondays");
    expect(t).toContain("312");
    expect(t).toContain("SGD 40.00");
    for (const s of ["metric:net_sales", "metric:covers", "metric:average_check", "metric:change_vs_prior_mondays"]) {
      expect(html).toContain(`data-evidence-trigger="${s}"`);
    }
  });

  it("gives the five-Monday chart exact labels, a zero baseline and a text table", () => {
    const t = text(renderToStaticMarkup(<PerformanceCard today={todayReply()} onOpen={noop} />));
    for (const label of ["11,400", "12,300", "11,700", "12,600", "12,480", "21 Dec", "28 Dec", "4 Jan", "11 Jan", "18 Jan", "SGD 0"]) expect(t).toContain(label);
    expect(t).toContain("Prior average SGD 12,000");
    expect(t).toContain("Bars start at zero");
    expect(t).toContain("Mon, 18 Jan 2027 (trading day) SGD 12,480.00");
    expect(t).toContain("Prior four-Monday average SGD 12,000.00");
  });

  it("withholds the comparison when a day is missing and shows coverage instead", () => {
    const base = todayReply();
    const p = base.performance!;
    const today = todayReply("outlet-a", {
      status: "partial",
      performance: {
        ...p,
        comparison: { ...p.comparison, status: "unavailable", change_percent: null, difference: null, mean: null, days_available: 3, reason: "comparison_incomplete" },
        chart: p.chart.map((d) => (d.trading_date === "2027-01-04" ? { ...d, status: "missing" as const, net_sales: null } : d)),
      },
    });
    const t = text(renderToStaticMarkup(<PerformanceCard today={today} onOpen={noop} />));
    expect(t).toContain("Comparison withheld · 3 of 4 days available");
    expect(t).toContain("(4 Jan)");
    expect(t).toContain("No record");
    expect(t).toContain("Prior average withheld");
    expect(t).not.toContain("%");
  });

  it("shows an unavailable average check as unavailable, never as zero", () => {
    const p = todayReply().performance!;
    const today = todayReply("outlet-a", {
      performance: { ...p, covers: { ...p.covers, value: 0 }, average_check: { ...p.average_check, status: "unavailable", value: null, reason: "zero_covers" } },
    });
    const t = text(renderToStaticMarkup(<PerformanceCard today={today} onOpen={noop} />));
    expect(t).toContain("Not available");
    expect(t).toContain("No covers were recorded, so an average check can't be calculated.");
    expect(t).not.toContain("SGD 0.00");
  });
});

describe("needs attention", () => {
  it("shows owner, next step, deadline and supporting records for each ranked row", () => {
    const html = renderToStaticMarkup(<AttentionSection today={todayReply()} ownerFilter={null} onOwnerChange={noop} onOpen={noop} />);
    const t = text(html);
    expect(t).toContain("Needs attention 2");
    expect(t).toContain("Two units still due PO-0001 · 8 of 10 accepted");
    expect(t).toContain("Buyer Procurement");
    expect(t).toContain("Thu, 21 Jan Promised");
    expect(t).toContain("Records: PO-0001, GR-0001, MSG-0001");
    expect(t).toContain("07:30 SGT Overdue");
    expect(html.indexOf("Two units still due")).toBeLessThan(html.indexOf("Opening checklist overdue"));
    expect(html).toContain('data-evidence-trigger="exception:po-1"');
  });

  it("filters by owner and says how many are shown", () => {
    const t = text(renderToStaticMarkup(<AttentionSection today={todayReply()} ownerFilter="buyer" onOwnerChange={noop} onOpen={noop} />));
    expect(t).toContain("Two units still due");
    expect(t).not.toContain("Opening checklist overdue");
    expect(t).toContain("Showing 1 of 2 items.");
  });

  it("an unsupported date shows as unknown, never guessed", () => {
    const today = todayReply();
    const first = today.attention[0]!;
    const t = text(renderToStaticMarkup(
      <AttentionSection
        today={{ ...today, attention: [{ ...first, deadline: { status: "unknown", due_at: null, due_date: null, basis: null } }] }}
        ownerFilter={null} onOwnerChange={noop} onOpen={noop}
      />,
    ));
    expect(t).toContain("No date known");
    expect(t).not.toContain("21 Jan");
  });
});

describe("evidence", () => {
  it("shows scope, definition, inputs, the highlighted source line and the version", () => {
    const today = todayReply();
    const html = renderToStaticMarkup(<EvidenceDetails ev={evidenceReply(today, "metric:net_sales")} />);
    const t = text(html);
    expect(t).toContain("Outlet A · Mon, 18 Jan 2027 · Asia/Singapore");
    expect(t).toContain("SGD 12,480.00");
    expect(t).toContain("POS daily close TP-0001 · Revision 1");
    expect(t).toMatch(/07 Net sales \(used in this figure\) SGD 12,480\.00/);
    expect(html).toContain('data-highlighted="true" data-line="07"');
    expect(t).toContain("Synced 19 Jan 2027 at 07:54 SGT (2027-01-18 23:54 UTC)");
    expect(t).toContain("snap-outlet-a-20270118-r1");
  });
});
