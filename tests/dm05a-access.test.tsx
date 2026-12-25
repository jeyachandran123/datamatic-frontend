/**
 * DM-05A section 05A.0 (new cases): what a delegated administrator is told about people they
 * can't see, how a record that needs an owner review reads, and empty states that never claim
 * more than the viewer can know. The rules themselves run in the database and are proved there
 * and in the onboarding journey against the real stack.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { managesCompany, outsideScopeWords, ownershipWords } from "@/lib/setup/model";

const source = (name: string) => readFileSync(new URL(`../components/setup/${name}`, import.meta.url), "utf8");

describe("the first role", () => {
  it("says who gives a first role and never hints that anyone was left out", () => {
    const people = source("people-step.tsx");
    expect(people).toContain("A company administrator gives someone their first role.");
    const words = people.replaceAll('aria-hidden="true"', "");
    for (const gone of ["three letters", "no access yet appears", "hidden", "outside your scope match"]) expect(words).not.toContain(gone);
  });

  it("leaves a person whose last access was ended, with words instead of a bare refusal", () => {
    const people = source("people-step.tsx");
    expect(people).toMatch(/onHidden && now\.kind === "refused" && now\.status === 403/);
    expect(people).toContain('data-testid="assignee-left"');
  });
});

describe("ownership that needs a review", () => {
  it("reads the same for both causes and explains which it is", () => {
    const ended = ownershipWords({ ownership: "owner_inactive", ownership_review: "access_ended" });
    const inactive = ownershipWords({ ownership: "owner_inactive", ownership_review: "inactive" });
    expect(ended?.word).toBe("Needs owner review");
    expect(inactive?.word).toBe("Needs owner review");
    expect(ended?.why).toMatch(/access no longer covers this record/);
    expect(inactive?.why).toMatch(/no longer active/);
    expect(ended?.why).toMatch(/nothing was reassigned/);
    expect(ownershipWords({ ownership: "missing", ownership_review: null })?.word).toBe("No owner");
    expect(ownershipWords({ ownership: "assigned", ownership_review: null })).toBeNull();
    expect(ownershipWords({ ownership: "not_required", ownership_review: null })).toBeNull();
  });
});

describe("empty states", () => {
  it("names what isn't visible without saying that it doesn't exist", () => {
    expect(outsideScopeWords(["market"])).toBe("No markets are visible in your current scope.");
    expect(outsideScopeWords(["market", "legal_entity"])).toBe("No markets or legal entities are visible in your current scope.");
    expect(outsideScopeWords(["market", "brand", "outlet"])).toBe("No markets, brands or outlets are visible in your current scope.");
  });

  it("only someone who manages the whole company is told that nothing has been added", () => {
    expect(managesCompany([{ kind: "company", may_manage: true }])).toBe(true);
    expect(managesCompany([{ kind: "company", may_manage: false }, { kind: "brand", may_manage: true }])).toBe(false);
    expect(managesCompany([])).toBe(false);
    expect(source("organisation-step.tsx")).toMatch(/added === 0 && whole && \(/);
    expect(source("organisation-step.tsx")).toMatch(/!whole && unseen\.length > 0 && \(/);
  });
});
