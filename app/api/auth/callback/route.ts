/**
 * DM-04: the issuer's return trip (the exact redirect URI registered for this app).
 *
 * The state and code go to the Datamatic API with this browser's sign-in binding. The API
 * checks the one-time state, exchanges the code itself (PKCE), verifies the ID token and its
 * second-factor assurance, and binds the verified issuer and subject to an active,
 * pre-provisioned employee. Only then does it issue a session, which becomes the host-only
 * cookie here. The binding cookie goes in every case, so the callback cannot be replayed.
 * Nothing from the query string is echoed into a page, a redirect or a log line.
 */

import { type NextRequest, NextResponse } from "next/server";
import { SIGN_IN_COOKIE } from "@/lib/server/session-config";
import { PRIVATE_HEADERS, TOKEN, backToSignIn, callApi, safeReturnPath, setSessionCookie } from "@/lib/server/identity";

export const dynamic = "force-dynamic";

/** Error codes the API's callback answers with, each a state word the sign-in page explains. */
const KNOWN = new Set(["callback_invalid", "sign_in_cancelled", "mfa_required", "not_authorised", "issuer_unavailable"]);

function param(req: NextRequest, name: string, max: number): string | null {
  const values = req.nextUrl.searchParams.getAll(name);
  if (values.length !== 1) return null;
  const value = values[0]!;
  return value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value) ? value : null;
}

function finish(res: NextResponse): NextResponse {
  res.cookies.set(SIGN_IN_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  // The code is in this request's URL: the next page must never pass it on as a referrer.
  res.headers.set("referrer-policy", "no-referrer");
  return res;
}

export async function GET(req: NextRequest) {
  const binding = req.cookies.get(SIGN_IN_COOKIE)?.value ?? "";
  const state = param(req, "state", 100);
  const code = param(req, "code", 2000);
  const error = param(req, "error", 100);
  if (!TOKEN.test(binding) || !state || (!code && !error)) return finish(backToSignIn("callback_invalid"));

  const call = await callApi("auth/callback", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ binding, state, code, error: code ? null : error }),
  });
  if (call.kind !== "ok") return finish(backToSignIn("unavailable"));
  const { response } = call;
  const body = (await response.json().catch(() => null)) as { session_token?: unknown; return_path?: unknown; code?: unknown } | null;
  if (response.status === 200) {
    const token = typeof body?.session_token === "string" ? body.session_token : "";
    if (!TOKEN.test(token)) return finish(backToSignIn("unavailable"));
    const res = new NextResponse(null, { status: 303, headers: { ...PRIVATE_HEADERS, location: safeReturnPath(body?.return_path) } });
    setSessionCookie(res, token);
    return finish(res);
  }
  const refused = typeof body?.code === "string" && KNOWN.has(body.code) ? body.code : "unavailable";
  return finish(backToSignIn(refused));
}
