"use client";

/**
 * DM-05: what is complete, what is not, why, and who owns the next step. Every incomplete
 * item leads to its fix. The compact form is the desktop review panel; the full form is the
 * Review step (and the phone's view of the same list).
 */

import { ArrowRight } from "lucide-react";
import type { Schemas } from "@/lib/setup/api";
import { ITEM_STATES, STEP_STATES, type StepId } from "@/lib/setup/model";
import { StateBadge } from "./common";

export function ReviewList({ status, goTo, full }: { status: Schemas["SetupStatus"]; goTo: (step: StepId, target?: string | null) => void; full?: boolean }) {
  const open = status.steps.flatMap((s) => s.items.filter((i) => i.state === "incomplete" || i.state === "blocked"));
  return (
    <div className="flex flex-col gap-4" data-testid={full ? "review-step" : "review-list"}>
      {full && (
        <p className={`dm-notice ${open.length ? "dm-notice-warn" : "dm-notice-good"}`} role="status" data-testid="review-overall">
          {open.length
            ? `${open.length} ${open.length === 1 ? "item needs" : "items need"} attention before setup is complete.`
            : "Everything you can see is saved. Provider verification for live channels comes with their adapters (DM-05A to DM-05C)."}
        </p>
      )}
      {status.steps.filter((s) => s.id !== "review").map((s) => {
        const items = full ? s.items : s.items.filter((i) => i.state === "incomplete" || i.state === "blocked").slice(0, 4);
        return (
          <section key={s.id} className={full ? "dm-card" : "dm-review-step"} aria-labelledby={`review-${s.id}-${full ? "full" : "panel"}`} data-testid={`review-${s.id}`}>
            <div className={full ? "dm-card-head" : "dm-review-head"}>
              <h3 id={`review-${s.id}-${full ? "full" : "panel"}`} className="dm-small" style={{ fontWeight: 700, margin: 0 }}>{s.title}</h3>
              <StateBadge tone={STEP_STATES[s.state].tone} word={STEP_STATES[s.state].word} />
            </div>
            <div className={full ? "dm-card-body flex flex-col gap-2" : "flex flex-col gap-2"}>
              <p className="dm-xs dm-muted">{s.summary}{s.next_owner ? ` Next step: ${s.next_owner}.` : ""}</p>
              {items.length > 0 && (
                <ul className="dm-review-items">
                  {items.map((i) => {
                    const st = ITEM_STATES[i.state];
                    return (
                      <li key={i.id} className="flex flex-wrap items-center gap-2">
                        <StateBadge tone={st.tone} word={st.word} glyph={st.glyph} />
                        <span className="dm-small" style={{ fontWeight: 600 }}>{i.label}</span>
                        <span className="dm-xs dm-muted">{i.detail}</span>
                        {i.action && (
                          <button type="button" className="dm-link" style={{ minHeight: 32 }} onClick={() => goTo(i.step, i.target ?? null)} data-testid={`fix-${i.id}`}>
                            {i.action} <ArrowRight className="size-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
