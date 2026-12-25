import { ApiError, type ErrorResponse } from "@/types/api";
import { clearSession, getAccessToken } from "@/lib/api/token-store";

const API_BASE = process.env.NEXT_PUBLIC_DATAMATIC_API_BASE_URL ?? "/api/backend";

interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  skipAuth?: boolean;
}

async function doFetch(path: string, options: RequestOptions): Promise<Response> {
  const { body, skipAuth, headers, ...rest } = options;
  const finalHeaders: Record<string, string> = { "Content-Type": "application/json", ...(headers as Record<string, string>) };
  if (!skipAuth) {
    const token = getAccessToken();
    if (token) finalHeaders["Authorization"] = `Bearer ${token}`;
  }
  return fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: finalHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/**
 * What restoring a session found. "signed_out" (no session, or the API refused it)
 * means sign in again; "unavailable" (outage, timeout, unreadable reply) means try
 * again later. Neither grants access.
 */
export type RefreshOutcome =
  | { kind: "ok"; token: string }
  | { kind: "signed_out" }
  | { kind: "unavailable" };

/** ApiError.detail values this module produces. */
export const SESSION_UNAVAILABLE = "session_unavailable";
export const RETRY_REQUIRED = "retry_required";

// Single in-flight refresh promise — all concurrent 401s share one refresh call
let _refreshing: Promise<RefreshOutcome> | null = null;

/**
 * DM-04: the bearer-token refresh path is retired. Company sessions are held by the web
 * server in a host-only cookie (app/api/auth/*), and no route returns an access token to
 * page scripts any more, so this inherited client can only report "signed out". Nothing in
 * the active pages imports it (tests/dm01-shell.test.tsx checks the module graph).
 */
export function refreshSession(): Promise<RefreshOutcome> {
  if (_refreshing) return _refreshing;
  _refreshing = Promise.resolve<RefreshOutcome>({ kind: "signed_out" }).finally(() => { _refreshing = null; });
  return _refreshing;
}

/** The new access token, or null whatever the reason. Prefer refreshSession(). */
export async function refreshAccessToken(): Promise<string | null> {
  const outcome = await refreshSession();
  return outcome.kind === "ok" ? outcome.token : null;
}

// Proactive refresh: re-acquire a new access token 2 minutes before the
// 15-minute expiry so in-flight requests never hit a 401 mid-session.
let _proactiveTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleProactiveRefresh(expiresInMs: number = 15 * 60 * 1000) {
  if (_proactiveTimer) clearTimeout(_proactiveTimer);
  const refreshAt = Math.max(expiresInMs - 2 * 60 * 1000, 30_000);
  _proactiveTimer = setTimeout(async () => {
    const token = await refreshAccessToken();
    if (token) scheduleProactiveRefresh(); // reschedule for next cycle
  }, refreshAt);
}

let _signingOut = false;

/**
 * The session is gone for good (the refresh token was refused): go to sign-in.
 *
 * Done here, once, rather than left to each caller - most callers (Retry,
 * Edit, the sidebar's queries) have no handling for it, so the error reached
 * the page as a crash instead of as "please sign in". The promise it returns
 * never settles: the page is being replaced, and resolving or rejecting would
 * only let the caller act on, or report, a request that no longer matters.
 */
export function sessionExpired(reason: "session_ended" | "unavailable" = "session_ended"): Promise<never> {
  if (typeof window === "undefined") {
    return Promise.reject(new ApiError("Session expired. Please sign in again.", 401));
  }
  if (!_signingOut) {
    _signingOut = true;
    clearSession();
    window.location.assign(`/login?reason=${reason}`);
  }
  return new Promise<never>(() => {});
}

/** Methods that may be repeated automatically after a refresh. Writes never are. */
const REPLAYABLE = new Set(["GET", "HEAD"]);

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let response = await doFetch(path, options);

  // On 401: one shared refresh. Only a safe read is repeated automatically; a write is
  // never replayed, so it cannot be applied twice. The caller decides whether to retry it.
  if (response.status === 401 && !options.skipAuth) {
    const outcome = await refreshSession();
    if (outcome.kind === "signed_out") return sessionExpired("session_ended");
    if (outcome.kind === "unavailable") {
      throw new ApiError("Datamatic is temporarily unavailable. Please try again.", 503, undefined, SESSION_UNAVAILABLE);
    }
    if (!REPLAYABLE.has((options.method ?? "GET").toUpperCase())) {
      throw new ApiError("Your session was renewed. Try that again.", 401, undefined, RETRY_REQUIRED);
    }
    response = await doFetch(path, options);
  }

  const requestId = response.headers.get("x-request-id") ?? undefined;

  if (!response.ok) {
    let parsed: Partial<ErrorResponse> = {};
    try {
      parsed = (await response.json()) as ErrorResponse;
    } catch {
      // Non-JSON error body
    }
    throw new ApiError(
      parsed.message ?? parsed.detail ?? response.statusText ?? "Request failed",
      response.status,
      parsed.request_id ?? requestId,
      parsed.detail,
    );
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) =>
    apiFetch<T>(path, { ...options, method: "GET" }),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    apiFetch<T>(path, { ...options, method: "POST", body }),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    apiFetch<T>(path, { ...options, method: "PATCH", body }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    apiFetch<T>(path, { ...options, method: "PUT", body }),
  delete: <T>(path: string, options?: RequestOptions) =>
    apiFetch<T>(path, { ...options, method: "DELETE" }),
};

export { API_BASE };
