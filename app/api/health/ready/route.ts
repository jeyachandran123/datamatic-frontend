/**
 * Same-origin readiness (data mode only): GET /api/health/ready → Datamatic API GET /health/ready.
 *
 * Served only when the server is configured for data mode (DATAMATIC_HEALTH_CHECK=ready);
 * otherwise it answers 404 and calls nothing. Like the liveness route it is separate from
 * the business proxy, rebuilds the reply from validated contract fields only, passes on
 * the API's own request ID and is never cached. Failures are typed with fixed wording and
 * never include the API address, upstream text, a dependency name or a stack trace:
 *   503 not_ready             the API answered: a data dependency is not ready
 *   503 upstream_unavailable  nothing answered
 *   504 upstream_timeout      no answer in time
 *   502 upstream_unexpected   something answered, but not with Datamatic's readiness
 */

import { NextResponse } from "next/server";
import { isReadyStatus } from "@/lib/api/health";
import { HEALTH_TIMEOUT_MS } from "@/lib/server/proxy-policy";
import { healthCheckMode } from "@/lib/server/session-config";
import {
  REQUEST_ID_PATTERN,
  errorResponse,
  isTimeout,
  upstreamRequestId,
  validatedBackendUrl,
} from "@/lib/server/upstream";

export const dynamic = "force-dynamic";

const UNREACHABLE = "Datamatic's service can't be reached right now.";

/** The API's own not-ready reply: ErrorBody with code not_ready and nothing else. */
function isNotReady(body: unknown): boolean {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b).sort().join(",");
  return (
    keys === "code,message,request_id,status" &&
    b.status === "error" &&
    b.code === "not_ready" &&
    typeof b.message === "string" &&
    (b.request_id === null || (typeof b.request_id === "string" && REQUEST_ID_PATTERN.test(b.request_id)))
  );
}

export async function GET() {
  if (healthCheckMode() !== "ready") return errorResponse(404, "not_found", "Not found.");
  const base = validatedBackendUrl();
  if (!base) return errorResponse(503, "not_configured", UNREACHABLE);

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/health/ready`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
  } catch (error) {
    return isTimeout(error)
      ? errorResponse(504, "upstream_timeout", UNREACHABLE)
      : errorResponse(503, "upstream_unavailable", UNREACHABLE);
  }

  const requestId = upstreamRequestId(upstream);
  let body: unknown;
  try {
    body = await upstream.json();
  } catch {
    body = undefined;
  }
  if (upstream.status === 200 && isReadyStatus(body)) {
    const headers: Record<string, string> = { "cache-control": "no-store" };
    if (requestId) headers["x-request-id"] = requestId;
    return NextResponse.json({ service: body.service, status: body.status }, { status: 200, headers });
  }
  if (upstream.status === 503 && isNotReady(body)) {
    return errorResponse(503, "not_ready", UNREACHABLE, requestId);
  }
  return errorResponse(502, "upstream_unexpected", UNREACHABLE, requestId);
}
