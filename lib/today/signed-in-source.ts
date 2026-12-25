/**
 * DM-04: Today for a signed-in employee. Calls the same-origin business proxy
 * (/api/backend/*, which carries the session cookie to the API as a header) with a client
 * generated from the pinned production contract (1.2.0). The API decides every outlet,
 * figure and source line through the employee's grants and row-level security, and rechecks
 * them before releasing a reply; this source only classifies what comes back.
 *
 * Each reply is also shown to the session boundary: a different access version or a refusal
 * makes it re-check the session, and an ended session (401) sends the page to sign-in.
 */

import createClient from "openapi-fetch";
import { z } from "zod";
import type { components, paths } from "@/lib/api/generated/datamatic-api";
import { classify, type OutletsView, type TodaySource } from "@/lib/today/source";
import { evidenceSchema, todaySchema, type EvidenceResponse, type TodayResponse } from "@/lib/today/schemas";

type Production = components["schemas"];

const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const label = z.string().min(1).max(200);
export const signedInOutletsSchema = z.object({
  data_label: z.enum(["sample", "live"]),
  viewer: z.object({ display_name: label, role: label }),
  outlets: z.array(z.object({ outlet_id: identifier, name: label, market: label, timezone: label, currency: z.string().regex(/^[A-Z]{3}$/) })),
  default_outlet_id: identifier.nullable(),
});

/** Compile-time: the runtime schemas accept nothing the production contract's types do not. */
type Assignable<Accepted extends Contract, Contract> = [Accepted, Contract];
export type CheckedSignedInOutlets = Assignable<z.infer<typeof signedInOutletsSchema>, Production["SignedInOutlets"]>;
export type CheckedProductionToday = Assignable<z.infer<typeof todaySchema>, Production["TodayResponse"]>;
export type CheckedProductionEvidence = Assignable<z.infer<typeof evidenceSchema>, Production["EvidenceResponse"]>;

export interface SessionObserver {
  accessVersion(version: number): void;
  refused(): void;
  ended(): void;
}

const ACCESS_VERSION = /^[0-9]{1,18}$/;

export function createSignedInSource(observer: SessionObserver, options: { fetch?: typeof fetch; baseUrl?: string } = {}): TodaySource {
  const base = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? "",
    // The contract's paths are the API's (/api/v1/...); the browser calls them through the proxy.
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/v1/")) throw new TypeError("not a contract path");
      const proxied = `/api/backend/${url.pathname.slice("/api/v1/".length)}${url.search}`;
      const response = await base(proxied, {
        method: request.method,
        headers: request.headers,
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
  const common = (signal: AbortSignal) => ({ signal, cache: "no-store" as const, headers: { accept: "application/json" } });
  return {
    outlets: (signal) => classify<OutletsView>(() => client.GET("/api/v1/outlets", common(signal)), signedInOutletsSchema, signal),
    today: (outletId, signal) =>
      classify<TodayResponse>(() => client.GET("/api/v1/today", { ...common(signal), params: { query: { outlet_id: outletId } } }), todaySchema, signal),
    evidence: (b, signal) =>
      classify<EvidenceResponse>(
        () => client.GET("/api/v1/today/evidence", {
          ...common(signal),
          params: { query: { outlet_id: b.outletId, trading_date: b.tradingDate, snapshot_id: b.snapshotId, subject: b.subject } },
        }),
        evidenceSchema,
        signal,
      ),
  };
}
