/**
 * DM-04 server-only helpers for the company session (route handlers only; never client code).
 *
 * The browser holds one opaque session token in a Secure, HttpOnly, host-only cookie. This app
 * passes it to the Datamatic API as `X-Datamatic-Session`, replaces the cookie when the API
 * rotates the token, and drops it when the API says the session has ended. Issuer tokens never
 * reach this app at all: the API exchanges the code and keeps nothing from the issuer but the
 * verified identity.
 */

import { type NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, webOrigin } from "@/lib/server/session-config";
import { isTimeout, upstreamRequestId, validatedBackendUrl } from "@/lib/server/upstream";

/** Tokens the API issues: 32 random bytes, URL-safe base64. Anything else is not a session. */
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const SESSION_HEADER = "x-datamatic-session";
export const ROTATED_HEADER = "x-datamatic-session-rotated";
export const ACCESS_HEADER = "x-datamatic-access-version";
export const CSRF_HEADER = "x-datamatic-csrf";
export const IDENTITY_TIMEOUT_MS = 10_000;

/** Where a sign-in may return to: one rule, shared with the sign-in page (lib/auth/return-path). */
export { safeReturnPath } from "@/lib/auth/return-path";

/** Every private answer: never stored, never shared between people, varies by session. */
export const PRIVATE_HEADERS: Record<string, string> = {
  "cache-control": "no-store, private",
  pragma: "no-cache",
  vary: "Cookie",
};

export function sessionToken(req: NextRequest): string | null {
  const value = req.cookies.get(SESSION_COOKIE)?.value;
  return value && TOKEN.test(value) ? value : null;
}

export function setSessionCookie(res: NextResponse, token: string): void {
  // Strict: the cookie never rides on a request another site starts. No Max-Age: the API's
  // idle and absolute limits decide how long it is good for, not the browser.
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: "strict", path: "/" });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 0 });
}

/**
 * A state-changing request came from this app's own pages. The Origin header must be the
 * configured public origin (or, without one, this server's own origin), and a browser that
 * reports Sec-Fetch-Site must report same-origin.
 */
export function fromOwnOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  const expected = webOrigin() ?? req.nextUrl.origin;
  if (!origin || origin !== expected) return false;
  const site = req.headers.get("sec-fetch-site");
  return site === null || site === "same-origin";
}

export type ApiCall =
  | { kind: "ok"; response: Response }
  | { kind: "not_configured" }
  | { kind: "unreachable"; timeout: boolean };

/** One call to the Datamatic API under /api/v1, bounded by a deadline. Never follows redirects. */
export async function callApi(path: string, init: { method: string; headers?: Record<string, string>; body?: string }): Promise<ApiCall> {
  const base = validatedBackendUrl();
  if (!base) return { kind: "not_configured" };
  try {
    const response = await fetch(`${base}/api/v1/${path}`, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
    });
    return { kind: "ok", response };
  } catch (error) {
    return { kind: "unreachable", timeout: isTimeout(error) };
  }
}

/** Fixed-wording JSON errors in the API's own shape, private and never cached. */
export function identityError(status: number, code: string, message: string, requestId?: string | null): NextResponse {
  const headers: Record<string, string> = { ...PRIVATE_HEADERS };
  if (requestId) headers["x-request-id"] = requestId;
  return NextResponse.json({ status: "error", code, message, request_id: requestId ?? null }, { status, headers });
}

export const UNAVAILABLE_MESSAGE = "Datamatic is temporarily unavailable. Try again shortly.";

/**
 * Applies what the API said about the session to this app's response: a rotated token
 * becomes the new cookie (and never travels further), an ended session clears the cookie,
 * and the access version passes through so open pages notice a change of grants.
 */
export function carrySession(upstream: Response, res: NextResponse, hadSession: boolean): void {
  const rotated = upstream.headers.get(ROTATED_HEADER);
  if (rotated && TOKEN.test(rotated)) setSessionCookie(res, rotated);
  if (upstream.status === 401 && hadSession) clearSessionCookie(res);
  const version = upstream.headers.get(ACCESS_HEADER);
  if (version && /^[0-9]{1,18}$/.test(version)) res.headers.set(ACCESS_HEADER, version);
  const requestId = upstreamRequestId(upstream);
  if (requestId) res.headers.set("x-request-id", requestId);
  for (const [k, v] of Object.entries(PRIVATE_HEADERS)) res.headers.set(k, v);
}

/** A relative redirect to the sign-in page with one fixed state word. Never names a host. */
export function backToSignIn(state: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { ...PRIVATE_HEADERS, location: `/login?state=${state}`, "referrer-policy": "no-referrer" } });
}
