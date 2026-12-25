/**
 * Server-side session and proxy settings, shared by the route handlers under
 * app/api and by server components. Never import this from client code: the
 * backend address is private configuration.
 */

import type { HealthCheckMode } from "@/lib/api/health";

export type { HealthCheckMode };

/**
 * DM-04: the company session. An opaque token the Datamatic API issued after a verified
 * sign-in; this app keeps it in a host-only cookie and sends it to the API as a header.
 * `__Host-` makes the browser insist on Secure, Path=/ and no Domain attribute.
 */
export const SESSION_COOKIE = "__Host-datamatic_session";
/** Binds one sign-in attempt to this browser for ten minutes (the issuer's return trip). */
export const SIGN_IN_COOKIE = "__Host-datamatic_signin";
export const SIGN_IN_COOKIE_SECONDS = 600;

/**
 * Loopback-only development default. Datamatic's API listens on 8100 so a
 * locally running copy of another product on :8000 is never reached by mistake.
 */
export const DEFAULT_BACKEND_URL = "http://127.0.0.1:8100";

/** Where the FastAPI backend is, from DATAMATIC_BACKEND_URL. No other variable is read. */
export function backendUrl(): string {
  const configured = process.env.DATAMATIC_BACKEND_URL?.trim();
  return (configured || DEFAULT_BACKEND_URL).replace(/\/+$/, "");
}

/**
 * The origin browsers use for this app, from DATAMATIC_WEB_ORIGIN (DM-04). State-changing
 * requests must come from it. Behind a TLS front the server itself only sees plain HTTP, so
 * the public origin is configuration, not something read from the request.
 */
export function webOrigin(): string | null {
  const configured = process.env.DATAMATIC_WEB_ORIGIN?.trim().replace(/\/+$/, "");
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Which health answer the Check connection action reports, from DATAMATIC_HEALTH_CHECK:
 *   live   (default) standalone mode: the API process answers (GET /health/live)
 *   ready  data mode: the API is ready, its database included (GET /health/ready)
 * Anything else is treated as `live`, the mode that needs no data dependency.
 */
export function healthCheckMode(): HealthCheckMode {
  return process.env.DATAMATIC_HEALTH_CHECK?.trim().toLowerCase() === "ready" ? "ready" : "live";
}
