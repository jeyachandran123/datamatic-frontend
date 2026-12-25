// Result tallies shared by the journey runners (DM-05, correcting the DM-04A summary).
//
// A check has a status (PASS, FAIL, BLOCKED, SKIPPED, N/A) and a label saying what kind of
// proof it is (REAL, NEW, SYNTHETIC, N/A). Only a PASS whose label is not N/A counts as
// passed: a check that had nothing to exercise, or could not run in this browser, is listed
// but never passed. FAIL wins over BLOCKED, which wins over PASS, for the run's result.

const NOT_RUN = new Set(["N/A", "SKIPPED", "BLOCKED", "NOT RUN"]);

/** The status a check counts as: an N/A label makes any status N/A. */
export function effectiveStatus(check) {
  if (check.label === "N/A") return "N/A";
  return check.status;
}

/** Counts for a list of checks: passed, failed, blocked, skipped, N/A and listed. */
export function tally(checks) {
  const counts = { passed: 0, failed: 0, blocked: 0, skipped: 0, not_applicable: 0, listed: checks.length };
  const byLabel = {};
  for (const check of checks) {
    const status = effectiveStatus(check);
    if (status === "PASS") counts.passed += 1;
    else if (status === "FAIL") counts.failed += 1;
    else if (status === "BLOCKED") counts.blocked += 1;
    else if (status === "SKIPPED" || status === "NOT RUN") counts.skipped += 1;
    else if (status === "N/A") counts.not_applicable += 1;
    else counts.failed += 1; // an unknown status is never a pass
    const key = `${check.label ?? "REAL"}/${status}`;
    byLabel[key] = (byLabel[key] ?? 0) + 1;
  }
  counts.by_label = byLabel;
  counts.result = counts.failed ? "FAIL" : counts.blocked ? "BLOCKED" : "PASS";
  return counts;
}

/** "60 passed, 1 N/A, 61 listed" (failed, blocked and skipped appear only when present). */
export function summaryLine(counts) {
  const parts = [`${counts.passed} passed`];
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.blocked) parts.push(`${counts.blocked} blocked`);
  if (counts.skipped) parts.push(`${counts.skipped} skipped`);
  if (counts.not_applicable) parts.push(`${counts.not_applicable} N/A`);
  parts.push(`${counts.listed} listed`);
  return parts.join(", ");
}

/** True when a status must never be reported as a pass. */
export function isNotRun(status) {
  return NOT_RUN.has(status);
}
