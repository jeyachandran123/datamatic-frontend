"use client";

import { ChevronRight, ArrowRight } from "lucide-react";
import type { TodayResponse } from "@/lib/today/schemas";
import {
  countWord, formatAmount, formatCount, formatDate, formatDayMonth, formatMoney, formatSignedMoney, formatSignedPercent, formatTime,
} from "@/lib/today/format";
import { gapText, UNAVAILABLE } from "@/lib/today/wording";

type Performance = NonNullable<TodayResponse["performance"]>;
type OpenEvidence = (subject: string) => void;

/**
 * Bar geometry only. Converting decimal strings to numbers here decides how tall a bar is
 * drawn; every number a person reads is the API's own string, formatted, never this value.
 */
function geometry(chart: Performance["chart"], mean: Performance["comparison"]["mean"]) {
  const values = chart.flatMap((d) => (d.net_sales ? [Number(d.net_sales.amount)] : []));
  if (mean) values.push(Number(mean.amount));
  const top = Math.max(...values, 0) * 1.18 || 1;
  return { pct: (amount: string) => Math.max(0, (Number(amount) / top) * 100) };
}

export function SalesChart({ performance, timezone }: { performance: Performance; timezone: string }) {
  const { chart, comparison } = performance;
  const { pct } = geometry(chart, comparison.mean);
  const currency = chart.find((d) => d.net_sales)?.net_sales?.currency ?? "";
  const showMean = comparison.status === "available" && comparison.mean;
  return (
    <figure className="dm-chart" aria-labelledby="chart-title" data-testid="sales-chart">
      <div className="dm-chart-head">
        <span id="chart-title" className="font-semibold">Monday net sales</span>
        {showMean && comparison.mean ? (
          <span className="dm-legend-ref dm-num">
            <span className="dm-legend-swatch" aria-hidden="true" /> Prior average {formatMoney(comparison.mean, { dropZeroCents: true })}
          </span>
        ) : (
          <span className="dm-legend-ref">Prior average withheld</span>
        )}
      </div>
      <div className="dm-chart-frame" aria-hidden="true">
        <div className="dm-chart-axis"><span>{currency} 0</span></div>
        <div className="dm-plot" style={{ ["--dm-cols" as string]: chart.length }}>
          {showMean && comparison.mean && <div className="dm-ref-line" style={{ ["--dm-ref" as string]: `${pct(comparison.mean.amount)}%` }} />}
          {chart.map((day) => (
            <div className="dm-bar-col" key={day.trading_date}>
              {day.status === "available" && day.net_sales ? (
                <div className={`dm-bar${day.is_current ? " dm-bar-current" : ""}`} style={{ ["--dm-h" as string]: `${pct(day.net_sales.amount)}%` }}>
                  <span className="dm-bar-value dm-num">{formatAmount(day.net_sales.amount, { dropZeroCents: true })}</span>
                </div>
              ) : (
                <div className="dm-bar dm-bar-missing"><span className="dm-bar-value">No record</span></div>
              )}
            </div>
          ))}
        </div>
        <span />
        <div className="dm-chart-x" style={{ ["--dm-cols" as string]: chart.length }}>
          {chart.map((day) => (
            <span key={day.trading_date} className={day.is_current ? "dm-current" : undefined}>
              {formatDayMonth(day.trading_date)}
            </span>
          ))}
        </div>
      </div>
      {/* A table ignores the 1px width of .sr-only, so the wrapper is the hidden box. */}
      <div className="sr-only">
      <table>
        <caption>Net sales on the trading day and the four Mondays before it, oldest first. Bars start at zero.</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Net sales</th></tr></thead>
        <tbody>
          {chart.map((day) => (
            <tr key={day.trading_date}>
              <th scope="row">{formatDate(day.trading_date)}{day.is_current ? " (trading day)" : ""}</th>
              <td>{day.net_sales ? formatMoney(day.net_sales) : "No record"}</td>
            </tr>
          ))}
          {showMean && comparison.mean && (
            <tr><th scope="row">Prior four-Monday average</th><td>{formatMoney(comparison.mean)}</td></tr>
          )}
        </tbody>
      </table>
      </div>
      <figcaption className="sr-only">Times are {timezone}.</figcaption>
    </figure>
  );
}

function SubFigure({ label, subject, onOpen, children, testId }: { label: string; subject: string; onOpen: OpenEvidence; children: React.ReactNode; testId: string }) {
  return (
    <button type="button" className="dm-button-reset dm-figure-btn" data-evidence-trigger={subject} onClick={() => onOpen(subject)} data-testid={testId}>
      <span className="dm-figure-label">{label} <ChevronRight className="size-4" aria-hidden="true" /></span>
      {children}
      <span className="sr-only">Show how this is calculated</span>
    </button>
  );
}

export function PerformanceCard({ today, onOpen }: { today: TodayResponse; onOpen: OpenEvidence }) {
  const performance = today.performance;
  if (!performance) return null;
  const { net_sales: net, covers, average_check: avg, comparison } = performance;
  const missingDays = performance.chart.filter((d) => d.status === "missing").map((d) => d.trading_date);
  const positive = comparison.change_percent !== null && !comparison.change_percent.startsWith("-") && !/^0+(\.0+)?$/.test(comparison.change_percent);
  const negative = comparison.change_percent?.startsWith("-") ?? false;
  const sources = today.source_coverage;
  return (
    <div className="dm-card" data-testid="performance-card">
      <div className="dm-card-head">
        <span><span className="dm-subtle">Trading day </span><strong>{formatDate(today.scope.trading_date)}</strong></span>
        <span className="dm-coverage">
          <details className="dm-sources">
            <summary className={`dm-chip${sources.current < sources.expected ? " dm-chip-warning" : ""}`} data-testid="source-coverage">
              {sources.current} of {sources.expected} sources current
            </summary>
            <ul className="dm-sources-list">
              {sources.sources.map((s) => (
                <li key={s.source_id}>
                  {s.name}: {s.status === "current" ? "current" : s.status === "stale" ? "out of date" : "no data"}
                  {s.synced_at ? `, synced ${formatTime(s.synced_at, today.scope.timezone)}` : ""}
                </li>
              ))}
            </ul>
          </details>
          <span className="dm-chip" data-testid="outlet-coverage">
            {today.outlet_coverage.reporting} of {today.outlet_coverage.in_scope} {today.outlet_coverage.in_scope === 1 ? "outlet" : "outlets"} reporting
          </span>
        </span>
      </div>
      <div className="dm-card-body dm-perf">
        <div className="flex min-w-0 flex-col">
          {net.status === "available" && net.value ? (
            <button type="button" className="dm-button-reset dm-figure-btn" data-evidence-trigger={net.subject} onClick={() => onOpen(net.subject)} data-testid="net-sales">
              <span className="dm-figure-label">Net sales</span>
              <span className="dm-hero dm-num">
                <span className="dm-hero-ccy">{net.value.currency}</span>{" "}
                {formatAmount(net.value.amount, { dropZeroCents: true })}
              </span>
              <span className="sr-only">Show the source record</span>
            </button>
          ) : (
            <div className="dm-figure-btn">
              <span className="dm-figure-label">Net sales</span>
              <span className="dm-unavailable">Not available</span>
              {net.reason && <span className="dm-reason">{UNAVAILABLE[net.reason]}</span>}
            </div>
          )}
          <div className="dm-change" data-testid="comparison">
            {comparison.status === "available" && comparison.change_percent && comparison.difference ? (
              <>
                <span className={`dm-chip dm-num ${positive ? "dm-chip-positive" : negative ? "dm-chip-negative" : ""}`}>
                  {formatSignedPercent(comparison.change_percent)}
                </span>
                <span className="dm-num">{formatSignedMoney(comparison.difference)} vs prior four Mondays</span>
              </>
            ) : (
              <span className="dm-chip dm-chip-warning">
                Comparison withheld · {comparison.days_available} of {comparison.days_expected} days available
              </span>
            )}
          </div>
          <button type="button" className="dm-button-reset dm-link self-start" data-evidence-trigger={comparison.subject} onClick={() => onOpen(comparison.subject)} data-testid="view-calculation">
            View calculation <ArrowRight className="size-4" aria-hidden="true" />
          </button>
          {comparison.status !== "available" && comparison.reason && (
            <p className="dm-reason mt-1">
              {comparison.reason === "comparison_incomplete" && missingDays.length
                ? gapText({ code: "comparison_day_missing" }, missingDays)
                : UNAVAILABLE[comparison.reason]}
            </p>
          )}
          <div className="dm-subfigures">
            <SubFigure label="Covers" subject={covers.subject} onOpen={onOpen} testId="covers">
              {covers.status === "available" && covers.value !== null
                ? <span className="dm-subvalue dm-num">{formatCount(covers.value)}</span>
                : <><span className="dm-unavailable">Not available</span>{covers.reason && <span className="dm-reason">{UNAVAILABLE[covers.reason]}</span>}</>}
            </SubFigure>
            <SubFigure label="Average check" subject={avg.subject} onOpen={onOpen} testId="average-check">
              {avg.status === "available" && avg.value
                ? <span className="dm-subvalue dm-num">{formatMoney(avg.value).replace(" ", "\u00a0")}</span>
                : <><span className="dm-unavailable">Not available</span>{avg.reason && <span className="dm-reason">{UNAVAILABLE[avg.reason]}</span>}</>}
            </SubFigure>
          </div>
        </div>
        <SalesChart performance={performance} timezone={today.scope.timezone} />
      </div>
      {comparison.days_available < comparison.days_expected && (
        <p className="sr-only">{countWord(comparison.days_available)} of {countWord(comparison.days_expected)} comparison days are available.</p>
      )}
    </div>
  );
}
