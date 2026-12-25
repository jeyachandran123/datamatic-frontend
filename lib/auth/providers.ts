/**
 * Which external sign-in providers this build may offer.
 *
 * A provider appears only when it is listed in NEXT_PUBLIC_DATAMATIC_SIGN_IN_PROVIDERS
 * and its own required Datamatic configuration is present:
 *   google    → the three NEXT_PUBLIC_DATAMATIC_FIREBASE_* values
 *   microsoft → the same, plus NEXT_PUBLIC_DATAMATIC_MICROSOFT_TENANT (no "any account" fallback)
 * Anything missing hides that provider alone; nothing is initialised for a hidden one.
 * Email and password sign-in does not depend on this and is always offered.
 */

export type SignInProviderId = "google" | "microsoft";

export interface SignInProviderEnv {
  providers?: string;
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  microsoftTenant?: string;
}

/** Literal references, so Next.js inlines them at build time. */
export function readSignInProviderEnv(): SignInProviderEnv {
  return {
    providers: process.env.NEXT_PUBLIC_DATAMATIC_SIGN_IN_PROVIDERS,
    apiKey: process.env.NEXT_PUBLIC_DATAMATIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_DATAMATIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_DATAMATIC_FIREBASE_PROJECT_ID,
    microsoftTenant: process.env.NEXT_PUBLIC_DATAMATIC_MICROSOFT_TENANT,
  };
}

const present = (v: string | undefined) => Boolean(v && v.trim());

export function availableSignInProviders(env: SignInProviderEnv = readSignInProviderEnv()): SignInProviderId[] {
  const listed = new Set(
    (env.providers ?? "").split(",").map((p) => p.trim().toLowerCase()).filter(Boolean),
  );
  const firebaseReady = present(env.apiKey) && present(env.authDomain) && present(env.projectId);
  const out: SignInProviderId[] = [];
  if (listed.has("google") && firebaseReady) out.push("google");
  if (listed.has("microsoft") && firebaseReady && present(env.microsoftTenant)) out.push("microsoft");
  return out;
}
