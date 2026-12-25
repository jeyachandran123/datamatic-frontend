import type { Metadata } from "next";
import { Suspense } from "react";
import { SignedInWorkflows } from "@/components/workflows/signed-in-workflows";

export const metadata: Metadata = { title: "Workflow health" };

/**
 * DM-05A: Workflow health, under Connections, for people whose access includes observing
 * workflows. It renders inside the protected layout, which shows nothing until the server
 * confirms the session. It reads Datamatic's own records, so it works while the workflow
 * engine is stopped, and says that it is.
 */
export default function WorkflowHealthPage() {
  return (
    <Suspense fallback={null}>
      <SignedInWorkflows />
    </Suspense>
  );
}
