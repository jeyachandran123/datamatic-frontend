/**
 * Display formatting for Today (DM-03). Formatting only: every value arrives from the API
 * already calculated (decimal strings, rounded once on the server). Nothing here does
 * arithmetic on a figure, fills in a missing value or explains a change.
 */

export interface Money {
  amount: string;
  currency: string;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;
const MINUS = "\u2212";

/** "1234.50" → "1,234.50"; with dropZeroCents, "1234.00" → "1,234" (never rounds). */
export function formatAmount(amount: string, { dropZeroCents = false }: { dropZeroCents?: boolean } = {}): string {
  const match = DECIMAL.exec(amount);
  if (!match) throw new Error("not a decimal amount");
  const [, sign, whole = "0", fraction = ""] = match;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const keepFraction = fraction !== "" && !(dropZeroCents && /^0+$/.test(fraction));
  return `${sign ? MINUS : ""}${grouped}${keepFraction ? `.${fraction}` : ""}`;
}

export function formatMoney(value: Money, options?: { dropZeroCents?: boolean }): string {
  return `${value.currency} ${formatAmount(value.amount, options)}`;
}

/** A difference with an explicit sign: "SGD +480.00" reads as a change, not a balance. */
export function formatSignedMoney(value: Money): string {
  const zero = /^-?0+(\.0+)?$/.test(value.amount);
  const negative = value.amount.startsWith("-");
  const body = formatAmount(negative ? value.amount.slice(1) : value.amount);
  return `${value.currency} ${zero ? "" : negative ? MINUS : "+"}${body}`;
}

/** "4.0" → "+4.0%", "-2.5" → "−2.5%", "0.0" → "0.0%". */
export function formatSignedPercent(percent: string): string {
  if (!DECIMAL.test(percent)) throw new Error("not a decimal percent");
  if (/^-?0+(\.0+)?$/.test(percent)) return `${percent.replace("-", "")}%`;
  return percent.startsWith("-") ? `${MINUS}${percent.slice(1)}%` : `+${percent}%`;
}

export function formatCount(value: number): string {
  if (!Number.isInteger(value)) throw new Error("not a whole number");
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// ── dates: ISO calendar dates carry no time zone, so they are read as written ──

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function parseDate(iso: string): { year: number; month: number; day: number; weekday: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error("not an ISO date");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, weekday };
}

const short = (name: string) => name.slice(0, 3);

/** "2027-01-19" → "Tuesday, 19 January 2027" */
export function formatLongDate(iso: string): string {
  const d = parseDate(iso);
  return `${WEEKDAYS[d.weekday]}, ${d.day} ${MONTHS[d.month - 1]} ${d.year}`;
}

/** "2027-01-18" → "Mon, 18 Jan 2027" */
export function formatDate(iso: string): string {
  const d = parseDate(iso);
  return `${short(WEEKDAYS[d.weekday] ?? "")}, ${d.day} ${short(MONTHS[d.month - 1] ?? "")} ${d.year}`;
}

/** "2027-01-21" → "Thu, 21 Jan" */
export function formatWeekdayDay(iso: string): string {
  const d = parseDate(iso);
  return `${short(WEEKDAYS[d.weekday] ?? "")}, ${d.day} ${short(MONTHS[d.month - 1] ?? "")}`;
}

/** "2026-12-21" → "21 Dec" */
export function formatDayMonth(iso: string): string {
  const d = parseDate(iso);
  return `${d.day} ${short(MONTHS[d.month - 1] ?? "")}`;
}

// ── instants: UTC on the wire, shown in the outlet's own time zone ──

/** Abbreviations people in these markets use; Intl's short names vary by runtime. */
const ZONE_ABBREVIATIONS: Record<string, string> = {
  "Asia/Singapore": "SGT",
  "Asia/Kuala_Lumpur": "MYT",
  UTC: "UTC",
  "Etc/UTC": "UTC",
};

export function zoneAbbreviation(timeZone: string, iso?: string): string {
  const known = ZONE_ABBREVIATIONS[timeZone];
  if (known) return known;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" }).formatToParts(iso ? new Date(iso) : new Date());
  return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}

function zoned(iso: string, timeZone: string) {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) throw new Error("not an ISO instant");
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** The calendar date of an instant in a time zone: "2027-01-18T23:54:00Z", Asia/Singapore → "2027-01-19". */
export function localDate(iso: string, timeZone: string): string {
  return zoned(iso, timeZone).date;
}

/** "07:54 SGT" */
export function formatTime(iso: string, timeZone: string): string {
  return `${zoned(iso, timeZone).time} ${zoneAbbreviation(timeZone, iso)}`;
}

/** "19 Jan 2027 at 07:54 SGT" */
export function formatDateTime(iso: string, timeZone: string): string {
  const z = zoned(iso, timeZone);
  const d = parseDate(z.date);
  return `${d.day} ${short(MONTHS[d.month - 1] ?? "")} ${d.year} at ${z.time} ${zoneAbbreviation(timeZone, iso)}`;
}

/** The instant exactly as sent, for the evidence record: "2027-01-18 23:54 UTC". */
export function formatUtc(iso: string): string {
  const z = zoned(iso, "UTC");
  return `${z.date} ${z.time} UTC`;
}

/** Two-digit source line numbers, as printed on the record: 7 → "07". */
export function formatLine(line: number): string {
  return String(line).padStart(2, "0");
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
/** "3 of 3" style counts read better as words below eleven in running text. */
export function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}
