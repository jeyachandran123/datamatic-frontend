"use client";

import { useCompanySession } from "@/components/auth/company-session";
import { WorkflowHealthView } from "./workflow-health";

/**
 * A new access generation (a grant ended, a transfer, a page restored from the back/forward
 * cache) remounts the page from nothing: no list, open message or draft reason survives it.
 */
export function SignedInWorkflows() {
  const { generation } = useCompanySession();
  return <WorkflowHealthView key={generation} />;
}
