import { cookies } from "next/headers";
import { HealthCheckModeProvider } from "@/components/auth/health-check-mode";
import { SignedInRedirect } from "@/components/auth/signed-in-redirect";
import { DatamaticGlyph } from "@/components/brand/brand-mark";
import { ThemeToggle } from "@/components/today/theme-toggle";
import { BRAND } from "@/lib/brand";
import { SESSION_COOKIE, healthCheckMode } from "@/lib/server/session-config";
import "@/components/auth/sign-in.css";

/**
 * The sign-in frame (DM-04): the product on the left in Today's navigation colour, company
 * sign-in on the right, in DM-03's tokens for both themes. The copy describes only what
 * ships. Below `lg` the story folds away and the form stands alone with the brand above it.
 */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const mayHaveSession = (await cookies()).has(SESSION_COOKIE);
  // Server configuration, read per request: liveness (standalone) or readiness (data mode).
  const healthMode = healthCheckMode();

  return (
    <div className="dm-signin dm-root">
      <section className="dm-signin-story" aria-label={BRAND.name}>
        <p className="dm-signin-mark">
          <span className="dm-signin-tile"><DatamaticGlyph size={18} /></span>
          {BRAND.name}
        </p>
        <div>
          <h2 className="dm-signin-headline">{BRAND.description}</h2>
          <p className="dm-signin-lede">Sign in with your company account. Datamatic shows only the outlets and records your access includes.</p>
        </div>
        <p className="dm-signin-foot">For internal use only</p>
      </section>

      <section className="dm-signin-panel">
        <div className="dm-signin-tools">
          <span className="dm-signin-tools-brand"><DatamaticGlyph size={18} /> {BRAND.name}</span>
          <ThemeToggle />
        </div>
        <div className="dm-signin-body">
          <HealthCheckModeProvider mode={healthMode}>
            <SignedInRedirect mayHaveSession={mayHaveSession}>{children}</SignedInRedirect>
          </HealthCheckModeProvider>
        </div>
        <p className="dm-signin-fine lg:hidden">For internal use only</p>
      </section>
    </div>
  );
}
