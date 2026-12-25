/**
 * DM-05: Setup's fixed vocabulary and pure rules. No data, no requests.
 *
 * The server decides who may do what; these rules only decide what the page offers and how
 * each state reads. Every state has its own word, glyph and colour so that "saved",
 * "verified on this machine" and "not verified with the provider" can never be mistaken for
 * one another, and nothing is shown as done before the API said so.
 */

import type { components } from "@/lib/api/generated/datamatic-api";

type S = components["schemas"];
export type StepId = S["SetupStep"]["id"];
export type ItemState = S["SetupItem"]["state"];
export type StepState = S["SetupStep"]["state"];
export type ConnectionState = S["ConnectionView"]["state"];
export type RowStatus = S["MappingRowView"]["status"];

/** Mirrors the API's SETUP_CAPABILITIES: any of these makes Setup relevant to someone. */
export const SETUP_CAPABILITIES: readonly string[] = [
  "access.administrators.manage",
  "access.employees.manage",
  "access.grants.manage",
  "organisation.manage",
  "mapping.review",
  "mapping.metadata.read",
  "mapping.reconcile.view",
  "whatsapp.connection.manage",
  "mail.mailbox.manage",
  "instagram.account.manage",
  "social.source.manage",
];

export function setupEligible(capabilities: readonly string[]): boolean {
  return capabilities.some((c) => SETUP_CAPABILITIES.includes(c));
}

export const STEPS: readonly { id: StepId; title: string; short: string }[] = [
  { id: "organisation", title: "Organisation", short: "Organisation" },
  { id: "people", title: "People and access", short: "People" },
  { id: "mappings", title: "Source mappings", short: "Mappings" },
  { id: "connections", title: "Connections", short: "Connections" },
  { id: "review", title: "Review", short: "Review" },
];

const STEP_IDS = new Set<string>(STEPS.map((s) => s.id));

export function stepFromSearch(search: string): StepId {
  const value = new URLSearchParams(search).get("step");
  return value && STEP_IDS.has(value) ? (value as StepId) : "organisation";
}

export function stepHref(step: StepId): string {
  return `/setup?step=${step}`;
}

export type Tone = "good" | "info" | "warn" | "bad" | "quiet";

export const ITEM_STATES: Record<ItemState, { word: string; tone: Tone; glyph: string }> = {
  saved: { word: "Saved", tone: "good", glyph: "check" },
  incomplete: { word: "Incomplete", tone: "warn", glyph: "dashed" },
  locally_verified: { word: "Verified on this installation", tone: "info", glyph: "shield" },
  externally_unverified: { word: "Not verified with the provider", tone: "quiet", glyph: "question" },
  blocked: { word: "Blocked", tone: "bad", glyph: "stop" },
  not_applicable: { word: "Not applicable", tone: "quiet", glyph: "minus" },
};

export const STEP_STATES: Record<StepState, { word: string; tone: Tone }> = {
  complete: { word: "Complete", tone: "good" },
  incomplete: { word: "Incomplete", tone: "warn" },
  attention: { word: "Needs attention", tone: "bad" },
  not_yours: { word: "Another person's step", tone: "quiet" },
};

export const CONNECTION_STATES: Record<ConnectionState, { word: string; tone: Tone; meaning: string }> = {
  draft: { word: "Draft", tone: "quiet", meaning: "Saved, not yet checked." },
  needs_mapping: { word: "Needs mapping", tone: "warn", meaning: "Choose the outlets this account belongs to." },
  ready_local: { word: "Ready for local testing", tone: "info", meaning: "The credential reference resolved on this installation. No provider was contacted." },
  needs_reauth: { word: "Needs reauthorisation", tone: "bad", meaning: "The authorisation has expired. Attach a renewed credential reference." },
  disabled: { word: "Disabled", tone: "quiet", meaning: "Kept, but nothing may use it." },
  owner_required: { word: "Choose an eligible owner", tone: "bad", meaning: "Not ready: it has no eligible accountable owner, so nothing may use it." },
  revoked: { word: "Revoked", tone: "bad", meaning: "Ended. A late result cannot bring it back; register the account again to use it." },
};

export const ROW_STATUSES: Record<RowStatus, { word: string; tone: Tone }> = {
  mapped: { word: "Mapped", tone: "good" },
  excluded: { word: "Excluded", tone: "quiet" },
  unmapped: { word: "Unmapped", tone: "warn" },
  ambiguous: { word: "Ambiguous", tone: "bad" },
  invalid: { word: "Invalid", tone: "bad" },
};

/** What each row reason means, in plain words (the API's codes are fixed). */
export const ROW_REASONS: Record<string, string> = {
  valid: "Will be mapped to this destination.",
  excluded_by_file: "Will be excluded with the reason given.",
  no_destination: "No destination: it goes to the accountable reviewer.",
  malformed_row: "The row does not have six cells.",
  formula_like_value: "A cell starts like a spreadsheet formula. Cells are data, never formulas.",
  invalid_code: "The source code has characters that aren't allowed.",
  invalid_date: "A date is not in YYYY-MM-DD form.",
  missing_effective_from: "Every row needs an effective-from date.",
  invalid_period: "The period ends before it starts.",
  excluded_with_destination: "A row can be excluded or mapped, not both.",
  invalid_exclude_reason: "The exclusion reason has characters that aren't allowed.",
  invalid_destination: "The destination kind must be outlet, kitchen or project.",
  destination_not_available: "No such destination in your scope. Nothing is guessed from a name.",
  destination_inactive: "The destination is inactive.",
  duplicate_row: "The same row appears twice.",
  ambiguous_code: "The same code points at different destinations in overlapping periods.",
  already_mapped: "Already mapped this way. Nothing changes.",
  conflicts_with_current: "Conflicts with a confirmed mapping. Change it as a reviewed decision.",
};

/** Reasons offered for consequential changes (the API accepts a fixed-form code only). */
export const REASONS = {
  organisation: [
    ["initial_setup", "Initial setup"],
    ["correction", "Correction"],
    ["opening", "Opening"],
    ["closure", "Closure"],
  ],
  owner: [
    ["outlet_owner", "Accountable owner"],
    ["owner_left", "Previous owner left"],
    ["handover", "Handover"],
  ],
  access: [
    ["setup", "Setup"],
    ["role_change", "Role change"],
    ["transfer", "Transfer"],
    ["left_company", "Left the company"],
  ],
  mapping: [
    ["initial_mapping", "Initial mapping"],
    ["map_outlet", "Map to the right destination"],
    ["correction", "Correction"],
  ],
  connection: [
    ["setup", "Setup"],
    ["correction", "Correction"],
    ["lost_access", "Lost access"],
    ["renewed", "Authorisation renewed"],
    ["security_review", "Security review"],
  ],
} as const;

export const REASON_CODE = /^[a-z][a-z0-9_]{0,60}$/;
export const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const CURRENCY = /^[A-Z]{3}$/;
export const CUTOFF = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export const TIMEZONE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/;
export const MAX_MAPPING_BYTES = 32_768;

export type NodeKind = S["NodeCreate"]["kind"];

/** Parent kinds each record needs (mirrors the database's parentage rule). */
export const PARENT_KINDS: Record<NodeKind, readonly string[]> = {
  market: ["company"],
  brand: ["company"],
  legal_entity: ["company"],
  outlet: ["brand", "legal_entity", "market"],
  kitchen: ["legal_entity"],
  project: ["brand", "market"],
};

export const KIND_WORDS: Record<string, string> = {
  company: "Company",
  market: "Market",
  brand: "Brand",
  legal_entity: "Legal entity",
  outlet: "Outlet",
  kitchen: "Kitchen",
  project: "Opening project",
};

export const KIND_PLURALS: Record<string, string> = {
  company: "companies",
  market: "markets",
  brand: "brands",
  legal_entity: "legal entities",
  outlet: "outlets",
  kitchen: "kitchens",
  project: "opening projects",
};

/**
 * DM-05A: only someone who manages the whole company knows that a record they can't see does
 * not exist. For anyone else it may be outside their scope, so nothing is said about it.
 */
export function managesCompany(nodes: readonly Pick<S["OrgNode"], "kind" | "may_manage">[]): boolean {
  return nodes.some((n) => n.kind === "company" && n.may_manage);
}

/** "No markets are visible in your current scope." for one kind or several. */
export function outsideScopeWords(kinds: readonly string[]): string {
  const names = kinds.map((k) => KIND_PLURALS[k] ?? k);
  const list = names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
  return `No ${list} are visible in your current scope.`;
}

/** How a record's ownership reads. "Needs owner review" is one word for both causes. */
export function ownershipWords(n: Pick<S["OrgNode"], "ownership" | "ownership_review">): { word: string; tone: Tone; why: string } | null {
  if (n.ownership_review === "access_ended") {
    return { word: "Needs owner review", tone: "bad", why: "The owner's access no longer covers this record. They stay on record until someone chooses a new owner; nothing was reassigned." };
  }
  if (n.ownership_review === "inactive" || n.ownership === "owner_inactive") {
    return { word: "Needs owner review", tone: "bad", why: "The owner is no longer active. They stay on record until someone chooses a new owner; nothing was reassigned." };
  }
  return n.ownership === "missing" ? { word: "No owner", tone: "warn", why: "" } : null;
}

export interface NodeDraft {
  kind: NodeKind;
  key: string;
  name: string;
  parents: Record<string, string>;
  timezone: string;
  currency: string;
  cutoff: string;
  opensOn: string;
}

export function emptyNodeDraft(kind: NodeKind = "outlet"): NodeDraft {
  return { kind, key: "", name: "", parents: {}, timezone: "Asia/Singapore", currency: "SGD", cutoff: "04:00", opensOn: "" };
}

/** Field problems before anything is sent. The API checks everything again. */
export function nodeDraftProblems(d: NodeDraft): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!KEY.test(d.key)) problems.key = "Use lower-case letters, digits and hyphens (for example tampines-2).";
  if (!d.name.trim() || d.name.length > 200) problems.name = "Enter a name (up to 200 characters).";
  for (const kind of PARENT_KINDS[d.kind]) {
    if (kind !== "company" && !d.parents[kind]) problems[`parent_${kind}`] = `Choose the ${KIND_WORDS[kind]!.toLowerCase()}.`;
  }
  const located = d.kind === "outlet" || d.kind === "project";
  if (located && !TIMEZONE.test(d.timezone)) problems.timezone = "Choose a time zone such as Asia/Singapore.";
  if ((d.kind === "outlet" || d.kind === "legal_entity" || d.kind === "project") && d.currency && !CURRENCY.test(d.currency)) problems.currency = "Use a three-letter currency code such as SGD.";
  if (d.kind === "outlet" && !d.currency) problems.currency = "An outlet needs its currency.";
  if (d.kind === "outlet" && !CUTOFF.test(d.cutoff)) problems.cutoff = "Use 24-hour time, for example 04:00.";
  if (d.kind === "project" && !/^\d{4}-\d{2}-\d{2}$/.test(d.opensOn)) problems.opensOn = "Enter the planned opening date.";
  return problems;
}

/** The request body for a node draft. */
export function nodeCreateBody(d: NodeDraft, reason: string): S["NodeCreate"] {
  // The company parent is the installation's own company (the form fills it in).
  const parents = PARENT_KINDS[d.kind].map((kind) => `${kind}:${d.parents[kind] ?? ""}`);
  return {
    kind: d.kind,
    key: d.key,
    name: d.name.trim(),
    parents,
    timezone: d.kind === "outlet" || d.kind === "project" ? d.timezone : null,
    currency: d.currency ? d.currency : null,
    trading_day_cutoff: d.kind === "outlet" ? d.cutoff : null,
    opens_on: d.kind === "project" ? d.opensOn : null,
    reason,
  };
}

/** Size check before upload: the API refuses more than 32 KB. */
export function mappingFileProblem(text: string): string | null {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes === 0) return "The file is empty.";
  if (bytes > MAX_MAPPING_BYTES) return "The file is larger than 32 KB.";
  return null;
}

/** "Never synced" until a verified sync exists; never a fabricated success. */
export function syncWords(lastSyncAt: string | null | undefined): string {
  return lastSyncAt ? "Synced" : "Never synced";
}

/** A fixed message for each refusal the setup calls can return. */
export function refusalWords(code: string, message: string): string {
  if (code === "stale") return "Someone saved a newer version. Load the latest version; your changes here are kept.";
  if (code === "csrf_failed") return "This request could not be verified. Reload the page and try again.";
  return message;
}
