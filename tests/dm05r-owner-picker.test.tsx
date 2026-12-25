/**
 * DM-05R (new cases): the connection owner picker and the directory it replaces. The picker
 * asks the API for candidates for one scope and keeps nothing else: no employee IDs, roles,
 * statuses or totals; a reply to an earlier scope or search is dropped; a scope change clears
 * the options and any choice made from them. The browser behaviour (typing, a delayed reply,
 * network traffic) runs against the real stack in the onboarding journey.
 */

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Schemas } from "@/lib/setup/api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const CANDIDATE: Schemas["OwnerCandidate"] = { selection_id: `os_${"a".repeat(40)}`, display_name: "Synthetic Manager A", label: null };
const TWIN: Schemas["OwnerCandidate"] = { selection_id: `os_${"b".repeat(40)}`, display_name: "Synthetic Twin", label: "Tampines · 1" };

describe("the owner picker's rules", () => {
  it("changes its scope key when the provider, connection, parent or outlets change (outlet order aside)", async () => {
    const { scopeKey } = await import("@/components/setup/owner-picker");
    const base = { provider: "facebook_page", connectionId: null, parent: "company:co", outlets: ["tampines", "jurong-east"] };
    expect(scopeKey(base)).toBe(scopeKey({ ...base, outlets: ["jurong-east", "tampines"] }));
    for (const changed of [
      { ...base, provider: "gmail" },
      { ...base, connectionId: "0b0c4c1e-1d2f-4a3b-9c8d-7e6f5a4b3c2d" },
      { ...base, parent: "brand:b-alpha" },
      { ...base, outlets: ["tampines"] },
    ]) expect(scopeKey(changed)).not.toBe(scopeKey(base));
  });

  it("asks for candidates only once the provider and a company or brand are chosen", async () => {
    const { scopeReady } = await import("@/components/setup/owner-picker");
    expect(scopeReady({ provider: "", connectionId: null, parent: "company:co", outlets: [] })).toBe(false);
    expect(scopeReady({ provider: "gmail", connectionId: null, parent: "", outlets: [] })).toBe(false);
    expect(scopeReady({ provider: "gmail", connectionId: null, parent: "outlet:tampines", outlets: [] })).toBe(false);
    expect(scopeReady({ provider: "gmail", connectionId: null, parent: "brand:b-alpha", outlets: [] })).toBe(true);
  });

  it("drops a delayed reply: only the latest request may change the list", async () => {
    const { createLatest } = await import("@/components/setup/owner-picker");
    const latest = createLatest();
    const first = latest.next();
    const second = latest.next();
    expect(latest.isCurrent(first)).toBe(false);
    expect(latest.isCurrent(second)).toBe(true);
    latest.invalidate(); // the scope changed or the list was closed
    expect(latest.isCurrent(second)).toBe(false);
  });

  it("sends a selection ID, never an employee ID, and an explicit keep, clear or set on edits", async () => {
    const { createOwner, updateOwner, ownerWords } = await import("@/components/setup/owner-picker");
    expect(createOwner({ action: "set", candidate: CANDIDATE })).toEqual({ owner_selection: CANDIDATE.selection_id });
    expect(createOwner({ action: "clear" })).toEqual({ owner_selection: null });
    expect(updateOwner({ action: "keep" })).toEqual({ owner_action: "keep", owner_selection: null });
    expect(updateOwner({ action: "clear" })).toEqual({ owner_action: "clear", owner_selection: null });
    expect(updateOwner({ action: "set", candidate: TWIN })).toEqual({ owner_action: "set", owner_selection: TWIN.selection_id });
    expect(ownerWords({ action: "set", candidate: TWIN }, null)).toBe("Synthetic Twin (Tampines · 1)");
    expect(ownerWords({ action: "keep" }, "Synthetic Manager A")).toBe("Synthetic Manager A (unchanged)");
    expect(ownerWords({ action: "clear" }, "Synthetic Manager A")).toBe("None");
  });
});

describe("the owner picker's states", () => {
  const props = async () => {
    const { createSetupClient } = await import("@/lib/setup/api");
    const client = createSetupClient({ accessVersion: () => {}, refused: () => {}, ended: () => {} }, () => "c", { fetch: vi.fn() });
    return { client, id: "owner-toggle", onChange: () => {} };
  };

  it("is disabled, and says why, until the scope is chosen", async () => {
    const { OwnerPicker } = await import("@/components/setup/owner-picker");
    const html = renderToStaticMarkup(<OwnerPicker {...await props()} scope={{ provider: "", connectionId: null, parent: "", outlets: [] }} editing={false} current={null} review={false} value={{ action: "clear" }} />);
    expect(html).toContain("<legend");
    expect(html).toContain("Accountable owner");
    expect(html).toMatch(/data-testid="owner-picker-toggle"[^>]*disabled=""|disabled=""[^>]*data-testid="owner-picker-toggle"/);
    expect(html).toContain("Choose the provider and where the account belongs first");
    expect(html).not.toContain('data-testid="owner-picker"');
  });

  it("names the current owner, flags review, and ties its error to the control", async () => {
    const { OwnerPicker } = await import("@/components/setup/owner-picker");
    const html = renderToStaticMarkup(<OwnerPicker {...await props()} scope={{ provider: "gmail", connectionId: null, parent: "company:co", outlets: [] }}
      editing current="Synthetic Manager A" review value={{ action: "keep" }} error="Choose one of the listed people." />);
    expect(html).toContain("Synthetic Manager A (unchanged)");
    expect(html).toContain('data-testid="owner-review-note"');
    expect(html).toContain('aria-expanded="false"');
    const errorId = /id="([^"]+)" class="dm-field-error" data-testid="owner-error"/.exec(html)?.[1];
    expect(errorId).toBeTruthy();
    expect(html).toContain(`aria-describedby="${/id="([^"]+-hint)"/.exec(html)?.[1]} ${errorId}"`);
    expect(html).toContain('data-testid="owner-clear"');
  });
});

describe("no directory for connection administrators", () => {
  it("the connections step and the picker never call the people directory or handle employee IDs", () => {
    for (const file of ["../components/setup/connections-step.tsx", "../components/setup/owner-picker.tsx"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).not.toContain("/api/v1/setup/people");
      expect(source).not.toMatch(/employee_id|owner_id|role_label|is_administrator/);
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|caches\./);
    }
  });

  it("DM-05R-F: managing the organisation does not read the directory; an outlet owner comes from that record's own lookup", () => {
    const source = readFileSync(new URL("../components/setup/organisation-step.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/const may = status\.capabilities\.includes\("organisation\.manage"\);/);
    expect(source).not.toContain('"/api/v1/setup/people"');
    expect(source).toContain('"/api/v1/setup/organisation/nodes/{kind}/{key}/owner-candidates"');
    expect(source).toContain("owner_selection: person.selection_id");
    expect(source).not.toMatch(/employee_id/);
  });

  it("the proxy forwards the picker as a POST with no query, and nothing else on that path", async () => {
    const { allowedTarget } = await import("@/lib/server/proxy-policy");
    const t = (m: string, q = "") => allowedTarget(m, ["setup", "owner-candidates"], new URLSearchParams(q));
    expect(t("POST")?.target).toBe("setup/owner-candidates");
    expect(t("POST")?.call.write).toBe(true);
    expect(t("GET")).toBeNull();
    expect(t("POST", "query=manager")).toBeNull();
  });

  it("the client sends the scope in the body with the CSRF token, uncached, through the proxy", async () => {
    const { createSetupClient } = await import("@/lib/setup/api");
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ candidates: [CANDIDATE], truncated: false }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const client = createSetupClient({ accessVersion: () => {}, refused: () => {}, ended: () => {} }, () => "csrf-value", { fetch: fetcher as never, baseUrl: "https://datamatic.test" });
    const r = await client.POST("/api/v1/setup/owner-candidates", { body: { provider: "gmail", parent_kind: "company", parent_key: "co", outlets: ["tampines"], query: "man", limit: 10 } });
    expect(r.data?.candidates[0]?.selection_id).toBe(CANDIDATE.selection_id);
    expect(seen[0]!.url).toBe("/api/backend/setup/owner-candidates");
    expect(seen[0]!.init.cache).toBe("no-store");
    expect(new Headers(seen[0]!.init.headers).get("x-datamatic-csrf")).toBe("csrf-value");
    expect(JSON.parse(String(seen[0]!.init.body))).toMatchObject({ outlets: ["tampines"], query: "man" });
  });
});

describe("forms on long screens", () => {
  it("lists every problem in one alert that links to each field", async () => {
    const { ErrorSummary } = await import("@/components/setup/common");
    const html = renderToStaticMarkup(<ErrorSummary attempt={1} problems={[["f-name", "Enter a display name."], ["f-owner", "Choose one of the listed people."]]} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("There are 2 problems to fix");
    expect(html).toContain('href="#f-name"');
    expect(html).toContain('href="#f-owner"');
    expect(renderToStaticMarkup(<ErrorSummary attempt={1} problems={[]} />)).toBe("");
  });

  it("keeps sticky bars off a focused field on phones, with the existing tokens only", () => {
    const css = readFileSync(new URL("../components/setup/setup.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(max-width: 1023px\) \{\s*html:has\(\.dm-setup-app\) \{ scroll-padding-top: [^;]+; scroll-padding-bottom: [^;]+; \}/);
    const added = css.slice(css.indexOf("DM-05R"));
    for (const colour of added.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) ?? []) throw new Error(`raw colour ${colour}`);
  });

  it("keeps the 60px top bar off a focused field on desktops too", () => {
    const css = readFileSync(new URL("../components/setup/setup.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(min-width: 1024px\) \{[^}]*scroll-padding-top: calc\(60px \+ var\(--dm-space-6\)\)/);
  });

  it("gives every Setup editor an error summary and labelled fields it can link to", () => {
    for (const [file, forms] of [["people-step.tsx", 1], ["mappings-step.tsx", 2], ["organisation-step.tsx", 2], ["connections-step.tsx", 1]] as const) {
      const source = readFileSync(new URL(`../components/setup/${file}`, import.meta.url), "utf8");
      expect((source.match(/<ErrorSummary attempt=\{attempt\}/g) ?? []).length, file).toBeGreaterThanOrEqual(forms);
    }
    const people = readFileSync(new URL("../components/setup/people-step.tsx", import.meta.url), "utf8");
    expect(people).toContain('aria-labelledby={fid("title")}');
    expect(people).toContain('id={fid("role")}');
  });

  it("returns focus to the control that opened a form, remembered before that control is removed", () => {
    const source = readFileSync(new URL("../components/setup/common.tsx", import.meta.url), "utf8");
    const hook = source.slice(source.indexOf("export function useOpenedHeading"), source.indexOf("export function ConfirmChange"));
    expect(hook).toMatch(/useState<[^>]+>\(\(\) => \{[\s\S]*document\.activeElement/);
    expect(hook).toContain('document.querySelector(\'[role="dialog"]\')');
    expect(hook).toContain("target?.focus()");
  });

  it("announces a cleared owner outside the list, so it is heard whether the list is open or closed", async () => {
    const { OwnerPicker } = await import("@/components/setup/owner-picker");
    const html = renderToStaticMarkup(<OwnerPicker client={{} as never} scope={{ provider: "gmail", connectionId: null, parent: "company:synthetic-group", outlets: [] }}
      editing={false} current={null} review={false} value={{ action: "clear" }} onChange={() => {}} id="owner" />);
    expect(html).toMatch(/<p role="status"[^>]*data-testid="owner-notice"/);
  });
});

describe("reduced motion", () => {
  it("turns off smooth scrolling as well as animations and transitions", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*html \{ scroll-behavior: auto; \}/);
  });
});
