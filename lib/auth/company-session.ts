/**
 * DM-04: the company session as page scripts see it. Client-side, no credentials.
 *
 * The session token lives only in a Secure, HttpOnly, host-only cookie that page scripts cannot
 * read. This module asks the same-origin /api/auth/session who is signed in (bounded by a
 * deadline), signs out with the session's CSRF token, and tells this browser's other Datamatic
 * tabs when the session ends or access changes, so each one re-checks with the server rather
 * than trusting a message. Nothing here is persisted: no storage key, no cache entry.
 */

import { z } from "zod";
import type { components } from "@/lib/api/generated/datamatic-api";

export type Me = components["schemas"]["MeResponse"];

const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const label = z.string().min(1).max(200);
export const meSchema = z.object({
  employee: z.object({ display_name: label, role_label: label }),
  capabilities: z.array(z.string().max(100)),
  scopes: z.array(z.object({ capability: z.string().max(100), scope_kind: z.string().max(40), scope_key: z.string().max(80), scope_name: z.string().max(200) })),
  outlets: z.array(z.object({ outlet_id: identifier, name: label, market: label, timezone: label, currency: z.string().regex(/^[A-Z]{3}$/) })),
  access_version: z.number().int(),
  csrf_token: z.string().min(16).max(200),
  session: z.object({ idle_expires_at: z.string().datetime({ offset: true }), absolute_expires_at: z.string().datetime({ offset: true }) }),
  // DM-05: "setup" is a designated first administrator before the claim: setup only, no data.
  session_kind: z.enum(["company", "setup"]),
});

/** Compiles only while the schema accepts nothing the contract's type does not. */
type Assignable<Accepted extends Contract, Contract> = [Accepted, Contract];
export type CheckedMe = Assignable<z.infer<typeof meSchema>, Me>;

export type SessionOutcome =
  | { kind: "ok"; me: Me }
  | { kind: "signed_out" }
  | { kind: "unavailable" };

export const SESSION_CHECK_TIMEOUT_MS = 8_000;

/**
 * One bounded check. A refusal (401) means signed out; anything else that is not a valid
 * answer (outage, timeout, malformed body) is "unavailable", never "signed in".
 */
export async function checkSession(fetcher: typeof fetch = (i, init) => globalThis.fetch(i, init)): Promise<SessionOutcome> {
  const outcome = await checkSessionDetailed(fetcher);
  return outcome.kind === "unavailable" ? { kind: "unavailable" } : outcome;
}

/**
 * DM-04A: the same check, saying why it was unavailable. "network": no answer reached this
 * browser (offline, connection refused, timed out), so it is cut off and the screen is masked.
 * "server": an answer came that was not a session (an outage or a malformed body).
 */
export type DetailedSessionOutcome =
  | { kind: "ok"; me: Me }
  | { kind: "signed_out" }
  | { kind: "unavailable"; cause: "network" | "server" };

export async function checkSessionDetailed(fetcher: typeof fetch = (i, init) => globalThis.fetch(i, init)): Promise<DetailedSessionOutcome> {
  let response: Response;
  try {
    response = await fetcher("/api/auth/session", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS),
    });
  } catch {
    return { kind: "unavailable", cause: "network" };
  }
  if (response.status === 401) return { kind: "signed_out" };
  if (response.status !== 200) return { kind: "unavailable", cause: "server" };
  const parsed = meSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? { kind: "ok", me: parsed.data } : { kind: "unavailable", cause: "server" };
}

/** Ends the session on the server. Never retried automatically: a write is not replayed. */
export async function signOut(csrf: string, fetcher: typeof fetch = (i, init) => globalThis.fetch(i, init)): Promise<"signed_out" | "incomplete"> {
  try {
    const res = await fetcher("/api/auth/logout", {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json", "x-datamatic-csrf": csrf },
      signal: AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS),
    });
    return res.status === 200 ? "signed_out" : "incomplete";
  } catch {
    return "incomplete";
  }
}

/** What one tab tells the others. A hint to re-check with the server, never a grant. */
export type SessionNotice = "signed_out" | "session_ended" | "access_changed";
const CHANNEL = "datamatic-session";
const NOTICES: ReadonlySet<string> = new Set(["signed_out", "session_ended", "access_changed"]);

export function announce(notice: SessionNotice): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({ notice });
  channel.close();
}

export function listen(onNotice: (notice: SessionNotice) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent) => {
    const notice = (event.data as { notice?: unknown } | null)?.notice;
    if (typeof notice === "string" && NOTICES.has(notice)) onNotice(notice as SessionNotice);
  };
  return () => channel.close();
}

/** Why the sign-in page is shown. Fixed words only; anything else shows no notice. */
export const SIGN_IN_STATES = {
  signed_out: { tone: "good", text: "You've signed out of Datamatic." },
  expired: { tone: "info", text: "Your session has ended. Sign in again to continue." },
  mfa_required: { tone: "bad", text: "Your company sign-in didn't include the verification step. Sign in again and enter the code from your authenticator." },
  not_authorised: { tone: "bad", text: "Your company account isn't set up for Datamatic. Contact your administrator." },
  callback_invalid: { tone: "bad", text: "That sign-in link has expired or was already used. Sign in again." },
  sign_in_cancelled: { tone: "info", text: "Sign-in was cancelled." },
  issuer_unavailable: { tone: "bad", text: "Company sign-in is temporarily unavailable. Try again shortly." },
  unavailable: { tone: "bad", text: "Datamatic is temporarily unavailable. Try again shortly." },
} as const;

export type SignInState = keyof typeof SIGN_IN_STATES;

export function signInState(value: string | null): SignInState | null {
  return value && Object.prototype.hasOwnProperty.call(SIGN_IN_STATES, value) ? (value as SignInState) : null;
}
