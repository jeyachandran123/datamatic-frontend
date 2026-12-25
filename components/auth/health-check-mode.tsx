"use client";

import { createContext, useContext } from "react";
import type { HealthCheckMode } from "@/lib/api/health";

/**
 * The health answer the Check connection action reports, chosen by server configuration
 * (DATAMATIC_HEALTH_CHECK, read in the auth layout) and handed down here. The default is
 * liveness, which needs no data dependency.
 */
const HealthCheckModeContext = createContext<HealthCheckMode>("live");

export function HealthCheckModeProvider({ mode, children }: { mode: HealthCheckMode; children: React.ReactNode }) {
  return <HealthCheckModeContext.Provider value={mode}>{children}</HealthCheckModeContext.Provider>;
}

export function useHealthCheckMode(): HealthCheckMode {
  return useContext(HealthCheckModeContext);
}
