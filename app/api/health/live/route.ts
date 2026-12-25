/**
 * Same-origin liveness: GET /api/health/live → Datamatic API GET /health/live.
 *
 * Separate from the business proxy. The reply is re-built from the validated
 * contract fields only, carries the API's own request ID, and is never cached.
 * Failures are typed with fixed wording and never include the API address,
 * upstream text or a stack trace:
 *   503 upstream_unavailable  nothing answered
 *   504 upstream_timeout      no answer in time
 *   502 upstream_unexpected   something answered, but not with Datamatic's liveness
 */

import { NextResponse } from "next/server";
import { isLiveStatus } from "@/lib/api/health";
import { HEALTH_TIMEOUT_MS } from "@/lib/server/proxy-policy";
import { errorResponse, isTimeout, upstreamRequestId, validatedBackendUrl } from "@/lib/server/upstream";

export const dynamic = "force-dynamic";

const UNREACHABLE = "Datamatic's service can't be reached right now.";

export async function GET() {
  const base = validatedBackendUrl();
  if (!base) return errorResponse(503, "not_configured", UNREACHABLE);

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/health/live`, {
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
  if (upstream.status !== 200 || !isLiveStatus(body)) {
    return errorResponse(502, "upstream_unexpected", UNREACHABLE, requestId);
  }

  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (requestId) headers["x-request-id"] = requestId;
  return NextResponse.json({ service: body.service, status: body.status }, { status: 200, headers });
}
