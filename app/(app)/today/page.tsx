import type { Metadata } from "next";
import { Suspense } from "react";
import { SignedInToday } from "@/components/today/signed-in-today";

export const metadata: Metadata = { title: "Today" };

/**
 * Datamatic's signed-in landing page (DM-04). Everything on it comes from the Datamatic API
 * for the signed-in employee, through the employee's grants and row-level security. The page
 * itself holds no data: it renders inside the protected layout, which shows nothing until
 * the server confirms the session.
 */
export default function TodayPage() {
  return (
    <Suspense fallback={null}>
      <SignedInToday />
    </Suspense>
  );
}
