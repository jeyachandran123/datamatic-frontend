// Types for results.mjs (DM-05): the journey runners' shared tally.

export type CheckStatus = "PASS" | "FAIL" | "BLOCKED" | "SKIPPED" | "N/A" | "NOT RUN";
export type CheckLabel = "REAL" | "NEW" | "SYNTHETIC" | "N/A";

export interface Check {
  status: CheckStatus | string;
  label?: CheckLabel | string;
}

export interface Tally {
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  not_applicable: number;
  listed: number;
  by_label: Record<string, number>;
  result: "PASS" | "FAIL" | "BLOCKED";
}

export function effectiveStatus(check: Check): string;
export function tally(checks: readonly Check[]): Tally;
export function summaryLine(counts: Pick<Tally, "passed" | "failed" | "blocked" | "skipped" | "not_applicable" | "listed">): string;
export function isNotRun(status: string): boolean;
