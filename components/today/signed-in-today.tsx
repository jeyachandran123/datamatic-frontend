"use client";

import { useMemo } from "react";
import { useCompanySession } from "@/components/auth/company-session";
import { ScopeChangedNotice } from "@/components/today/states";
import { TodayView } from "@/components/today/today-view";
import { createSignedInSource } from "@/lib/today/signed-in-source";
import { setupEligible } from "@/lib/setup/model";
import { workflowEligible } from "@/lib/workflows/model";

/**
 * DM-04: Today for the signed-in employee. A new access generation (grants changed, or the
 * page came back from the back/forward cache) remounts the view: its controller, figures,
 * open evidence and requests in flight are dropped and it starts again from the server.
 * The source itself holds nothing between calls.
 */
export function SignedInToday() {
  const session = useCompanySession();
  const { generation, observeAccessVersion, observeRefusal, observeSessionEnded } = session;
  const source = useMemo(
    () => createSignedInSource({ accessVersion: observeAccessVersion, refused: observeRefusal, ended: observeSessionEnded }),
    [observeAccessVersion, observeRefusal, observeSessionEnded],
  );
  return (
    <TodayView
      key={generation}
      source={source}
      signOut={{ onSignOut: session.signOut, signingOut: session.signingOut }}
      notice={session.scopeChanged ? <ScopeChangedNotice onDismiss={session.dismissScopeChange} /> : null}
      setup={setupEligible(session.me.capabilities)}
      workflows={workflowEligible(session.me.capabilities)}
    />
  );
}
