/**
 * DM-04: who is signed in, for this app's own pages. Proxies the API's /me with the session
 * cookie: safe identity details, effective capabilities, permitted scopes and outlets, the
 * access version and this session's CSRF token. A rotated token becomes the new cookie here
 * and is never shown to page scripts; an ended session clears the cookie.
 *
 * DM-01's refresh-token cookie and its POST/DELETE handlers are gone: page scripts never held a
 * session credential, and now no route hands one back either.
 */

import { type NextRequest, NextResponse } from "next/server";
import { CSRF_HEADER, SESSION_HEADER, UNAVAILABLE_MESSAGE, callApi, carrySession, identityError, sessionToken } from "@/lib/server/identity";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = sessionToken(req);
  if (!token) return identityError(401, "no_session", "You are not signed in.");
  const call = await callApi("me", { method: "GET", headers: { accept: "application/json", [SESSION_HEADER]: token } });
  if (call.kind !== "ok") return identityError(call.kind === "unreachable" && call.timeout ? 504 : 503, "unavailable", UNAVAILABLE_MESSAGE);
  const upstream = call.response;
  let res: NextResponse;
  if (upstream.status === 200) {
    res = new NextResponse(await upstream.arrayBuffer(), { status: 200, headers: { "content-type": "application/json" } });
  } else if (upstream.status === 401) {
    res = identityError(401, "session_ended", "Your session has ended. Sign in again.");
  } else {
    res = identityError(503, "unavailable", UNAVAILABLE_MESSAGE);
  }
  carrySession(upstream, res, true);
  res.headers.delete(CSRF_HEADER);
  return res;
}
