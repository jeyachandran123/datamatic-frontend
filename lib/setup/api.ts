/**
 * DM-05: the onboarding calls (contract 2.x since DM-05R-F) for the Setup page. Client-side, no credentials.
 *
 * Every call goes through the same-origin business proxy (/api/backend/*, which carries the
 * session cookie to the API as a header and checks this app's origin on writes); every write
 * also carries the session's CSRF token. The API decides authority for each call against the
 * caller's own session, under row-level security, and writes each change with its audit record
 * in one transaction. This module only classifies what comes back: a change is reported as
 * saved only when the API said so (200), never before.
 */

import createClient from "openapi-fetch";
import type { components, paths } from "@/lib/api/generated/datamatic-api";
import type { SessionObserver } from "@/lib/today/signed-in-source";

export type Schemas = components["schemas"];

/** One answer. "offline": nothing reached Datamatic, so nothing was saved. */
export type Result<T> =
  | { kind: "ok"; data: T }
  | { kind: "refused"; status: number; code: string; message: string }
  | { kind: "offline" }
  | { kind: "unavailable" };

const ACCESS_VERSION = /^[0-9]{1,18}$/;
export const SETUP_TIMEOUT_MS = 20_000;

export interface ClientOptions { fetch?: typeof fetch; baseUrl?: string }

export function createSetupClient(observer: SessionObserver, csrf: () => string, options: ClientOptions = {}) {
  return createAreaClient("/api/v1/setup/", observer, csrf, options);
}

/** A client for one area of the API: it refuses to call any path outside `prefix`. */
export function createAreaClient(prefix: `/api/v1/${string}/`, observer: SessionObserver, csrf: () => string, options: ClientOptions = {}) {
  const base = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  return createClient<paths>({
    // The browser resolves the relative base against this origin; tests name one.
    baseUrl: options.baseUrl ?? "",
    fetch: async (request: Request) => {
      const url = new URL(request.url, "https://datamatic.invalid");
      if (!url.pathname.startsWith(prefix)) throw new TypeError(`not a ${prefix.slice("/api/v1/".length, -1)} path`);
      const headers = new Headers({ accept: "application/json" });
      let body: string | undefined;
      if (request.method === "POST") {
        headers.set("content-type", "application/json");
        headers.set("x-datamatic-csrf", csrf());
        body = await request.text();
      }
      const response = await base(`/api/backend/${url.pathname.slice("/api/v1/".length)}${url.search}`, {
        method: request.method,
        headers,
        body,
        signal: request.signal,
        cache: "no-store",
        credentials: "same-origin",
      });
      const version = response.headers.get("x-datamatic-access-version");
      if (version && ACCESS_VERSION.test(version)) observer.accessVersion(Number(version));
      if (response.status === 401) observer.ended();
      else if (response.status === 403) observer.refused();
      return response;
    },
  });
}

export type SetupClient = ReturnType<typeof createSetupClient>;

const FALLBACK: Record<number, string> = {
  401: "Your session has ended. Sign in again.",
  403: "This isn't available to you.",
  409: "This conflicts with a newer change. Review the latest version and try again.",
  413: "The request is too large.",
  422: "The request was not valid.",
};

/** Runs one call and classifies its answer. Never throws. */
export async function settle<T>(
  call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<Result<T>> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { kind: "offline" };
  let outcome: { data?: T; error?: unknown; response: Response };
  try {
    outcome = await call();
  } catch {
    return typeof navigator !== "undefined" && navigator.onLine === false ? { kind: "offline" } : { kind: "unavailable" };
  }
  const { response, data, error } = outcome;
  if (response.status === 200 && data !== undefined) return { kind: "ok", data };
  if (response.status >= 500 || response.status === 404) return { kind: "unavailable" };
  const body = (error ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof body.code === "string" && /^[a-z_]{1,60}$/.test(body.code) ? body.code : "refused";
  const message = typeof body.message === "string" && body.message.length <= 300 ? body.message : FALLBACK[response.status] ?? "This could not be completed.";
  return { kind: "refused", status: response.status, code, message };
}

export function timeout(): AbortSignal {
  return AbortSignal.timeout(SETUP_TIMEOUT_MS);
}
