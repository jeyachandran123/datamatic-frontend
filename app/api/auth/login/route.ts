/**
 * DM-04: start company sign-in. The sign-in page posts its form here; this asks the Datamatic
 * API for an authorization request (code flow, PKCE S256, one-time state and nonce, all held
 * by the API), binds it to this browser with a short-lived host-only cookie and sends the
 * browser to the company issuer. No credential, code or issuer token passes through here.
 */

import { type NextRequest, NextResponse } from "next/server";
import { SIGN_IN_COOKIE, SIGN_IN_COOKIE_SECONDS } from "@/lib/server/session-config";
import { PRIVATE_HEADERS, TOKEN, backToSignIn, callApi, fromOwnOrigin, identityError, safeReturnPath } from "@/lib/server/identity";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!fromOwnOrigin(req)) return identityError(403, "csrf_failed", "This request could not be verified.");
  let returnPath = "/today";
  try {
    const form = await req.formData();
    returnPath = safeReturnPath(form.get("return_path"));
  } catch {
    returnPath = "/today";
  }
  const call = await callApi("auth/sign-in", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ return_path: returnPath }),
  });
  if (call.kind !== "ok" || call.response.status !== 200) return backToSignIn("unavailable");
  const body = (await call.response.json().catch(() => null)) as { authorization_url?: unknown; binding?: unknown } | null;
  const url = typeof body?.authorization_url === "string" ? body.authorization_url : "";
  const binding = typeof body?.binding === "string" ? body.binding : "";
  let target: URL | null = null;
  try {
    target = new URL(url);
  } catch {
    target = null;
  }
  // Only an https issuer, and only a well-formed binding: anything else is an outage, not a redirect.
  if (!target || target.protocol !== "https:" || !TOKEN.test(binding)) return backToSignIn("unavailable");
  const res = new NextResponse(null, { status: 303, headers: { ...PRIVATE_HEADERS, location: target.toString(), "referrer-policy": "no-referrer" } });
  // Lax, not Strict: the issuer sends the browser back here with a top-level navigation.
  res.cookies.set(SIGN_IN_COOKIE, binding, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SIGN_IN_COOKIE_SECONDS });
  return res;
}
