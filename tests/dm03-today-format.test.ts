// DM-03: Today formatting is formatting only. No arithmetic on figures, no rounding,
// dates read as written and instants shown in the outlet's own time zone.
import { describe, expect, it } from "vitest";
import {
  formatAmount, formatCount, formatDate, formatDateTime, formatDayMonth, formatLine, formatLongDate, formatMoney,
  formatSignedMoney, formatSignedPercent, formatTime, formatUtc, formatWeekdayDay, localDate,
} from "@/lib/today/format";

describe("amounts", () => {
  it("groups digits without changing a single one", () => {
    expect(formatAmount("12480.00")).toBe("12,480.00");
    expect(formatAmount("40.00")).toBe("40.00");
    expect(formatAmount("1234567.891")).toBe("1,234,567.891");
    expect(formatAmount("-620.00")).toBe("\u2212620.00");
  });
  it("drops only all-zero cents, and never rounds", () => {
    expect(formatAmount("12480.00", { dropZeroCents: true })).toBe("12,480");
    expect(formatAmount("12480.05", { dropZeroCents: true })).toBe("12,480.05");
    expect(formatAmount("36.79", { dropZeroCents: true })).toBe("36.79");
  });
  it("refuses anything that is not a decimal string", () => {
    for (const bad of ["", "1e3", "12,480", "NaN", "Infinity", " 1", "1."]) expect(() => formatAmount(bad)).toThrow();
  });
  it("money carries its currency and differences carry a sign", () => {
    expect(formatMoney({ amount: "40.00", currency: "SGD" })).toBe("SGD 40.00");
    expect(formatSignedMoney({ amount: "480.00", currency: "SGD" })).toBe("SGD +480.00");
    expect(formatSignedMoney({ amount: "-25.50", currency: "SGD" })).toBe("SGD \u221225.50");
    expect(formatSignedMoney({ amount: "0.00", currency: "SGD" })).toBe("SGD 0.00");
  });
  it("percentages show the API's own digits with a sign", () => {
    expect(formatSignedPercent("4.0")).toBe("+4.0%");
    expect(formatSignedPercent("-2.5")).toBe("\u22122.5%");
    expect(formatSignedPercent("0.0")).toBe("0.0%");
    expect(() => formatSignedPercent("4.0%")).toThrow();
  });
  it("counts are whole numbers", () => {
    expect(formatCount(312)).toBe("312");
    expect(formatCount(12480)).toBe("12,480");
    expect(() => formatCount(3.5)).toThrow();
  });
});

describe("dates and times", () => {
  it("separates today's date from the trading date, read as written", () => {
    expect(formatLongDate("2027-01-19")).toBe("Tuesday, 19 January 2027");
    expect(formatDate("2027-01-18")).toBe("Mon, 18 Jan 2027");
    expect(formatWeekdayDay("2027-01-21")).toBe("Thu, 21 Jan");
    expect(["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11", "2027-01-18"].map(formatDayMonth))
      .toEqual(["21 Dec", "28 Dec", "4 Jan", "11 Jan", "18 Jan"]);
  });
  it("shows UTC instants in the outlet's time zone", () => {
    expect(formatTime("2027-01-18T23:54:00Z", "Asia/Singapore")).toBe("07:54 SGT");
    expect(localDate("2027-01-18T23:54:00Z", "Asia/Singapore")).toBe("2027-01-19");
    expect(formatDateTime("2027-01-18T23:54:00Z", "Asia/Singapore")).toBe("19 Jan 2027 at 07:54 SGT");
    expect(formatUtc("2027-01-18T23:54:00Z")).toBe("2027-01-18 23:54 UTC");
  });
  it("prints source lines as they appear on the record", () => {
    expect(formatLine(7)).toBe("07");
    expect(formatLine(12)).toBe("12");
  });
});
