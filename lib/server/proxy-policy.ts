/**
 * What the business proxy (app/api/backend/[...path]) may forward, and the
 * deadlines for calls to the Datamatic API. Server-only.
 *
 * DM-04: the signed-in calls of the production contract (1.2.0), each with its own method,
 * path shape and query keys. Reads carry the session; writes also need this app's Origin and
 * the session's CSRF token. DM-01's password and Firebase sign-in calls are gone: company
 * sign-in runs through app/api/auth/* and never through this proxy.
 *
 * DM-05: the onboarding calls of contract 1.3.0, now 2.x (setup status, the one-time claim, organisation,
 * people and access, source mappings and company connections). Path parameters are typed
 * (`:employee`, `:id` UUIDs; `:kind` an organisation record kind; `:key` a scoped code), and only
 * the mapping-file check may carry a larger body (the API bounds the file itself to 32 KB).
 *
 * DM-05R: the connection owner picker (a POST, so the scope travels in the body and never in a
 * URL a cache or log keeps). The API validates the caller's authority over that scope first.
 *
 * DM-05A: Workflow health (contract 2.1.0): four reads and the replay request. The workflow
 * engine, its service routes, the provider gateway and their addresses are never reachable from
 * here; the service identity has no path through this proxy.
 */

export interface AllowedCall {
  method: "GET" | "POST";
  /** Path below /api/v1, with `:employee` / `:id` (UUIDs), `:kind` and `:key` parameters. */
  path: string;
  query: readonly string[];
  write: boolean;
  /** A larger body than MAX_WRITE_BYTES, for this call only. */
  maxBytes?: number;
}

export const ALLOWED_CALLS: readonly AllowedCall[] = [
  { method: "GET", path: "outlets", query: [], write: false },
  { method: "GET", path: "today", query: ["outlet_id"], write: false },
  { method: "GET", path: "today/evidence", query: ["outlet_id", "trading_date", "snapshot_id", "subject"], write: false },
  // Access administration: no page offers these yet (DM-05 onboards the first administrator);
  // the API decides who may call them, under row-level security, with audit.
  { method: "GET", path: "admin/employees/:employee/grants", query: [], write: false },
  { method: "POST", path: "admin/employees/:employee/grants", query: [], write: true },
  { method: "POST", path: "admin/employees/:employee/status", query: [], write: true },
  // DM-05 onboarding.
  { method: "GET", path: "setup/status", query: [], write: false },
  { method: "POST", path: "setup/claim", query: [], write: true },
  { method: "GET", path: "setup/organisation", query: [], write: false },
  { method: "POST", path: "setup/organisation/nodes", query: [], write: true },
  { method: "POST", path: "setup/organisation/nodes/:kind/:key", query: [], write: true },
  { method: "POST", path: "setup/organisation/nodes/:kind/:key/owner", query: [], write: true },
  { method: "GET", path: "setup/organisation/nodes/:kind/:key/owners", query: [], write: false },
  // DM-05R-F: purpose-specific lookups. A POST with the CSRF token; the search travels in the body.
  { method: "POST", path: "setup/organisation/nodes/:kind/:key/owner-candidates", query: [], write: true },
  { method: "POST", path: "setup/people/assignees", query: [], write: true },
  { method: "GET", path: "setup/people", query: [], write: false },
  // A person is an employee ID (directory readers, oneself) or a ga_ selection (delegated).
  { method: "GET", path: "setup/people/:person/access", query: [], write: false },
  { method: "POST", path: "setup/people/:person/access", query: [], write: true },
  { method: "GET", path: "setup/mappings", query: [], write: false },
  { method: "POST", path: "setup/mappings/batches", query: [], write: true, maxBytes: 40_960 },
  { method: "POST", path: "setup/mappings/batches/:id/confirm", query: [], write: true },
  { method: "POST", path: "setup/mappings/decisions", query: [], write: true },
  { method: "GET", path: "setup/mappings/reconciliation", query: ["source", "account"], write: false },
  { method: "GET", path: "setup/connections", query: [], write: false },
  { method: "GET", path: "setup/connections/credentials", query: ["provider"], write: false },
  { method: "POST", path: "setup/owner-candidates", query: [], write: true },
  { method: "POST", path: "setup/connections", query: [], write: true },
  { method: "POST", path: "setup/connections/:id", query: [], write: true },
  { method: "POST", path: "setup/connections/:id/state", query: [], write: true },
  { method: "POST", path: "setup/connections/:id/reauthorise", query: [], write: true },
  { method: "POST", path: "setup/connections/:id/verify", query: [], write: true },
  // DM-05A Workflow health.
  { method: "GET", path: "workflows/health", query: [], write: false },
  { method: "GET", path: "workflows/jobs", query: ["show", "limit"], write: false },
  { method: "GET", path: "workflows/jobs/:id", query: [], write: false },
  { method: "GET", path: "workflows/reviews", query: ["limit"], write: false },
  { method: "POST", path: "workflows/jobs/:id/replay", query: [], write: true },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VALUE = /^[A-Za-z0-9:_-]{1,100}$/;

const KIND = /^(market|brand|legal_entity|outlet|kitchen|project|company)$/;
const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ASSIGNEE = /^ga_[0-9a-f]{40}$/;
const PERSON = new RegExp(`${UUID.source}|${ASSIGNEE.source}`);
const PARAMETERS: Record<string, RegExp> = { ":employee": UUID, ":person": PERSON, ":id": UUID, ":kind": KIND, ":key": KEY };

function matches(pattern: string, path: string[]): boolean {
  const parts = pattern.split("/");
  return parts.length === path.length && parts.every((p, i) => {
    const rule = PARAMETERS[p];
    return rule ? rule.test(path[i]!) : p === path[i];
  });
}

/** The allowed call and its upstream path with a rebuilt query, or null. */
export function allowedTarget(method: string, path: string[], search: URLSearchParams): { call: AllowedCall; target: string } | null {
  const call = ALLOWED_CALLS.find((c) => c.method === method && matches(c.path, path));
  if (!call) return null;
  const keys = [...search.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const query = new URLSearchParams();
  for (const key of keys) {
    const value = search.get(key) ?? "";
    if (!call.query.includes(key) || !VALUE.test(value)) return null;
    query.set(key, value);
  }
  const qs = query.toString();
  return { call, target: `${path.join("/")}${qs ? `?${qs}` : ""}` };
}

export function isAllowedCall(method: string, path: string[]): boolean {
  return allowedTarget(method, path, new URLSearchParams()) !== null;
}

/** Deadlines, so a hung API turns into a bounded, typed failure. */
export const PROXY_TIMEOUT_MS = 25_000;
export const HEALTH_TIMEOUT_MS = 4_000;
export const MAX_WRITE_BYTES = 16_384;
