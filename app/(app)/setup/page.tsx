import type { Metadata } from "next";
import { Suspense } from "react";
import { SignedInSetup } from "@/components/setup/signed-in-setup";

export const metadata: Metadata = { title: "Setup" };

/**
 * DM-05: Setup, for the people whose access includes part of it, and the one-time claim for
 * a designated first administrator. It renders inside the protected layout, which shows
 * nothing until the server confirms the session; Today stays the home page.
 */
export default function SetupPage() {
  return (
    <Suspense fallback={null}>
      <SignedInSetup />
    </Suspense>
  );
}
