/**
 * Typed client for Datamatic's health, generated from the pinned contract
 * (contracts/datamatic-api.json → lib/api/generated/datamatic-api.ts).
 *
 * The browser calls a same-origin route, which forwards to the API: /api/health/live
 * (standalone mode, liveness) or /api/health/ready (data mode, readiness). Which one is
 * server configuration (DATAMATIC_HEALTH_CHECK), never a browser choice. Health traffic
 * never goes through the business proxy. A reply counts as "reachable" only when it has
 * the contract's exact identity: anything else is "unreachable", not a success.
 */

import createClient from "openapi-fetch";
import type { components, paths } from "@/lib/api/generated/datamatic-api";

export type LiveStatus = components["schemas"]["LiveStatus"];
export type ReadyStatus = components["schemas"]["ReadyStatus"];

/** Which health answer the Check connection action asks for (server configuration). */
export type HealthCheckMode = "live" | "ready";

/** Same-origin prefix the Next.js health route is mounted under. */
export const HEALTH_BASE = "/api";

export function isLiveStatus(value: unknown): value is LiveStatus {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  // Exactly the contract's two fields (additionalProperties: false): anything else is not
  // Datamatic's liveness, however close it looks.
  return Object.keys(v).length === 2 && v.service === "datamatic-api" && v.status === "live";
}

export function isReadyStatus(value: unknown): value is ReadyStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return Object.keys(v).length === 2 && v.service === "datamatic-api" && v.status === "ready";
}

export interface ConnectionResult {
  reachable: boolean;
  /** The API's own request ID for this check, when the reply carried one. */
  requestId: string | null;
}

export async function checkServiceConnection(
  options: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<ConnectionResult> {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? HEALTH_BASE,
    fetch: options.fetch ?? ((input: Request) => globalThis.fetch(input)),
  });
  try {
    const { data, response } = await client.GET("/health/live", {
      cache: "no-store",
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });
    const requestId = response.headers.get("x-request-id");
    return { reachable: response.status === 200 && isLiveStatus(data), requestId };
  } catch {
    return { reachable: false, requestId: null };
  }
}

/** Data mode: ready only when the API confirms its database (GET /api/health/ready → 200). */
export async function checkServiceReadiness(
  options: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<ConnectionResult> {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? HEALTH_BASE,
    fetch: options.fetch ?? ((input: Request) => globalThis.fetch(input)),
  });
  try {
    const { data, response } = await client.GET("/health/ready", {
      cache: "no-store",
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });
    const requestId = response.headers.get("x-request-id");
    return { reachable: response.status === 200 && isReadyStatus(data), requestId };
  } catch {
    return { reachable: false, requestId: null };
  }
}

export const HEALTH_CHECKS: Record<HealthCheckMode, typeof checkServiceConnection> = {
  live: checkServiceConnection,
  ready: checkServiceReadiness,
};
