import { describe, expect, it } from "vitest";

import { effectiveStatus, isNotRun, summaryLine, tally } from "../scripts/smoke/results.mjs";

type Check = { id: string; label: string; status: string };

const many = (n: number, label: string, status = "PASS"): Check[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${label}-${i}`, label, status }));

describe("journey result tally (DM-05 correction of the DM-04A summary)", () => {
  it("never counts an N/A check as passed: the review's mix reads 60 passed, 1 N/A, 61 listed", () => {
    const checks = [...many(49, "REAL"), ...many(7, "NEW"), ...many(4, "SYNTHETIC"), ...many(1, "N/A")];
    const counts = tally(checks);
    expect(summaryLine(counts)).toBe("60 passed, 1 N/A, 61 listed");
    expect(counts.result).toBe("PASS");
  });

  it("reads the recorded DM-04A mix (three N/A-labelled checks) as 58 passed, 3 N/A, 61 listed", () => {
    const checks = [...many(47, "REAL"), ...many(3, "N/A"), ...many(7, "NEW"), ...many(4, "SYNTHETIC")];
    const counts = tally(checks);
    expect(summaryLine(counts)).toBe("58 passed, 3 N/A, 61 listed");
    expect(counts.by_label).toEqual({ "REAL/PASS": 47, "N/A/N/A": 3, "NEW/PASS": 7, "SYNTHETIC/PASS": 4 });
  });

  it("keeps skipped and blocked out of passed, and blocked decides the result", () => {
    const checks = [...many(5, "REAL"), ...many(2, "REAL", "SKIPPED"), ...many(1, "REAL", "BLOCKED")];
    const counts = tally(checks);
    expect(summaryLine(counts)).toBe("5 passed, 1 blocked, 2 skipped, 8 listed");
    expect(counts.result).toBe("BLOCKED");
  });

  it("lets a failure win over everything and never passes an unknown status", () => {
    const counts = tally([...many(3, "REAL"), ...many(1, "REAL", "FAIL"), ...many(1, "REAL", "MAYBE"), ...many(1, "REAL", "BLOCKED")]);
    expect(counts.failed).toBe(2);
    expect(counts.result).toBe("FAIL");
    expect(summaryLine(counts)).toBe("3 passed, 2 failed, 1 blocked, 6 listed");
  });

  it("treats an N/A label as N/A whatever status was recorded", () => {
    expect(effectiveStatus({ label: "N/A", status: "PASS" })).toBe("N/A");
    expect(effectiveStatus({ label: "REAL", status: "PASS" })).toBe("PASS");
    for (const s of ["N/A", "SKIPPED", "BLOCKED", "NOT RUN"]) expect(isNotRun(s)).toBe(true);
    expect(isNotRun("PASS")).toBe(false);
  });
});
