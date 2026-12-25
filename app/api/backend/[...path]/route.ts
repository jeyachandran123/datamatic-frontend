/**
 * Business proxy: /api/backend/<path> → Datamatic API /api/v1/<path>.
 *
 * DM-01: an explicit allowlist, not a catch-all. Only the calls the active
 * Datamatic pages make are forwarded; anything else gets a typed 404 here and
 * never reaches the API, so removed assistant features (chat, repositories,
 * plugins, voice, API keys...) cannot be reached by typing a URL. Health checks
 * use their own route (app/api/health/live), never this one.
 *
 * DM-04: the signed-in calls. The session cookie becomes the API's session header and is
 * never forwarded as a cookie; a write must come from this app's own origin and carry the
 * session's CSRF token, which the API checks. The browser decides nothing about access: the
 * API resolves the employee, grants and scope for every call. Every answer is private and
 * never cached.
 */

import { type NextRequest, NextResponse } from "next/server";
import { PROXY_NOT_CONFIGURED, UPSTREAM_UNAVAILABLE } from "@/lib/auth/sign-in-errors";
import { CSRF_HEADER, PRIVATE_HEADERS, SESSION_HEADER, carrySession, fromOwnOrigin, sessionToken } from "@/lib/server/identity";
import { MAX_WRITE_BYTES, PROXY_TIMEOUT_MS, allowedTarget } from "@/lib/server/proxy-policy";
import { isTimeout, validatedBackendUrl } from "@/lib/server/upstream";

export const dynamic = "force-dynamic";

/**
 * Errors this proxy itself produces. Fixed text: never the upstream address or its error.
 * `detail` keeps DM-01's field for the existing client; `code` is the API's own field.
 */
function proxyError(status: number, detail: string, message: string) {
  return NextResponse.json({ status: "error", message, detail, code: detail }, { status, headers: PRIVATE_HEADERS });
}

async function proxy(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const allowed = allowedTarget(req.method, path, req.nextUrl.searchParams);
  if (!allowed) return proxyError(404, "not_found", "Not found.");
  const base = validatedBackendUrl();
  if (!base) return proxyError(500, PROXY_NOT_CONFIGURED, "Datamatic's service address is not configured.");
  const token = sessionToken(req);
  if (!token) return proxyError(401, "no_session", "You are not signed in.");

  const headers = new Headers({ accept: "application/json", [SESSION_HEADER]: token });
  let body: ArrayBuffer | undefined;
  if (allowed.call.write) {
    if (!fromOwnOrigin(req)) return proxyError(403, "csrf_failed", "This request could not be verified.");
    headers.set(CSRF_HEADER, (req.headers.get(CSRF_HEADER) ?? "").slice(0, 200));
    headers.set("content-type", "application/json");
    body = await req.arrayBuffer();
    if (body.byteLength > (allowed.call.maxBytes ?? MAX_WRITE_BYTES)) return proxyError(413, "too_large", "The request is too large.");
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/api/v1/${allowed.target}`, {
      method: req.method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
  } catch (error) {
    // Connection refused, DNS failure, reset or our deadline: the service is down, not the request wrong.
    return proxyError(isTimeout(error) ? 504 : 503, UPSTREAM_UNAVAILABLE, "Service temporarily unavailable.");
  }

  const contentType = upstream.headers.get("content-type");
  const res = new NextResponse(upstream.status === 204 ? null : await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: contentType ? { "content-type": contentType } : {},
  });
  carrySession(upstream, res, true);
  return res;
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;
export const HEAD = proxy;
