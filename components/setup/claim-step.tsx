"use client";

/**
 * DM-05: the one-time claim. Only a designated first administrator (an operator named this
 * exact identity, for a short time) ever sees it. The claim creates the company and grants
 * administrative scope only, in one transaction; a second claimant, a reused or expired
 * designation, or a sign-in without the second factor are refused by the database.
 */

import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { settle, timeout, type SetupClient } from "@/lib/setup/api";
import { CURRENCY, KEY, TIMEZONE } from "@/lib/setup/model";
import { Field, Outcome, Saved, useAction, useRevalidation } from "./common";

export function ClaimStep({ client, claimed, onClaimed }: { client: SetupClient; claimed: boolean; onClaimed: () => Promise<void> }) {
  const [draft, setDraft] = useState({ name: "", key: "", timezone: "Asia/Singapore", currency: "SGD", confirm: false });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const action = useAction<unknown>();
  const [done, setDone] = useState(false);
  const fresh: Record<string, string> = {};
  if (!draft.name.trim()) fresh.name = "Enter the company's name.";
  if (!KEY.test(draft.key)) fresh.key = "Use lower-case letters, digits and hyphens.";
  if (!TIMEZONE.test(draft.timezone)) fresh.timezone = "Choose a time zone such as Asia/Singapore.";
  if (!CURRENCY.test(draft.currency)) fresh.currency = "Use a three-letter currency code such as SGD.";
  if (!draft.confirm) fresh.confirm = "Confirm that you are the designated first administrator.";
  useRevalidation(attempt, problems, setProblems, fresh);

  if (claimed && !done) {
    return (
      <div className="dm-card dm-state dm-state-warn" role="alert" data-testid="claim-closed">
        <h1 className="dm-state-title">This installation has already been set up</h1>
        <p className="dm-muted">Setup can be claimed only once. Ask an administrator of this installation for access.</p>
      </div>
    );
  }

  const submit = async () => {
    const next = fresh;
    setProblems(next);
    setAttempt((n) => n + 1);
    if (Object.keys(next).length) return;
    const outcome = await action.run(() => settle(() => client.POST("/api/v1/setup/claim", {
      body: { company_key: draft.key, company_name: draft.name.trim(), timezone: draft.timezone, currency: draft.currency, confirm: true },
      signal: timeout(),
    })));
    if (outcome.kind === "ok") {
      setDone(true);
      await onClaimed();
    }
  };

  return (
    <section className="dm-section" aria-labelledby="claim-heading" data-testid="claim-step">
      <div className="dm-head">
        <div className="min-w-0">
          <p className="dm-eyebrow">First administrator</p>
          <h1 id="claim-heading" className="dm-h1">Set up your company</h1>
        </div>
      </div>
      <p className="dm-muted">
        You were designated as this installation&apos;s first administrator. Claiming it creates the company record and gives you
        administrative access only: people, access, organisation and mapping review. It does not give you Today, messages or
        financial records. Setup can be claimed once.
      </p>
      {done ? (
        <Saved>Claimed. Continue with the organisation.</Saved>
      ) : (
        <form className="dm-card dm-card-body dm-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          <div className="dm-form-grid">
            <Field label="Company name" error={problems.name}>
              {(f) => <input id={f.id} className="dm-input" value={draft.name} aria-invalid={f.invalid} aria-describedby={f.describedBy}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoComplete="organization" data-testid="claim-name" />}
            </Field>
            <Field label="Company code" hint="Used in links and files, for example synthetic-group." error={problems.key}>
              {(f) => <input id={f.id} className="dm-input" value={draft.key} aria-invalid={f.invalid} aria-describedby={f.describedBy}
                onChange={(e) => setDraft({ ...draft, key: e.target.value })} data-testid="claim-key" />}
            </Field>
            <Field label="Time zone" error={problems.timezone}>
              {(f) => <input id={f.id} className="dm-input" value={draft.timezone} aria-invalid={f.invalid} aria-describedby={f.describedBy}
                onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} data-testid="claim-timezone" />}
            </Field>
            <Field label="Currency" error={problems.currency}>
              {(f) => <input id={f.id} className="dm-input" value={draft.currency} maxLength={3} aria-invalid={f.invalid} aria-describedby={f.describedBy}
                onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })} data-testid="claim-currency" />}
            </Field>
          </div>
          <label className="dm-check-row">
            <input type="checkbox" className="dm-check" checked={draft.confirm} onChange={(e) => setDraft({ ...draft, confirm: e.target.checked })}
              aria-invalid={Boolean(problems.confirm)} data-testid="claim-confirm" />
            <span>I am the designated first administrator and I am setting up this company&apos;s installation.</span>
          </label>
          {problems.confirm && <span className="dm-field-error">{problems.confirm}</span>}
          {action.result && action.result.kind !== "ok" && <Outcome result={action.result} onRetry={() => void action.retry()} retrying={action.busy} />}
          <div>
            <button type="submit" className="dm-btn" disabled={action.busy} data-testid="claim-submit">
              <ShieldCheck className="size-4" aria-hidden="true" /> {action.busy ? "Claiming…" : "Claim and continue"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
