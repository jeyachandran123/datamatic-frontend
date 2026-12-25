/**
 * DM-04A: the privacy mask's rules, the detailed session check, the mask's markup and words, and
 * the wiring that puts it up and takes it down. The browser behaviour itself (offline, transfers
 * while masked, delayed answers, open evidence, page lifecycle) is proven by the identity journey.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrivacyMask } from "@/components/auth/company-session";
import { checkSession, checkSessionDetailed } from "@/lib/auth/company-session";
import {
  afterCheck, masked, MASK_ATTRIBUTE, MASK_ELEMENT_ATTRIBUTE, MASK_TEXT, UNMASKED,
  type MaskReason, type MaskState,
} from "@/lib/auth/privacy-mask";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8");

const UP = { visible: true, online: true };
const ME = {
  employee: { display_name: "Synthetic Manager", role_label: "Outlet manager" },
  capabilities: ["today.read"],
  scopes: [{ capability: "today.read", scope_kind: "outlet", scope_key: "outlet-a", scope_name: "Outlet A" }],
  outlets: [{ outlet_id: "outlet-a", name: "Outlet A", market: "Synthetic", timezone: "UTC", currency: "SGD" }],
  access_version: 4,
  csrf_token: "synthetic-csrf-token-000000000000",
  // DM-05 (contract 1.3.0): which kind of session this is.
  session_kind: "company",
  session: { idle_expires_at: "2027-01-01T00:30:00+00:00", absolute_expires_at: "2027-01-01T12:00:00+00:00" },
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the mask's rules", () => {
  it("bumps the epoch on every mask", () => {
    const a = masked(UNMASKED, "offline");
    const b = masked(a, "hidden");
    expect([a.epoch, b.epoch]).toEqual([1, 2]);
    expect(b.reason).toBe("hidden");
  });

  it("masks an unmasked page when a check gets no answer, and only then", () => {
    expect(afterCheck(UNMASKED, 0, "network", UP)).toEqual({ kind: "stay", state: { reason: "unreachable", epoch: 1 }, recheck: false });
    expect(afterCheck(UNMASKED, 0, "network", { visible: true, online: false })).toMatchObject({ state: { reason: "offline" } });
    // A server outage is reported by the views, as in DM-04; a good answer changes nothing.
    expect(afterCheck(UNMASKED, 0, "server", UP)).toEqual({ kind: "stay", state: UNMASKED, recheck: false });
    expect(afterCheck(UNMASKED, 0, "ok", UP)).toEqual({ kind: "stay", state: UNMASKED, recheck: false });
  });

  it("reveals only for a good answer to a check started after the last mask, visible and online", () => {
    const m = masked(UNMASKED, "offline");
    expect(afterCheck(m, m.epoch, "ok", UP)).toEqual({ kind: "reveal", state: { reason: null, epoch: m.epoch } });
  });

  it("keeps the mask when validation fails, and says why", () => {
    const m = masked(UNMASKED, "hidden");
    const cases: Array<[Parameters<typeof afterCheck>[2], typeof UP, MaskReason]> = [
      ["server", UP, "unconfirmed"],
      ["network", UP, "unreachable"],
      ["ok", { visible: true, online: false }, "offline"],
      ["server", { visible: true, online: false }, "offline"],
      ["ok", { visible: false, online: true }, "hidden"],
    ];
    for (const [result, page, reason] of cases) {
      const d = afterCheck(m, m.epoch, result, page);
      expect(d.kind).toBe("stay");
      expect(d.state).toEqual({ reason, epoch: m.epoch });
    }
  });

  it("never lets a late answer to an older check reveal; it asks for one more", () => {
    let state: MaskState = UNMASKED;
    const startedBefore = state.epoch; // a check is on its way...
    state = masked(state, "offline"); // ...the connection drops...
    const late = afterCheck(state, startedBefore, "ok", UP); // ...and its answer lands after reconnecting.
    expect(late).toEqual({ kind: "stay", state, recheck: true });
    const fresh = afterCheck(state, state.epoch, "ok", UP);
    expect(fresh.kind).toBe("reveal");
  });

  it("a mask during a check outdates it, even if the page is visible and online again", () => {
    let state = masked(UNMASKED, "offline");
    const started = state.epoch;
    state = masked(state, "hidden");
    expect(afterCheck(state, started, "ok", UP)).toMatchObject({ kind: "stay", recheck: true });
  });
});

describe("the detailed session check", () => {
  it("tells a missing answer from a bad one, and leaves the DM-04 check as it was", async () => {
    expect(await checkSessionDetailed(async () => json(200, ME))).toEqual({ kind: "ok", me: ME });
    expect(await checkSessionDetailed(async () => json(401, {}))).toEqual({ kind: "signed_out" });
    expect(await checkSessionDetailed(async () => { throw new TypeError("offline"); })).toEqual({ kind: "unavailable", cause: "network" });
    expect(await checkSessionDetailed(async () => { throw new DOMException("late", "TimeoutError"); })).toEqual({ kind: "unavailable", cause: "network" });
    expect(await checkSessionDetailed(async () => json(503, {}))).toEqual({ kind: "unavailable", cause: "server" });
    expect(await checkSessionDetailed(async () => json(200, { ...ME, csrf_token: undefined }))).toEqual({ kind: "unavailable", cause: "server" });
    expect(await checkSessionDetailed(async () => new Response("not json", { status: 200 }))).toEqual({ kind: "unavailable", cause: "server" });
    expect(await checkSession(async () => { throw new TypeError("offline"); })).toEqual({ kind: "unavailable" });
    expect(await checkSession(async () => json(503, {}))).toEqual({ kind: "unavailable" });
  });
});

describe("the mask itself", () => {
  it("is always present, marked, live, and empty until it has a reason", () => {
    const html = renderToStaticMarkup(<PrivacyMask reason={null} onRetry={() => {}} />);
    expect(html).toContain(`${MASK_ELEMENT_ATTRIBUTE}=""`);
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("<h1");
  });

  it("uses fixed words only: no figure, outlet, person or currency", () => {
    for (const reason of Object.keys(MASK_TEXT) as MaskReason[]) {
      const html = renderToStaticMarkup(<PrivacyMask reason={reason} onRetry={() => {}} />);
      expect(html).toContain(MASK_TEXT[reason].title.replace("'", "&#x27;"));
      expect(html).toContain("Check again");
      const words = `${MASK_TEXT[reason].title} ${MASK_TEXT[reason].body}`;
      expect(words).not.toMatch(/\d|\$|SGD|outlet|Jurong|Tampines/i);
    }
  });

  it("is styled so that everything else in the page, portals included, is hidden while masked", () => {
    const css = source("components/auth/session-states.css");
    expect(css).toContain(`html[${MASK_ATTRIBUTE}] body > :not([${MASK_ELEMENT_ATTRIBUTE}]) { display: none !important; }`);
    expect(css).toMatch(/html\[data-dm-masked\] \[data-dm-privacy-mask\] \{[^}]*pointer-events: auto;/);
    expect(css).toMatch(/\[data-dm-privacy-mask\] \{ display: none; \}/);
  });
});

describe("the boundary's wiring", () => {
  const boundary = source("components/auth/company-session.tsx");

  it("masks on disconnection and before the page is hidden, frozen or cached", () => {
    for (const listener of [
      'window.addEventListener("offline", onOffline)',
      'window.addEventListener("pagehide", onPageHide)',
      'document.addEventListener("freeze", onFreeze)',
      'document.addEventListener("resume", onResume)',
      'document.addEventListener("visibilitychange", onVisible)',
      'window.addEventListener("pageshow", onPageShow)',
      'window.addEventListener("online", onOnline)',
    ]) expect(boundary).toContain(listener);
    expect(boundary).toContain('if (document.visibilityState === "hidden") maskFor("hidden", true);');
    expect(boundary).toContain('const onPageHide = () => maskFor("hidden", true);');
    expect(boundary).toContain('const onFreeze = () => maskFor("suspended", true);');
    expect(boundary).toContain('maskFor("restored");');
  });

  it("puts the mask up synchronously, and takes it down only after the next commit", () => {
    expect(boundary).toContain("document.documentElement.setAttribute(MASK_ATTRIBUTE, reason);");
    expect(boundary).toContain("flushSync(() => setMaskReason(reason))");
    const removals = boundary.split("document.documentElement.removeAttribute(MASK_ATTRIBUTE)").length - 1;
    expect(removals).toBe(2); // the post-commit reveal, and unmount
    expect(boundary).toMatch(/useLayoutEffect\(\(\) => \{\s*if \(reveals === 0 \|\| mask\.current\.reason !== null\) return;/);
  });

  it("records the epoch before asking, and applies every answer for a confirmed session", () => {
    expect(boundary).toMatch(/const startedEpoch = mask\.current\.epoch;\s*const outcome = await checkSessionDetailed\(\);/);
    expect(boundary).toContain("else settleMask(startedEpoch, outcome.cause);");
    expect(boundary).toContain('if (previous) settleMask(startedEpoch, "ok");');
  });

  it("keeps open evidence open while the mask is used", () => {
    const panel = source("components/today/evidence-panel.tsx");
    expect(panel).toContain("onInteractOutside={(event) => { if (pageMasked()) event.preventDefault(); }}");
    expect(panel).toContain("onEscapeKeyDown={(event) => { if (pageMasked()) event.preventDefault(); }}");
  });
});
