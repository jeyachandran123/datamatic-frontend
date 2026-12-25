"use client";

/**
 * Today's place lives in the URL (DM-03): ?outlet=…&owner=…&evidence=…, so a reload, a
 * shared link or Back returns to exactly the same view. Only these three keys are read.
 * Values are never trusted: the outlet is checked by the API, the owner against the owners
 * of the reply on screen and the evidence subject against the figures on screen.
 */

import { useSearchParams } from "next/navigation";

export interface TodayUrl {
  outlet: string | null;
  owner: string | null;
  evidence: string | null;
}

const SAFE = /^[a-z0-9][a-z0-9:_-]{0,80}$/;
const clean = (value: string | null) => (value && SAFE.test(value) ? value : null);

export function useTodayUrl(): TodayUrl {
  const params = useSearchParams();
  return { outlet: clean(params.get("outlet")), owner: clean(params.get("owner")), evidence: clean(params.get("evidence")) };
}

/** Next.js keeps useSearchParams in step with history.pushState / replaceState. */
export function updateTodayUrl(changes: Partial<Record<keyof TodayUrl, string | null>>, mode: "push" | "replace"): void {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (mode === "push") window.history.pushState(null, "", next);
  else window.history.replaceState(null, "", next);
}
