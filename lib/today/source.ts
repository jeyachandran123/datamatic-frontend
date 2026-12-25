/**
 * Where Today's data comes from (DM-03). The view and its controller see only the
 * `TodaySource` interface; the preview build passes `createPreviewSource()`, which calls
 * the same-origin preview proxy with a client generated from the pinned preview contract.
 * No source here holds data. DM-04: the signed-in application uses `createSignedInSource()`
 * (lib/today/signed-in-source.ts), over the business proxy and the production contract.
 *
 * Every reply is classified into a fixed outcome with fixed wording on screen. Server
 * messages are never shown, and a 200 that fails its schema is "malformed", never shown.
 */

import createClient from "openapi-fetch";
import type { paths } from "@/lib/api/generated/datamatic-preview-api";
import {
  evidenceSchema, outletsSchema, todaySchema,
  type EvidenceResponse, type OutletsResponse, type TodayResponse,
} from "@/lib/today/schemas";

export type Outcome<T> =
  | { kind: "ok"; data: T; requestId: string | null }
  | { kind: "denied" }
  | { kind: "mismatch" }
  | { kind: "not_found" }
  | { kind: "empty" }
  | { kind: "expired" }
  | { kind: "malformed" }
  | { kind: "unavailable" }
  | { kind: "offline" }
  | { kind: "aborted" };

export type FailureKind = Exclude<Outcome<unknown>["kind"], "ok">;

/** What evidence is bound to: one outlet, trading day, published snapshot and subject. */
export interface EvidenceBinding {
  outletId: string;
  tradingDate: string;
  snapshotId: string;
  subject: string;
}

/**
 * The outlets a viewer may open. The preview's reply always names a default; a signed-in
 * employee with no outlet gets none (DM-04), and the view says so instead of guessing.
 */
export type OutletsView = Omit<OutletsResponse, "default_outlet_id" | "sample_set"> & { default_outlet_id: string | null };

export interface TodaySource {
  outlets(signal: AbortSignal): Promise<Outcome<OutletsView>>;
  today(outletId: string, signal: AbortSignal): Promise<Outcome<TodayResponse>>;
  evidence(binding: EvidenceBinding, signal: AbortSignal): Promise<Outcome<EvidenceResponse>>;
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: unknown } | { success: false };
  readonly _output?: T;
}

function online(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** Turns one call's result (or failure) into an outcome. Exported for tests. */
export async function classify<T>(
  call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
  schema: Parser<T>,
  signal: AbortSignal,
): Promise<Outcome<T>> {
  let result: { data?: unknown; error?: unknown; response: Response };
  try {
    result = await call();
  } catch (error) {
    if (signal.aborted) return { kind: "aborted" };
    if (error instanceof SyntaxError) return { kind: "malformed" };
    return online() ? { kind: "unavailable" } : { kind: "offline" };
  }
  if (signal.aborted) return { kind: "aborted" };
  const { response } = result;
  const requestId = response.headers.get("x-request-id");
  if (response.status === 200) {
    const parsed = schema.safeParse(result.data);
    return parsed.success ? { kind: "ok", data: parsed.data as T, requestId: requestId && /^[0-9a-f]{32}$/.test(requestId) ? requestId : null } : { kind: "malformed" };
  }
  // DM-04: the session ended (401), and Today has no published briefing yet (404 no_briefing):
  // an honest empty state, never an estimate.
  if (response.status === 401) return { kind: "expired" };
  if (response.status === 404 && (result.error as { code?: unknown } | null | undefined)?.code === "no_briefing") return { kind: "empty" };
  if (response.status === 403) return { kind: "denied" };
  if (response.status === 409) return { kind: "mismatch" };
  if (response.status === 404 || response.status === 422) return { kind: "not_found" };
  return { kind: "unavailable" };
}

/** The preview build's source: same-origin /api/v1/preview/*, through the preview proxy. */
export function createPreviewSource(options: { baseUrl?: string; fetch?: typeof fetch } = {}): TodaySource {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? "",
    fetch: options.fetch ?? ((input: Request) => globalThis.fetch(input)),
  });
  const common = (signal: AbortSignal) => ({ signal, cache: "no-store" as const, headers: { accept: "application/json" } });
  return {
    outlets: (signal) => classify<OutletsView>(() => client.GET("/api/v1/preview/outlets", common(signal)), outletsSchema, signal),
    today: (outletId, signal) =>
      classify<TodayResponse>(() => client.GET("/api/v1/preview/today", { ...common(signal), params: { query: { outlet_id: outletId } } }), todaySchema, signal),
    evidence: (b, signal) =>
      classify<EvidenceResponse>(
        () => client.GET("/api/v1/preview/today/evidence", {
          ...common(signal),
          params: { query: { outlet_id: b.outletId, trading_date: b.tradingDate, snapshot_id: b.snapshotId, subject: b.subject } },
        }),
        evidenceSchema,
        signal,
      ),
  };
}
