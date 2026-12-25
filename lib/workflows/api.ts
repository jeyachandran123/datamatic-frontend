/**
 * DM-05A: the Workflow health calls (contract 2.1.0). Client-side, no credentials: the same
 * proxy, session, CSRF and access checks as Setup (lib/setup/api.ts), confined to
 * /api/v1/workflows/. The workflow engine itself is never called from a browser.
 */

import { createAreaClient, settle, timeout, type ClientOptions, type Result } from "@/lib/setup/api";
import type { SessionObserver } from "@/lib/today/signed-in-source";
import type { components } from "@/lib/api/generated/datamatic-api";
import type { Health, JobDetail, ReplayReason, Show } from "./model";

type S = components["schemas"];
export type { Result } from "@/lib/setup/api";

export function createWorkflowClient(observer: SessionObserver, csrf: () => string, options: ClientOptions = {}) {
  const client = createAreaClient("/api/v1/workflows/", observer, csrf, options);
  return {
    health: (): Promise<Result<Health>> =>
      settle(() => client.GET("/api/v1/workflows/health", { signal: timeout() })),
    jobs: (show: Show): Promise<Result<S["WorkflowJobs"]>> =>
      settle(() => client.GET("/api/v1/workflows/jobs", { params: { query: { show, limit: 50 } }, signal: timeout() })),
    job: (id: string): Promise<Result<JobDetail>> =>
      settle(() => client.GET("/api/v1/workflows/jobs/{job_id}", { params: { path: { job_id: id } }, signal: timeout() })),
    reviews: (): Promise<Result<S["WorkflowReviews"]>> =>
      settle(() => client.GET("/api/v1/workflows/reviews", { params: { query: { limit: 50 } }, signal: timeout() })),
    replay: (id: string, expectedVersion: number, reason: ReplayReason): Promise<Result<S["ReplayAccepted"]>> =>
      settle(() => client.POST("/api/v1/workflows/jobs/{job_id}/replay", {
        params: { path: { job_id: id } },
        body: { expected_version: expectedVersion, reason, confirm: true },
        signal: timeout(),
      })),
  };
}

export type WorkflowClient = ReturnType<typeof createWorkflowClient>;
