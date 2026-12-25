import { ApiError } from "@/types/api";

/**
 * What a failed sign-in tells the person. Fixed sentences only: upstream text,
 * stack traces and internal addresses are never shown, whatever the server sent.
 */
export const SIGN_IN_MESSAGES = {
  invalid_credentials: "Incorrect email or password.",
  unavailable: "Sign-in is temporarily unavailable. Please try again.",
  not_configured: "Sign-in isn't set up correctly yet. Contact your administrator.",
  rate_limited: "Too many sign-in attempts. Wait a minute, then try again.",
  rejected: "Datamatic couldn't sign you in with that account.",
} as const;

export type SignInFailure = keyof typeof SIGN_IN_MESSAGES;

/** Codes the backend proxy (app/api/backend/[...path]) puts in an error's `detail`. */
export const PROXY_NOT_CONFIGURED = "proxy_not_configured";
export const UPSTREAM_UNAVAILABLE = "upstream_unavailable";

/**
 * `method` decides what a 401 means: a wrong password, or a provider account
 * the backend would not accept.
 */
export function classifySignInFailure(error: unknown, method: "password" | "provider"): SignInFailure {
  if (error instanceof ApiError) {
    if (error.detail === PROXY_NOT_CONFIGURED) return "not_configured";
    if (error.status === 401) return method === "password" ? "invalid_credentials" : "rejected";
    if (error.status === 429) return "rate_limited";
    // DM-01: an API without a sign-in endpoint (404) cannot sign anyone in: that is an outage, not a refusal.
    if (error.status === 404) return "unavailable";
    if (error.status >= 500 || error.status === 0) return "unavailable";
    return "rejected";
  }
  // fetch() itself failed: the Datamatic server could not be reached at all.
  return "unavailable";
}

export function signInMessage(error: unknown, method: "password" | "provider"): string {
  return SIGN_IN_MESSAGES[classifySignInFailure(error, method)];
}
