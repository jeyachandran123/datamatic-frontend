"use client";

import { useCompanySession } from "@/components/auth/company-session";
import { SetupWizard } from "./setup-wizard";

/**
 * A new access generation (a claim, a grant changed, a transfer) remounts Setup from nothing:
 * no draft, filter or open panel from the previous access survives it.
 */
export function SignedInSetup() {
  const { generation } = useCompanySession();
  return <SetupWizard key={generation} />;
}
