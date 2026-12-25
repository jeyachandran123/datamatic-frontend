/**
 * DM-03: what the preview proxy (app/api/v1/preview/[...path]/route.preview.ts) may forward.
 * Server-only, and used only by the preview build.
 *
 * Exactly three GET calls of the preview contract, each with its own query keys. Anything
 * else (another method, path or key, a repeated key, an oversized value) is refused here and
 * never reaches the harness. The harness's own controls (/harness/v1) are not under
 * /api/v1/preview, so no request through this proxy can reach them.
 */

export const PREVIEW_CALLS: Readonly<Record<string, readonly string[]>> = {
  outlets: [],
  today: ["outlet_id"],
  "today/evidence": ["outlet_id", "trading_date", "snapshot_id", "subject"],
};

const VALUE = /^[A-Za-z0-9:_-]{1,100}$/;

/** The upstream path and query for an allowed call, or null. */
export function previewTarget(method: string, path: string[], search: URLSearchParams): string | null {
  if (method !== "GET") return null;
  const joined = path.join("/");
  const allowed = Object.prototype.hasOwnProperty.call(PREVIEW_CALLS, joined) ? PREVIEW_CALLS[joined] : undefined;
  if (!allowed) return null;
  const keys = [...search.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const query = new URLSearchParams();
  for (const key of keys) {
    const value = search.get(key) ?? "";
    if (!allowed.includes(key) || !VALUE.test(value)) return null;
    query.set(key, value);
  }
  const qs = query.toString();
  return `/api/v1/preview/${joined}${qs ? `?${qs}` : ""}`;
}

export const PREVIEW_PROXY_TIMEOUT_MS = 15_000;
