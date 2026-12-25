/**
 * Server-only helpers shared by the route handlers that call the Datamatic API.
 * Never import this from client code.
 */

import { NextResponse } from "next/server";
import { backendUrl } from "@/lib/server/session-config";

/** The API's own request IDs: 32 lowercase hex characters. Anything else is not passed on. */
export const REQUEST_ID_PATTERN = /^[0-9a-f]{32}$/;

/** The configured API base, or null when it is not a usable http(s) URL. */
export function validatedBackendUrl(): string | null {
  const base = backendUrl();
  try {
    const parsed = new URL(base);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? base : null;
  } catch {
    return null;
  }
}

/** True when fetch gave up because of our own deadline. */
export function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/** The upstream response's request ID, only if it has the API's own format. */
export function upstreamRequestId(response: Response): string | null {
  const id = response.headers.get("x-request-id");
  return id && REQUEST_ID_PATTERN.test(id) ? id : null;
}

/** A typed error with fixed wording. Never upstream text, addresses or stack traces. */
export function errorResponse(
  status: number,
  code: string,
  message: string,
  requestId?: string | null,
): NextResponse {
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (requestId) headers["x-request-id"] = requestId;
  return NextResponse.json({ status: "error", code, message }, { status, headers });
}
