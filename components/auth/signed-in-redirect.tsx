"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { checkSession } from "@/lib/auth/company-session";

/**
 * Sends someone already signed in from the sign-in page to Today.
 *
 * A session cookie existing does not prove the session is alive, so the server is asked
 * (DM-04: /api/auth/session), not trusted by a server redirect: a protected page sends an
 * ended session back to /login, and with the backend down a cookie-only redirect would bounce
 * between the two forever. Any failure here simply shows the sign-in page.
 */
export function SignedInRedirect({
  mayHaveSession,
  children,
}: {
  /** A session cookie exists. Without one the page shows at once, with no check. */
  mayHaveSession: boolean;
  children: ReactNode;
}) {
  const [checking, setChecking] = useState(mayHaveSession);
  const router = useRouter();

  useEffect(() => {
    if (!mayHaveSession) return;
    let cancelled = false;
    void checkSession().then((outcome) => {
      if (cancelled) return;
      if (outcome.kind === "ok") router.replace("/today");
      else setChecking(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!checking) return <>{children}</>;
  return (
    <div className="flex justify-center py-16" role="status" aria-label="Checking your session">
      <Loader2 className="size-5 animate-spin" style={{ color: "var(--dm-ink-subtle)" }} />
    </div>
  );
}
