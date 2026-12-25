"use client";

/**
 * DM-04: the signed-in boundary. Nothing protected renders until the server confirms a session,
 * and everything protected goes as soon as it ends.
 *
 * - The session is re-checked with the server on focus, when the tab becomes visible, when the
 *   page comes back from the back/forward cache, when the network returns, when another tab
 *   says something changed, and when a response reports a different access version or a
 *   refusal. There is no timer: an unattended tab must be able to reach its idle limit.
 * - Access changed (grants moved, outlets removed): the protected view is remounted from
 *   nothing (open evidence, filters, the outlet in the URL and requests in flight all go) and
 *   a notice says why. The new scope comes only from the server.
 * - Session ended, signed out here or in another tab: the page is replaced by the sign-in page
 *   with a full navigation, so no figure, cache or pending request survives in memory.
 *
 * DM-04A, the privacy mask (rules in lib/auth/privacy-mask.ts):
 * - Masked at once, before anything else runs, when the browser goes offline, a check cannot
 *   reach Datamatic, or the page is about to be hidden, frozen or cached (visibilitychange to
 *   hidden, freeze, pagehide). A restored page (pageshow from the back/forward cache) starts
 *   masked. While masked, every element in <body> except the mask is display:none, so the page,
 *   open evidence (a portal), its accessible text and anything kept in the DOM are all covered.
 * - Revealed only by a check that started after the last mask, answered "signed in", while
 *   visible and online. A failed check keeps the mask. Access unchanged: the view comes back as it
 *   was, open evidence included. Access changed: the view is remounted from nothing before the
 *   mask lifts. Signed out: the page is left, still masked.
 *
 * DM-05: a setup session (a designated first administrator before the claim) holds no access
 * to anything but Setup: on any other page it is sent to /setup at once, and nothing else
 * renders for it. After the claim the same check finds a company session.
 */

import { EyeOff, Loader2, RefreshCw, ServerCrash } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { announce, checkSessionDetailed, listen, signOut as endSession, type Me, type SessionNotice } from "@/lib/auth/company-session";
import {
  afterCheck, masked, MASK_ATTRIBUTE, MASK_ELEMENT_ATTRIBUTE, MASK_TEXT, UNMASKED,
  type CheckResult, type MaskReason, type MaskState,
} from "@/lib/auth/privacy-mask";

import "./session-states.css";

export interface CompanySession {
  me: Me;
  /** Changes whenever access changed: key protected views on it so they start again. */
  generation: number;
  scopeChanged: boolean;
  dismissScopeChange: () => void;
  /** A response carried this access version (X-Datamatic-Access-Version). */
  observeAccessVersion: (version: number) => void;
  /** A response was refused (403): access may have changed. */
  observeRefusal: () => void;
  /** A response said the session has ended (401). */
  observeSessionEnded: () => void;
  signOut: () => void;
  signingOut: boolean;
  /** DM-05: ask the server again now (after the claim turned a setup session into a company one). */
  recheck: () => Promise<void>;
}

const Context = createContext<CompanySession | null>(null);

export function useCompanySession(): CompanySession {
  const value = useContext(Context);
  if (!value) throw new Error("useCompanySession outside CompanySessionBoundary");
  return value;
}

/** The session when inside the boundary, else null (the preview's shared shell has none). */
export function useOptionalCompanySession(): CompanySession | null {
  return useContext(Context);
}

/** DM-05: the only page a setup session may see. */
export const SETUP_PATH = "/setup";

type Phase = { kind: "checking" } | { kind: "ready"; me: Me } | { kind: "unavailable" } | { kind: "leaving" };

function currentReturnPath(): string {
  const { pathname, search } = window.location;
  return `${pathname}${search}`;
}

export function CompanySessionBoundary({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [generation, setGeneration] = useState(0);
  const [scopeChanged, setScopeChanged] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const meRef = useRef<Me | null>(null);
  const leaving = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const mask = useRef<MaskState>(UNMASKED);
  const focusBeforeMask = useRef<HTMLElement | null>(null);
  const [maskReason, setMaskReason] = useState<MaskReason | null>(null);
  const [reveals, setReveals] = useState(0);
  const [canPortal, setCanPortal] = useState(false);

  /** Puts the mask up (or changes its words). Synchronous: the page is covered on return. */
  const showMask = useCallback((next: MaskState, sync: boolean) => {
    const reason = next.reason;
    if (reason === null) return;
    if (mask.current.reason === null) {
      const active = document.activeElement;
      focusBeforeMask.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    mask.current = next;
    document.documentElement.setAttribute(MASK_ATTRIBUTE, reason);
    if (sync) flushSync(() => setMaskReason(reason));
    else setMaskReason(reason);
  }, []);

  /** A page event that may cut this browser off from what happens to access. */
  const maskFor = useCallback((reason: MaskReason, sync = false) => {
    // Before a session is confirmed nothing protected is on screen; after leaving, nothing will be.
    if (!meRef.current || leaving.current) return;
    showMask(masked(mask.current, reason), sync);
  }, [showMask]);

  /** Applies one finished check to the mask. */
  const settleMask = useCallback((startedEpoch: number, result: CheckResult) => {
    const decision = afterCheck(mask.current, startedEpoch, result, {
      visible: document.visibilityState === "visible",
      online: navigator.onLine,
    });
    if (decision.kind === "reveal") {
      mask.current = decision.state;
      setMaskReason(null);
      setReveals((n) => n + 1); // lifted after the commit, so a remounted view is in place first
      return;
    }
    if (decision.state.reason !== null) showMask(decision.state, false);
    if (decision.recheck) again.current = true;
  }, [showMask]);

  useLayoutEffect(() => {
    if (reveals === 0 || mask.current.reason !== null) return;
    document.documentElement.removeAttribute(MASK_ATTRIBUTE);
    const back = focusBeforeMask.current;
    focusBeforeMask.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, [reveals]);

  const leave = useCallback((target: string) => {
    if (leaving.current) return;
    leaving.current = true;
    meRef.current = null;
    setPhase({ kind: "leaving" });
    window.location.replace(target);
  }, []);

  const revalidate = useCallback((fromNotice = false): Promise<void> => {
    if (leaving.current) return Promise.resolve();
    if (inFlight.current) {
      // One check at a time; a request that arrives meanwhile gets exactly one more.
      again.current = true;
      return inFlight.current;
    }
    const run = (async () => {
      const startedEpoch = mask.current.epoch;
      const outcome = await checkSessionDetailed();
      if (leaving.current) return;
      const previous = meRef.current;
      if (outcome.kind === "signed_out") {
        if (previous) {
          if (!fromNotice) announce("session_ended");
          leave("/login?state=expired");
        } else {
          leave(`/login?next=${encodeURIComponent(currentReturnPath())}`);
        }
        return;
      }
      if (outcome.kind === "unavailable") {
        // An outage grants nothing and takes nothing: a confirmed session stays as it was,
        // and its views report the outage themselves. Without one, say so; never fall back.
        // DM-04A: an answer that never arrived means this browser is cut off: mask.
        if (!previous) setPhase({ kind: "unavailable" });
        else settleMask(startedEpoch, outcome.cause);
        return;
      }
      if (outcome.me.session_kind === "setup" && window.location.pathname !== SETUP_PATH) {
        // A setup session sees Setup only: leave before anything protected renders.
        leave(SETUP_PATH);
        return;
      }
      meRef.current = outcome.me;
      setPhase({ kind: "ready", me: outcome.me });
      if (previous && previous.access_version !== outcome.me.access_version) {
        // Forget the old scope's place: no outlet, filter or open evidence survives a transfer.
        window.history.replaceState(null, "", window.location.pathname);
        setGeneration((g) => g + 1);
        setScopeChanged(true);
        if (!fromNotice) announce("access_changed");
      }
      if (previous) settleMask(startedEpoch, "ok");
    })().finally(() => {
      inFlight.current = null;
      if (again.current) {
        again.current = false;
        void revalidate(fromNotice);
      }
    });
    inFlight.current = run;
    return run;
  }, [leave, settleMask]);

  useEffect(() => {
    setCanPortal(true);
    void revalidate();
    const onVisible = () => {
      if (document.visibilityState === "hidden") maskFor("hidden", true);
      else void revalidate();
    };
    const onFocus = () => void revalidate();
    const onPageHide = () => maskFor("hidden", true);
    const onFreeze = () => maskFor("suspended", true);
    const onResume = () => void revalidate();
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Restored from the back/forward cache: cover it, drop what was on screen, then ask again.
      maskFor("restored");
      setGeneration((g) => g + 1);
      void revalidate();
    };
    const onOffline = () => maskFor("offline");
    const onOnline = () => void revalidate();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("freeze", onFreeze);
    document.addEventListener("resume", onResume);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    const stop = listen((notice: SessionNotice) => {
      if (notice === "signed_out") leave("/login?state=signed_out");
      else void revalidate(true);
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("freeze", onFreeze);
      document.removeEventListener("resume", onResume);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      stop();
      if (!leaving.current) document.documentElement.removeAttribute(MASK_ATTRIBUTE);
    };
  }, [revalidate, leave, maskFor]);

  const observeAccessVersion = useCallback((version: number) => {
    if (meRef.current && meRef.current.access_version !== version) void revalidate();
  }, [revalidate]);
  const observeRefusal = useCallback(() => void revalidate(), [revalidate]);
  const observeSessionEnded = useCallback(() => {
    if (leaving.current) return;
    announce("session_ended");
    leave("/login?state=expired");
  }, [leave]);

  const signOut = useCallback(() => {
    const me = meRef.current;
    if (!me || signingOut) return;
    setSigningOut(true);
    void endSession(me.csrf_token).then(() => {
      // Whatever the server said, this browser no longer holds the session (the cookie is
      // cleared by the sign-out route even when the API could not be reached).
      announce("signed_out");
      leave("/login?state=signed_out");
    });
  }, [leave, signingOut]);

  const me = phase.kind === "ready" ? phase.me : null;
  const value = useMemo<CompanySession | null>(() => (me ? {
    me, generation, scopeChanged,
    dismissScopeChange: () => setScopeChanged(false),
    observeAccessVersion, observeRefusal, observeSessionEnded, signOut, signingOut,
    recheck: () => revalidate(),
  } : null), [me, generation, scopeChanged, observeAccessVersion, observeRefusal, observeSessionEnded, signOut, signingOut, revalidate]);

  const privacyMask = canPortal
    ? createPortal(<PrivacyMask reason={maskReason} onRetry={() => void revalidate()} />, document.body)
    : null;
  if (phase.kind === "unavailable") return <>{privacyMask}<SessionUnavailable onRetry={() => { setPhase({ kind: "checking" }); void revalidate(); }} /></>;
  if (!value) return <>{privacyMask}<SessionCheck /></>;
  return <>{privacyMask}<Context.Provider value={value}>{children}</Context.Provider></>;
}

/**
 * DM-04A: the one thing on screen while masked. A direct child of <body>, so it stays visible
 * when everything else (open evidence included) is hidden. aria-live keeps it out of the
 * dialog's aria-hidden sweep. Its words are fixed: nothing about the account or the figures.
 */
export function PrivacyMask({ reason, onRetry }: { reason: MaskReason | null; onRetry: () => void }) {
  const text = reason ? MASK_TEXT[reason] : null;
  return (
    <div {...{ [MASK_ELEMENT_ATTRIBUTE]: "" }} className="dm-privacy-mask" aria-live="polite" data-testid="privacy-mask">
      {text && (
        <div className="dm-session-card" data-mask-reason={reason ?? undefined}>
          <EyeOff className="dm-session-icon size-6" aria-hidden="true" />
          <h1>{text.title}</h1>
          <p>{text.body}</p>
          <button type="button" onClick={onRetry} className="dm-session-retry" data-testid="privacy-mask-retry">
            <RefreshCw className="size-4" aria-hidden="true" /> Check again
          </button>
        </div>
      )}
    </div>
  );
}

/** Shown while a protected page confirms the session. Contains nothing protected. */
export function SessionCheck() {
  return (
    <div className="dm-session-state">
      <div role="status" aria-label="Checking your session" className="dm-session-wait">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Checking your session…
      </div>
    </div>
  );
}

/** The session could not be confirmed because Datamatic is unreachable. Nothing protected shows. */
export function SessionUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="dm-session-state">
      <div role="alert" className="dm-session-card" data-testid="session-unavailable">
        <ServerCrash className="dm-session-icon size-6" aria-hidden="true" />
        <h1>Datamatic is temporarily unavailable</h1>
        <p>Your session couldn&apos;t be checked, so nothing is shown. Try again shortly.</p>
        <button type="button" onClick={onRetry} className="dm-session-retry">
          <RefreshCw className="size-4" aria-hidden="true" /> Try again
        </button>
      </div>
    </div>
  );
}
