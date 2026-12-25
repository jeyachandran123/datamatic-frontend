/**
 * DM-05R-F (new cases): purpose-specific people lookups and the accountable-owner rule in the
 * client. Each purpose has its own route and selection format (os_ connection owner, oo_
 * outlet or project owner, ga_ person whose access is administered); the directory is only
 * for a company-wide people administrator. The browser behaviour, the response bodies and the
 * runtime-role outcomes run against the real stack in the onboarding journey and the DB tests.
 */

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const UUID = "0b0c4c1e-1d2f-4a3b-9c8d-7e6f5a4b3c2d";
const GA = `ga_${"c".repeat(40)}`;
const OO = `oo_${"d".repeat(40)}`;
const OS = `os_${"e".repeat(40)}`;

function recordingClient(reply: unknown) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { seen, fetcher };
}

describe("the proxy allowlist for the purpose-specific lookups", () => {
  it("forwards the outlet-owner and assignee lookups as POSTs with no query, and nothing else", async () => {
    const { allowedTarget } = await import("@/lib/server/proxy-policy");
    const t = (m: string, path: string, q = "") => allowedTarget(m, path.split("/"), new URLSearchParams(q));
    expect(t("POST", "setup/organisation/nodes/outlet/tampines/owner-candidates")?.call.write).toBe(true);
    expect(t("GET", "setup/organisation/nodes/outlet/tampines/owner-candidates")).toBeNull();
    expect(t("POST", "setup/organisation/nodes/outlet/tampines/owner-candidates", "query=man")).toBeNull();
    expect(t("POST", "setup/organisation/nodes/outlet/Tampines!/owner-candidates")).toBeNull();
    expect(t("POST", "setup/people/assignees")?.call.write).toBe(true);
    expect(t("GET", "setup/people/assignees")).toBeNull();
    expect(t("POST", "setup/people/assignees", "query=man")).toBeNull();
  });

  it("names a person by employee ID or a ga_ selection only; other selections and admin paths stay closed", async () => {
    const { allowedTarget } = await import("@/lib/server/proxy-policy");
    const t = (m: string, path: string) => allowedTarget(m, path.split("/"), new URLSearchParams());
    expect(t("GET", `setup/people/${UUID}/access`)).not.toBeNull();
    expect(t("GET", `setup/people/${GA}/access`)).not.toBeNull();
    expect(t("POST", `setup/people/${GA}/access`)?.call.write).toBe(true);
    for (const other of [OO, OS, `ga_${"c".repeat(39)}`, `ga_${"C".repeat(40)}`, `${UUID}x`, "ga_"]) {
      expect(t("GET", `setup/people/${other}/access`), other).toBeNull();
    }
    // The DM-04 administration API still takes employee IDs only.
    expect(t("GET", `admin/employees/${GA}/grants`)).toBeNull();
    expect(t("GET", `admin/employees/${UUID}/grants`)).not.toBeNull();
  });
});

describe("the outlet and project owner lookup", () => {
  it("asks that record's own route, with the search in the body, the CSRF token and no cache", async () => {
    const { createSetupClient } = await import("@/lib/setup/api");
    const { nodeOwnerSource } = await import("@/components/setup/organisation-step");
    const { seen, fetcher } = recordingClient({ candidates: [{ selection_id: OO, display_name: "Synthetic Manager A", label: null }], truncated: false });
    const client = createSetupClient({ accessVersion: () => {}, refused: () => {}, ended: () => {} }, () => "csrf-value", { fetch: fetcher as never, baseUrl: "https://datamatic.test" });
    const source = nodeOwnerSource(client, { kind: "outlet", key: "tampines", revision: 3 });
    expect(source.ready).toBe(true);
    const r = await source.find("man", new AbortController().signal);
    expect(r.kind === "ok" && r.data.candidates[0]?.selection_id).toBe(OO);
    expect(seen[0]!.url).toBe("/api/backend/setup/organisation/nodes/outlet/tampines/owner-candidates");
    expect(seen[0]!.init.method).toBe("POST");
    expect(seen[0]!.init.cache).toBe("no-store");
    expect(new Headers(seen[0]!.init.headers).get("x-datamatic-csrf")).toBe("csrf-value");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ query: "man", limit: 10 });
  });

  it("is a different scope for another record or a new revision, and only outlets and projects have owners", async () => {
    const { nodeOwnerSource } = await import("@/components/setup/organisation-step");
    const key = (kind: "outlet" | "project" | "brand", k: string, revision: number) => nodeOwnerSource({} as never, { kind, key: k, revision }).key;
    expect(key("outlet", "tampines", 1)).not.toBe(key("outlet", "woodlands", 1));
    expect(key("outlet", "tampines", 1)).not.toBe(key("outlet", "tampines", 2));
    expect(nodeOwnerSource({} as never, { kind: "brand", key: "b", revision: 1 }).ready).toBe(false);
    expect(nodeOwnerSource({} as never, { kind: "project", key: "p", revision: 1 }).ready).toBe(true);
  });
});

describe("the delegated assignee lookup", () => {
  it("asks the assignee route and hands over the role templates that come with the answer", async () => {
    const { createSetupClient } = await import("@/lib/setup/api");
    const { assigneeSource } = await import("@/components/setup/people-step");
    const roles = [{ key: "outlet_manager", title: "Outlet manager", description: "d", capabilities: ["today.read"], scope_kinds: ["outlet"] }];
    const { seen, fetcher } = recordingClient({ candidates: [{ selection_id: GA, display_name: "Synthetic Manager A", label: null }], truncated: false, roles });
    const client = createSetupClient({ accessVersion: () => {}, refused: () => {}, ended: () => {} }, () => "csrf-value", { fetch: fetcher as never, baseUrl: "https://datamatic.test" });
    const got: unknown[] = [];
    const r = await assigneeSource(client, (x) => got.push(x)).find("man", new AbortController().signal);
    expect(r.kind).toBe("ok");
    expect(seen[0]!.url).toBe("/api/backend/setup/people/assignees");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ query: "man", limit: 10 });
    expect(got).toEqual([roles]);
  });

  it("opens a person's access by the ga_ selection, never an employee ID", async () => {
    const { createSetupClient } = await import("@/lib/setup/api");
    const { seen, fetcher } = recordingClient({});
    const client = createSetupClient({ accessVersion: () => {}, refused: () => {}, ended: () => {} }, () => "csrf-value", { fetch: fetcher as never, baseUrl: "https://datamatic.test" });
    await client.GET("/api/v1/setup/people/{employee_id}/access", { params: { path: { employee_id: GA } } });
    expect(seen[0]!.url).toBe(`/api/backend/setup/people/${GA}/access`);
  });

  it("the directory is only for a company-wide people administrator; access administration alone finds people one at a time", () => {
    const source = readFileSync(new URL("../components/setup/people-step.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/if \(delegated && !caps\.includes\("access\.employees\.manage"\)\) return <AssigneeLookup \{\.\.\.props\} \/>;/);
    expect(source).toContain('"/api/v1/setup/people/assignees"');
    // A refused directory (people administration below the company) falls back to the lookup.
    expect(source).toMatch(/people\.problem\?\.kind === "refused" && people\.problem\.status === 403/);
    expect(source).toContain("employee_id: chosen.selection_id");
  });
});

describe("the purpose-specific picker", () => {
  const source = { key: "k", ready: true, find: async () => ({ kind: "unavailable" as const }) };
  const words = { subject: "Person", legend: "Find a person", hint: "Hint text", notReady: "", search: "Search by name", options: "People", none: "None match", choose: "Find a person", scopeChanged: "" };

  it("labels itself for its purpose and never offers 'No owner' where an owner is required", async () => {
    const { PersonPicker } = await import("@/components/setup/owner-picker");
    const html = renderToStaticMarkup(<PersonPicker source={source} words={words} allowClear={false} testPrefix="assignee" editing={false} current={null} review={false}
      value={{ action: "set", candidate: { selection_id: GA, display_name: "Synthetic Manager A", label: null } }} onChange={() => {}} id="find" />);
    expect(html).toContain("Find a person");
    expect(html).toContain('data-testid="assignee-picker-toggle"');
    expect(html).not.toContain("owner-clear");
    expect(html).not.toContain("assignee-clear");
    expect(html).not.toContain(GA);
  });

  it("keeps the connection picker's names and test hooks", async () => {
    const { OwnerPicker } = await import("@/components/setup/owner-picker");
    const html = renderToStaticMarkup(<OwnerPicker client={{} as never} scope={{ provider: "gmail", connectionId: null, parent: "company:co", outlets: [] }}
      editing={false} current={null} review={false} value={{ action: "set", candidate: { selection_id: OS, display_name: "Synthetic Manager A", label: null } }} onChange={() => {}} id="owner" />);
    expect(html).toContain("Accountable owner");
    expect(html).toContain('data-testid="owner-picker-toggle"');
    expect(html).toContain('data-testid="owner-clear"');
  });
});

describe("an accountable owner for every operational connection", () => {
  it("names the blocked state 'Choose an eligible owner'", async () => {
    const { CONNECTION_STATES } = await import("@/lib/setup/model");
    expect(CONNECTION_STATES.owner_required.word).toBe("Choose an eligible owner");
    expect(CONNECTION_STATES.owner_required.tone).toBe("bad");
    expect(CONNECTION_STATES.owner_required.meaning).toMatch(/no eligible accountable owner/);
  });

  it("blocks the check and enabling for a missing or ineligible owner, with the reason and the fix", () => {
    const source = readFileSync(new URL("../components/setup/connections-step.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("owner_review");
    expect(source).toContain('const ownerBlocked = !ended && (c.owner_state === "missing" || c.owner_state === "review");');
    expect(source).toContain('disabled={check.busy || ownerBlocked} aria-describedby={ownerBlocked ? reviewId : undefined} data-testid="connection-verify"');
    expect(source).toContain('disabled={ownerBlocked} aria-describedby={ownerBlocked ? reviewId : undefined} data-testid="connection-enable"');
    expect(source).toContain("<strong>Choose an eligible owner.</strong>");
    expect(source).toContain('data-testid="owner-fix"');
  });
});

describe("revalidating a flagged form as it is edited", () => {
  const flagged = new Set(["name", "key", "parent_brand"]);
  const submitted = { name: "Enter a name.", key: "Enter a code.", parent_brand: "Choose the brand." };

  it("drops a fixed field, keeps the rest and updates a message that changed (a partly corrected form)", async () => {
    const { revalidated } = await import("@/components/setup/common");
    const next = revalidated(submitted, { key: "Use lower-case letters, digits and hyphens.", parent_brand: "Choose the brand." }, flagged);
    expect(next).toEqual({ key: "Use lower-case letters, digits and hyphens.", parent_brand: "Choose the brand." });
  });

  it("brings a problem back when a fixed field is broken again, but never adds one the submit didn't flag", async () => {
    const { revalidated } = await import("@/components/setup/common");
    const fixed = revalidated(submitted, { key: "Enter a code.", parent_brand: "Choose the brand." }, flagged)!;
    expect(fixed).not.toHaveProperty("name");
    const again = revalidated(fixed, { name: "Enter a name.", key: "Enter a code.", parent_brand: "Choose the brand.", cutoff: "Use 24-hour time." }, flagged);
    expect(again).toEqual({ key: "Enter a code.", parent_brand: "Choose the brand.", name: "Enter a name." });
    expect(again).not.toHaveProperty("cutoff");
  });

  it("keeps a problem the browser can't check (pending server-only validation) until its own control changes", async () => {
    const { revalidated } = await import("@/components/setup/common");
    const next = revalidated({ name: "Enter a name.", account: "That account is already registered." }, {}, new Set(["name", "account"]), ["name"]);
    expect(next).toEqual({ account: "That account is already registered." });
  });

  it("changes nothing (no re-render, no announcement) when the answer is the same", async () => {
    const { revalidated } = await import("@/components/setup/common");
    expect(revalidated(submitted, submitted, flagged)).toBeNull();
  });

  it("the summary's count, lines and links follow the problems; only a submit moves focus", async () => {
    const { ErrorSummary } = await import("@/components/setup/common");
    const one = renderToStaticMarkup(<ErrorSummary attempt={1} problems={[["f-key", "Enter a code."]]} />);
    expect(one).toContain("There is a problem to fix");
    expect(one).toContain('href="#f-key"');
    expect(one).not.toContain('href="#f-name"');
    const source = readFileSync(new URL("../components/setup/common.tsx", import.meta.url), "utf8");
    const summary = source.slice(source.indexOf("export function ErrorSummary"), source.indexOf("export function focusField"));
    expect(summary).toMatch(/\}, \[attempt\]\);/);
    const hook = source.slice(source.indexOf("export function useRevalidation"), source.indexOf("/** Focus a field by id"));
    expect(hook).not.toMatch(/focus\(|scrollIntoView/);
  });

  it("every Setup form checks its flagged fields again on edit, from the same rules the submit uses", () => {
    for (const file of ["claim-step.tsx", "organisation-step.tsx", "connections-step.tsx", "people-step.tsx", "mappings-step.tsx"]) {
      const source = readFileSync(new URL(`../components/setup/${file}`, import.meta.url), "utf8");
      const uses = (source.match(/useRevalidation\(attempt, problems, setProblems, fresh\)/g) ?? []).length;
      expect(uses, file).toBeGreaterThanOrEqual(file === "organisation-step.tsx" || file === "mappings-step.tsx" ? 2 : 1);
    }
    // The owner picker's problem comes from the same rules: choosing someone clears it.
    const connections = readFileSync(new URL("../components/setup/connections-step.tsx", import.meta.url), "utf8");
    expect(connections).toContain('if (pickerOpen && owner.action !== "set") fresh.owner =');
    expect(connections).toContain("onChange={setOwner}");
  });
});
