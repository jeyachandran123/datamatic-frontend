"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, LogIn, ShieldCheck } from "lucide-react";
import { ConnectionCheck } from "@/components/auth/connection-check";
import { SIGN_IN_STATES, signInState, type SignInState } from "@/lib/auth/company-session";
import { RETURN_PATH } from "@/lib/auth/return-path";

/**
 * DM-04: company sign-in. One action: continue to the company sign-in page, where the
 * employee enters their password and a code from their authenticator. There is no password
 * field here, no account creation, no provider picker and no way to choose who to be: the
 * company issuer verifies the person, and the Datamatic API decides whether that person is
 * an active, pre-provisioned employee.
 *
 * The form posts to /api/auth/login (same-origin, checked), which sends the browser on to the
 * issuer. `?state=` explains why this page is showing, in fixed words; `?next=` is a local
 * Today or Setup address to return to (lib/auth/return-path), which the server checks again.
 */

const ICONS = { good: CheckCircle2, info: Info, bad: AlertCircle } as const;

export default function LoginPage() {
  const [state, setState] = useState<SignInState | null>(null);
  const [next, setNext] = useState("/today");
  const [handoff, setHandoff] = useState(false);
  const sent = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setState(signInState(params.get("state")));
    const candidate = params.get("next");
    if (candidate && RETURN_PATH.test(candidate)) setNext(candidate);
    // Back from the issuer without finishing: the page is live again.
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) { sent.current = false; setHandoff(false); }
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    // One sign-in at a time, even if a second click or Enter lands before the page leaves.
    if (sent.current) { event.preventDefault(); return; }
    sent.current = true;
    setHandoff(true);
  }

  const notice = state ? SIGN_IN_STATES[state] : null;
  const Icon = notice ? ICONS[notice.tone] : null;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="dm-signin-title">Sign in to Datamatic</h1>
        <p className="dm-signin-sub">Use your company account. You&apos;ll confirm it&apos;s you with your authenticator app.</p>
      </div>

      {notice && Icon && !handoff && (
        <p role={notice.tone === "bad" ? "alert" : "status"} className={`dm-signin-notice dm-signin-notice-${notice.tone}`} data-testid={`signin-state-${state}`}>
          <Icon className="size-4" aria-hidden="true" />
          <span>{notice.text}</span>
        </p>
      )}

      <form method="post" action="/api/auth/login" onSubmit={onSubmit} aria-busy={handoff}>
        <input type="hidden" name="return_path" value={next} />
        <button type="submit" className="dm-signin-primary" aria-disabled={handoff} data-testid="company-sign-in">
          {handoff ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <LogIn className="size-4" aria-hidden="true" />}
          {handoff ? "Opening company sign-in…" : "Continue with company sign-in"}
        </button>
      </form>

      {handoff ? (
        <p className="dm-signin-handoff" role="status" data-testid="mfa-handoff">
          <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
          <span>You&apos;re going to your company sign-in. Enter your password, then the 6-digit code from your authenticator app.</span>
        </p>
      ) : (
        <ol className="dm-signin-steps" aria-label="How sign-in works">
          <li><span className="dm-signin-step-n" aria-hidden="true">1</span><span>Sign in with your company account.</span></li>
          <li><span className="dm-signin-step-n" aria-hidden="true">2</span><span>Enter the code from your authenticator app. A sign-in without it isn&apos;t accepted.</span></li>
          <li><span className="dm-signin-step-n" aria-hidden="true">3</span><span>Datamatic opens Today with the outlets your access includes.</span></li>
        </ol>
      )}

      <p className="dm-signin-fine">Accounts and access are set up by your administrator.</p>

      <div className="dm-signin-check">
        <ConnectionCheck />
      </div>
    </div>
  );
}
