"use client";

import type { ReactNode } from "react";
import { CompanySessionBoundary } from "@/components/auth/company-session";

/**
 * Every page in this group is protected: nothing renders without a session the server has
 * confirmed (DM-04 company sign-in), and everything goes when it ends. The pages bring their
 * own frame (Today's rail and top bar, with sign-out).
 */
export default function ProtectedLayout({ children }: { children: ReactNode }) {
  return <CompanySessionBoundary>{children}</CompanySessionBoundary>;
}
