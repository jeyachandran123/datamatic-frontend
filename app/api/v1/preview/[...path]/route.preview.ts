/**
 * DM-03 preview proxy: /api/v1/preview/<path> → the local preview harness, same path.
 * Routed only in the preview build (see next.config.ts); the normal build has no such route.
 *
 * Same rules as the business proxy: an explicit allowlist (lib/server/preview-proxy-policy),
 * no cookies or authorization forwarded either way, fixed error text, a deadline, and
 * Cache-Control: no-store on every reply so no browser or proxy keeps an outlet's figures.
 */

import { type NextRequest, NextResponse } from "next/server";
import { PREVIEW_PROXY_TIMEOUT_MS, previewTarget } from "@/lib/server/preview-proxy-policy";
import { errorResponse, isTimeout, upstreamRequestId, validatedBackendUrl } from "@/lib/server/upstream";

export const dynamic = "force-dynamic";

async function proxy(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const target = previewTarget(req.method, path, req.nextUrl.searchParams);
  if (!target) return errorResponse(404, "not_found", "Not found.");
  const base = validatedBackendUrl();
  if (!base) return errorResponse(500, "proxy_not_configured", "The preview service address is not configured.");

  let upstream: Response;
  try {
    upstream = await fetch(`${base}${target}`, {
      method: "GET",
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(PREVIEW_PROXY_TIMEOUT_MS)]),
    });
  } catch (error) {
    return errorResponse(isTimeout(error) ? 504 : 503, "upstream_unavailable", "Service temporarily unavailable.");
  }
  const headers = new Headers({ "cache-control": "no-store" });
  const type = upstream.headers.get("content-type");
  if (type) headers.set("content-type", type);
  const requestId = upstreamRequestId(upstream);
  if (requestId) headers.set("x-request-id", requestId);
  return new NextResponse(await upstream.arrayBuffer(), { status: upstream.status, headers });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export const OPTIONS = proxy;
