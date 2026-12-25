/**
 * DM-05A: Workflow health's fixed vocabulary and pure rules. No data, no requests.
 *
 * The API decides what is true and who may do what, and sends a plain reason with every
 * problem. This file only decides how each state reads. Every state has its own word, glyph
 * and tone, and nothing here turns a missing value into a zero or an unknown into a success.
 */

import type { components } from "@/lib/api/generated/datamatic-api";
import type { Tone } from "@/lib/setup/model";
import { formatTime } from "@/lib/today/format";

type S = components["schemas"];
export type Health = S["WorkflowHealth"];
export type Job = S["WorkflowJob"];
export type JobDetail = S["WorkflowJobDetail"];
export type JobState = Job["state"];
export type Component = S["RuntimeComponent"];
export type Review = S["WorkflowReview"];
export type ReplayReason = S["ReplayRequest"]["reason"];

export const WORKFLOW_HEALTH_PATH = "/connections/workflow-health";

/** Shown to people who may observe workflows somewhere. The API scopes everything it returns. */
export function workflowEligible(capabilities: readonly string[]): boolean {
  return capabilities.includes("workflow.health.view");
}

// ── the runtime ─────────────────────────────────────────────────────────────────

export const RUNTIME: Record<Health["runtime"]["state"], { title: string; word: string; tone: Tone; glyph: string }> = {
  running: { title: "Workflows are running", word: "Running", tone: "good", glyph: "check" },
  degraded: { title: "New updates can't come in", word: "Partly running", tone: "warn", glyph: "warn" },
  outage: { title: "Workflows are stopped", word: "Stopped", tone: "bad", glyph: "stop" },
  stale: { title: "Present state not known", word: "Not reporting", tone: "warn", glyph: "question" },
  not_installed: { title: "Workflows aren't set up here", word: "Not set up", tone: "quiet", glyph: "minus" },
};

export const PART_STATES: Record<Component["state"], { word: string; tone: Tone; glyph: string }> = {
  up: { word: "Up", tone: "good", glyph: "check" },
  down: { word: "Down", tone: "bad", glyph: "stop" },
  stale: { word: "Not known", tone: "warn", glyph: "question" },
};

/** The parts in the order an incoming update passes them; the round trip proves the whole path. */
export const PATH_ORDER: readonly Component["key"][] = ["gateway", "engine", "engine_database", "service", "worker"];

export const PART_PURPOSE: Record<Component["key"], string> = {
  gateway: "Takes in supplier updates and receipts",
  engine: "Runs the three workflows",
  engine_database: "Keeps the workflows themselves",
  service: "Checks every envelope and applies the rules",
  worker: "Sends approved answers and tries again",
  round_trip: "A signed question through the whole path",
};

export function pathParts(components: readonly Component[]): { path: Component[]; roundTrip: Component | null } {
  const byKey = new Map(components.map((c) => [c.key, c]));
  return {
    path: PATH_ORDER.flatMap((k) => byKey.get(k) ?? []),
    roundTrip: byKey.get("round_trip") ?? null,
  };
}

// ── messages ────────────────────────────────────────────────────────────────────

export const JOB_STATES: Record<JobState, { word: string; tone: Tone; glyph: string }> = {
  queued: { word: "Waiting", tone: "info", glyph: "dashed" },
  leased: { word: "Being prepared", tone: "info", glyph: "dashed" },
  sending: { word: "Sending", tone: "info", glyph: "dashed" },
  accepted: { word: "Accepted by the provider", tone: "good", glyph: "check" },
  delivered: { word: "Delivered", tone: "good", glyph: "check" },
  failed: { word: "Could not be delivered", tone: "bad", glyph: "stop" },
  rejected: { word: "Rejected by the provider", tone: "bad", glyph: "stop" },
  unknown: { word: "Outcome unknown", tone: "warn", glyph: "question" },
  blocked: { word: "Stopped before sending", tone: "warn", glyph: "warn" },
  dead: { word: "Gave up after retries", tone: "bad", glyph: "stop" },
  cancelled: { word: "Cancelled", tone: "quiet", glyph: "minus" },
};

/** States that can still change by themselves shortly. */
export const MOVING: ReadonlySet<JobState> = new Set(["queued", "leased", "sending"]);

export type Show = "attention" | "waiting" | "sent" | "all";
export const SHOWS: readonly { id: Show; label: string; empty: string; emptyDetail: string }[] = [
  { id: "attention", label: "Needs attention", empty: "Nothing needs attention", emptyDetail: "No message you can see is stuck, refused or unclear." },
  { id: "waiting", label: "Waiting", empty: "Nothing is waiting", emptyDetail: "Every approved answer you can see has been dealt with." },
  { id: "sent", label: "Sent", empty: "Nothing sent yet", emptyDetail: "Answers appear here once the provider has accepted them." },
  { id: "all", label: "All", empty: "No messages yet", emptyDetail: "Approved answers appear here as soon as they are queued." },
];

/** How many messages each list holds, from the same counted figures. */
export function showCounts(q: Health["queue"]): Record<Show, number | null> {
  return {
    attention: q.blocked + q.dead + q.rejected + q.failed + q.unknown,
    waiting: q.waiting + q.in_progress,
    sent: q.accepted + q.delivered,
    // Cancelled messages are in the full list but in no count, so it carries none.
    all: null,
  };
}

/** The order is named only for someone allowed to read it. */
export function jobTitle(job: Pick<Job, "order_ref">): string {
  return job.order_ref ? `Answer about ${job.order_ref}` : "Answer to a supplier update";
}

/** Never "4 of 3": replays and hand-overs that found no engine add attempts but use up no retry. */
export function attemptWords(job: Pick<Job, "attempts">): string {
  if (job.attempts === 0) return "Not tried yet";
  return job.attempts === 1 ? "Tried once" : `Tried ${job.attempts} times`;
}

/** When a waiting message goes next. A time that has passed is not a plan. */
export function nextTryWords(at: string, tz: string, now: number): string {
  return Date.parse(at) <= now ? "Next try is due" : `Next try ${formatTime(at, tz)}`;
}

export const REPLAY_REASONS: readonly (readonly [ReplayReason, string])[] = [
  ["cause_fixed", "The cause was fixed"],
  ["provider_recovered", "The provider recovered"],
  ["access_restored", "Access or ownership was restored"],
  ["operator_retry", "Another reason to try once more"],
];

export function replayProblems(draft: { reason: string; confirmed: boolean }): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!REPLAY_REASONS.some(([k]) => k === draft.reason)) problems.reason = "Choose why another attempt should work.";
  if (!draft.confirmed) problems.confirm = "Confirm that you want one new attempt.";
  return problems;
}

// ── time ────────────────────────────────────────────────────────────────────────

/**
 * How long before `now` something happened. Both instants come from the server, or `now` is
 * the server's own reading plus the time since it arrived, so a wrong clock on this device
 * never makes something look newer or older.
 */
export function agoWords(iso: string, nowMs: number): string {
  const seconds = Math.floor((nowMs - Date.parse(iso)) / 1000);
  if (seconds < 45) return "just now";
  return `${spanWords(seconds)} ago`;
}

export function spanWords(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return "less than a minute";
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(s / 3600);
  const rest = Math.floor((s % 3600) / 60);
  if (hours < 24) return rest && hours < 6 ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** After this long on screen the page says plainly that it may no longer be current. */
export const OLD_AFTER_MS = 120_000;

// ── the place in the URL ────────────────────────────────────────────────────────

const JOB_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface Place { show: Show; job: string | null }

export function placeFromSearch(params: Pick<URLSearchParams, "get">): Place {
  const show = params.get("show");
  const job = params.get("job");
  return {
    show: SHOWS.some((s) => s.id === show) ? (show as Show) : "attention",
    job: job && JOB_ID.test(job) ? job : null,
  };
}

/** One spelling per place: the sign-in return rule accepts exactly these. */
export function placeHref({ show, job }: Place): string {
  const query = [show !== "attention" ? `show=${show}` : null, job ? `job=${job}` : null].filter(Boolean).join("&");
  return `${WORKFLOW_HEALTH_PATH}${query ? `?${query}` : ""}`;
}
