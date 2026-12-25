"use client";

/**
 * DM-05: Setup. A guided, resumable wizard (Organisation, People and access, Source mappings,
 * Connections, Review) for the people whose access includes part of it, and the one-time
 * claim for a designated first administrator.
 *
 * Everything shown comes from the API for the signed-in person; every change is an explicit
 * save the API confirms. Progress lives on the server, so setup resumes after a sign-in,
 * reload or restart. The step is in the URL; drafts, filters and focus are kept through a
 * failed save and a retry, and dropped when access changes (the page remounts from nothing).
 */

import "@/components/today/today.css";
import "./setup.css";
import { CalendarDays, ChevronLeft, ChevronRight, LogOut, Loader2, Waypoints } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DatamaticGlyph } from "@/components/brand/brand-mark";
import { useCompanySession } from "@/components/auth/company-session";
import { ThemeToggle } from "@/components/today/theme-toggle";
import { BRAND } from "@/lib/brand";
import { createSetupClient, settle, timeout, type Schemas } from "@/lib/setup/api";
import { STEPS, STEP_STATES, setupEligible, stepFromSearch, stepHref, type StepId } from "@/lib/setup/model";
import { WORKFLOW_HEALTH_PATH, workflowEligible } from "@/lib/workflows/model";
import { Loading, Outcome, Recovered, StateBadge, useResource } from "./common";
import { ClaimStep } from "./claim-step";
import { OrganisationStep } from "./organisation-step";
import { PeopleStep } from "./people-step";
import { MappingsStep } from "./mappings-step";
import { ConnectionsStep } from "./connections-step";
import { ReviewList } from "./review-step";

export interface StepProps {
  client: ReturnType<typeof createSetupClient>;
  status: Schemas["SetupStatus"];
  refreshStatus: () => void;
  focusTarget: string | null;
  goTo: (step: StepId, target?: string | null) => void;
}

function useStep(): [StepId, (step: StepId) => void] {
  const [step, setStep] = useState<StepId>(() => (typeof window === "undefined" ? "organisation" : stepFromSearch(window.location.search)));
  useEffect(() => {
    const onPop = () => setStep(stepFromSearch(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((next: StepId) => {
    setStep(next);
    if (stepFromSearch(window.location.search) !== next || !window.location.search) window.history.pushState(null, "", stepHref(next));
  }, []);
  return [step, go];
}

export function SetupWizard() {
  const session = useCompanySession();
  const { me } = session;
  const client = useMemo(
    () => createSetupClient(
      { accessVersion: session.observeAccessVersion, refused: session.observeRefusal, ended: session.observeSessionEnded },
      () => me.csrf_token,
    ),
    [session.observeAccessVersion, session.observeRefusal, session.observeSessionEnded, me.csrf_token],
  );
  const status = useResource(() => settle(() => client.GET("/api/v1/setup/status", { signal: timeout() })), [client]);
  const [step, setStep] = useStep();
  const [focusTarget, setFocusTarget] = useState<string | null>(null);

  // DM-05R: on phones the current step's chip is always in view, however far the row scrolls.
  useEffect(() => {
    document.querySelector<HTMLElement>('.dm-stepper-item[aria-current="step"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [step, status.data]);

  const goTo = useCallback((next: StepId, target: string | null = null) => {
    setFocusTarget(target);
    setStep(next);
    if (!target) document.getElementById("setup-step-heading")?.focus();
  }, [setStep]);

  if (me.session_kind === "company" && !setupEligible(me.capabilities)) return <NotForYou />;

  const data = status.data;
  const setupSession = me.session_kind === "setup";
  const current = STEPS.find((s) => s.id === step)!;
  const index = STEPS.findIndex((s) => s.id === step);
  const stepState = (id: StepId) => data?.steps.find((s) => s.id === id)?.state ?? null;

  return (
    <div className="dm-root dm-setup" data-testid="setup-root">
      <a href="#main" className="dm-skip">Skip to setup</a>
      <div className="dm-setup-app">
        <aside className="dm-rail" aria-label="Datamatic">
          <div className="dm-nav-body">
            <div className="dm-brand"><span className="dm-brand-tile"><DatamaticGlyph size={16} /></span>{BRAND.name}</div>
            {!setupSession && (
              <nav aria-label="Workspace" className="dm-nav-section">
                <p className="dm-nav-heading">Workspace</p>
                <Link className="dm-nav-link" href="/today"><CalendarDays className="size-4" aria-hidden="true" /> Today</Link>
                {workflowEligible(me.capabilities) && (
                  <Link className="dm-nav-link" href={WORKFLOW_HEALTH_PATH} data-testid="nav-workflows"><Waypoints className="size-4" aria-hidden="true" /> Workflow health</Link>
                )}
              </nav>
            )}
            {!setupSession && data && (
              <nav aria-label="Setup steps" className="dm-nav-section">
                <p className="dm-nav-heading">Setup</p>
                {STEPS.map((s, i) => {
                  const st = stepState(s.id);
                  return (
                    <a
                      key={s.id}
                      href={stepHref(s.id)}
                      className="dm-step-link"
                      aria-current={s.id === step ? "step" : undefined}
                      onClick={(e) => { e.preventDefault(); goTo(s.id); }}
                      data-testid={`rail-step-${s.id}`}
                    >
                      <span aria-hidden="true">{i + 1}</span>
                      <span>
                        {s.title}
                        {st && <span className="dm-step-state">{STEP_STATES[st].word}</span>}
                      </span>
                    </a>
                  );
                })}
              </nav>
            )}
            <div className="dm-viewer">
              <span className="dm-avatar" aria-hidden="true">{me.employee.display_name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("")}</span>
              <span className="min-w-0">
                <span className="dm-viewer-name block">{me.employee.display_name}</span>
                <span className="dm-viewer-role block">{setupSession ? "Designated first administrator" : me.employee.role_label}</span>
              </span>
            </div>
            <button type="button" className="dm-nav-link dm-signout" onClick={session.signOut} aria-disabled={session.signingOut} data-testid="sign-out">
              {session.signingOut ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <LogOut className="size-4" aria-hidden="true" />}
              {session.signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </aside>

        <div className="dm-setup-column">
          <header className="dm-topbar">
            <div className="dm-topbar-scope">
              <span className="dm-crumb">{data?.company ? data.company.name : BRAND.name} <span className="dm-crumb-sep">/</span></span>
              <span className="dm-small" style={{ fontWeight: 650 }}>Setup</span>
            </div>
            <div className="dm-topbar-tools">
              {!setupSession && <Link className="dm-btn dm-btn-quiet dm-today-link" href="/today">Today</Link>}
              <button type="button" className="dm-btn dm-btn-quiet lg:hidden" onClick={session.signOut} aria-label="Sign out">
                <LogOut className="size-4" aria-hidden="true" />
              </button>
              <ThemeToggle />
            </div>
          </header>

          {!setupSession && data && (
            <nav className="dm-stepper" aria-label="Setup steps (compact)">
              {STEPS.map((s) => {
                const st = stepState(s.id);
                return (
                  <a key={s.id} href={stepHref(s.id)} className="dm-stepper-item" aria-current={s.id === step ? "step" : undefined}
                    onClick={(e) => { e.preventDefault(); goTo(s.id); }} data-testid={`stepper-${s.id}`}>
                    {s.short}{st && <span className="sr-only">: {STEP_STATES[st].word}</span>}
                  </a>
                );
              })}
            </nav>
          )}

          <main id="main" tabIndex={-1} className="dm-main dm-setup-main" aria-busy={status.loading}>
            {status.recovered && <Recovered onDismiss={status.dismissRecovered} />}
            {!data && status.loading && <Loading label="Loading setup" />}
            {status.problem && <Outcome result={status.problem} onRetry={() => void status.reload()} retrying={status.loading} />}
            {data && setupSession && <ClaimStep client={client} claimed={data.claimed} onClaimed={async () => { await session.recheck(); }} />}
            {data && !setupSession && (
              <>
                <div className="dm-head">
                  <div className="min-w-0">
                    <p className="dm-eyebrow">Step {index + 1} of {STEPS.length}</p>
                    <h1 id="setup-step-heading" tabIndex={-1} className="dm-h1">{current.title}</h1>
                  </div>
                  {stepState(step) && <StateBadge tone={STEP_STATES[stepState(step)!].tone} word={STEP_STATES[stepState(step)!].word} testId="step-state" />}
                </div>
                <StepSummary status={data} step={step} />
                {step === "organisation" && <OrganisationStep client={client} status={data} refreshStatus={() => void status.reload()} focusTarget={focusTarget} goTo={goTo} />}
                {step === "people" && <PeopleStep client={client} status={data} refreshStatus={() => void status.reload()} focusTarget={focusTarget} goTo={goTo} />}
                {step === "mappings" && <MappingsStep client={client} status={data} refreshStatus={() => void status.reload()} focusTarget={focusTarget} goTo={goTo} />}
                {step === "connections" && workflowEligible(me.capabilities) && (
                  <p className="dm-notice dm-notice-info" data-testid="connections-workflows">
                    <Waypoints className="size-4" aria-hidden="true" />
                    <span>See what comes in and goes out through these accounts, and what is stuck.</span>
                    <Link className="dm-btn dm-btn-quiet dm-notice-action" href={WORKFLOW_HEALTH_PATH}>Open workflow health</Link>
                  </p>
                )}
                {step === "connections" && <ConnectionsStep client={client} status={data} refreshStatus={() => void status.reload()} focusTarget={focusTarget} goTo={goTo} />}
                {step === "review" && <ReviewList status={data} goTo={goTo} full />}
              </>
            )}
          </main>

          {data && !setupSession && (
            <nav className="dm-setup-foot" aria-label="Step navigation">
              <button type="button" className="dm-btn dm-btn-quiet" disabled={index === 0} onClick={() => goTo(STEPS[index - 1]!.id)} data-testid="step-back">
                <ChevronLeft className="size-4" aria-hidden="true" /> Back
              </button>
              <button type="button" className="dm-btn" disabled={index === STEPS.length - 1} onClick={() => goTo(STEPS[index + 1]!.id)} data-testid="step-next">
                Next{STEPS[index + 1] && <span className="dm-foot-next">: {STEPS[index + 1]!.short}</span>} <ChevronRight className="size-4" aria-hidden="true" />
              </button>
            </nav>
          )}
        </div>

        {data && !setupSession && (
          <aside className="dm-review-panel" aria-label="Setup review" data-testid="review-panel">
            <h2 className="dm-h2">Review</h2>
            <ReviewList status={data} goTo={goTo} />
          </aside>
        )}
      </div>
    </div>
  );
}

/** The step's summary line and who owns its next action. */
function StepSummary({ status, step }: { status: Schemas["SetupStatus"]; step: StepId }) {
  const s = status.steps.find((x) => x.id === step);
  if (!s) return null;
  return (
    <p className="dm-muted dm-small" data-testid="step-summary">
      {s.summary}
      {s.next_owner && <> Next step: <strong>{s.next_owner}</strong>.</>}
    </p>
  );
}

function NotForYou() {
  return (
    <div className="dm-root dm-setup">
      <main id="main" className="dm-main">
        <div className="dm-card dm-state" role="alert" data-testid="setup-not-available">
          <h1 className="dm-state-title">Setup isn&apos;t part of your access</h1>
          <p className="dm-muted">Your administrator decides who helps with setup. Nothing here changes what you can see in Today.</p>
          <Link className="dm-btn" href="/today">Go to Today</Link>
        </div>
      </main>
    </div>
  );
}
