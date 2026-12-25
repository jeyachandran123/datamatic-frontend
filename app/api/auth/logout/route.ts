/**
 * DM-04: sign out. Only this app's own pages may ask (Origin, and the session's CSRF token,
 * which the API checks). The API revokes the session; the cookie is cleared here. If the API
 * cannot be reached the cookie is still cleared, so the browser holds nothing usable, and the
 * answer says the server-side revocation did not complete (the session then ends at its idle
 * limit).
 */

import { type NextRequest, NextResponse } from "next/server";
import {
  CSRF_HEADER, PRIVATE_HEADERS, SESSION_HEADER, UNAVAILABLE_MESSAGE, callApi, carrySession, clearSessionCookie,
  fromOwnOrigin, identityError, sessionToken,
} from "@/lib/server/identity";

export const dynamic = "force-dynamic";

function signedOut(): NextResponse {
  const res = NextResponse.json({ status: "signed_out" }, { status: 200, headers: PRIVATE_HEADERS });
  clearSessionCookie(res);
  return res;
}

export async function POST(req: NextRequest) {
  if (!fromOwnOrigin(req)) return identityError(403, "csrf_failed", "This request could not be verified.");
  const token = sessionToken(req);
  if (!token) return signedOut();
  const csrf = req.headers.get(CSRF_HEADER) ?? "";
  const call = await callApi("auth/sign-out", {
    method: "POST",
    headers: { accept: "application/json", [SESSION_HEADER]: token, [CSRF_HEADER]: csrf.slice(0, 200) },
  });
  if (call.kind !== "ok") {
    const res = identityError(503, "sign_out_incomplete", UNAVAILABLE_MESSAGE);
    clearSessionCookie(res);
    return res;
  }
  const upstream = call.response;
  if (upstream.status === 200 || upstream.status === 401) return signedOut();
  if (upstream.status === 403) {
    // A forged or stale request: the session stays, and so does the cookie.
    const res = identityError(403, "csrf_failed", "This request could not be verified.");
    carrySession(upstream, res, true);
    return res;
  }
  const res = identityError(503, "sign_out_incomplete", UNAVAILABLE_MESSAGE);
  clearSessionCookie(res);
  return res;
}
