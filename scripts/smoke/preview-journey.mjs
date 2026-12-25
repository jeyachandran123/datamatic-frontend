#!/usr/bin/env node
// DM-03 Today preview journey. Run it through `node scripts/datamatic.mjs preview-journey`,
// which first verifies the workspace and both builds (normal and preview).
//
// SYNTHETIC INTEGRATION, not live business access: the real preview build (Next.js UI,
// same-origin proxy, generated client) talks to the backend's real FastAPI preview harness
// serving versioned synthetic fixtures, on fresh test-owned loopback ports. The harness's
// /harness/v1 controls (scenario, delay, fault) are called directly by this runner only.
// FIXTURE-labelled checks additionally rewrite replies inside the browser (long labels).
// The normal build is started too, against the same harness, to prove it fails closed.
//
// Evidence (screenshots, results.json, contact sheet) goes outside source; server logs go to
// a private run directory and are never part of the evidence.
// Exit: 0 PASS, 1 FAIL, 3 BLOCKED, 2 setup error.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { expectedBrowser, resolvePlaywright, shellExecutable, defaultBrowsersDir } from "./browser.mjs";
import { freePort, isWindows, killTree, sanitise, sleep, startSampler, waitFor } from "./processes.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[++i];
  return out;
}
const opts = parseArgs(process.argv.slice(2));
for (const k of ["frontend-root", "workspace", "backend-root"]) if (!opts[k]) { console.error(`missing --${k}`); process.exit(2); }
const WS = resolve(opts.workspace);
const BE = resolve(opts["backend-root"]);
const BWS = resolve(opts["backend-workspace"] ?? join(BE, "..", "datamatic-build", "backend"));
const BROWSERS = resolve(opts.browsers ?? defaultBrowsersDir(WS));
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const OUT = resolve(opts.out ?? join(dirname(WS), "evidence", `dm03-preview-${STAMP}`));
const LOGS = join(dirname(WS), "dm03-runs", STAMP);
const SHOTS = join(OUT, "screens");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(LOGS, { recursive: true });

const runner = await import(pathToFileURL(join(WS, "scripts", "datamatic.mjs")).href);

const results = {
  runner: "scripts/smoke/preview-journey.mjs",
  kind: "synthetic integration (preview harness, Sample data); not live business access",
  started: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`,
  checks: [], screens: {}, measurements: {}, traffic: {},
};
const check = (id, status, detail, label = "SYNTHETIC") => {
  results.checks.push({ id, label, status, ...(detail === undefined ? {} : { detail }) });
  console.log(`${status.padEnd(7)} [${label}] ${id}${detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 300)}`);
};
const ok = (cond) => (cond ? "PASS" : "FAIL");

// ---------- owned processes ----------
const owned = new Set();
const ports = {};
const taken = new Set();
const baseEnv = () => {
  const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "PATH"];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
};

async function startHarness() {
  const log = join(LOGS, "harness.log");
  const fd = openSync(log, "w");
  const { cmd, args } = runner.harnessCommand(BE, BWS, ports.api);
  const t0 = Date.now();
  const child = spawn(cmd, args, { cwd: BE, env: baseEnv(), stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows });
  owned.add(child.pid);
  await waitFor(async () => (await fetch(`http://127.0.0.1:${ports.api}/health/live`).then((r) => r.ok).catch(() => false)), 120000, "the preview harness");
  return Date.now() - t0;
}

async function startWeb(name, port, env) {
  const log = join(LOGS, `${name}.log`);
  const guard = join(LOGS, `${name}-attempts.jsonl`);
  writeFileSync(guard, "");
  const fd = openSync(log, "w");
  const t0 = Date.now();
  const nextBin = join(WS, "node_modules", ".bin", isWindows ? "next.cmd" : "next");
  const child = spawn(isWindows ? `"${nextBin}"` : nextBin, ["start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: WS, env: { ...env, DATAMATIC_GUARD_LOG: guard }, stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows, shell: isWindows,
  });
  owned.add(child.pid);
  await waitFor(() => /Ready in/.test(readFileSync(log, "utf8")), 120000, `${name} startup`);
  return { ms: Date.now() - t0, guard };
}

const harness = {
  async scenario(outlet_id, body = {}) {
    const r = await fetch(`http://127.0.0.1:${ports.api}/harness/v1/scenario`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ outlet_id, ...body }) });
    if (!r.ok) throw new Error(`harness scenario ${r.status}`);
  },
  async reset() { await fetch(`http://127.0.0.1:${ports.api}/harness/v1/reset`, { method: "POST" }); },
};

// ---------- browser helpers ----------
const VIEWPORTS = {
  360: { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  768: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1, hasTouch: true },
  1024: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 },
  1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  "zoom200": { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2 },
  "zoom200-1280": { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 },
};
const traffic = { blocked_origins: new Set(), preview_paths: {} };
let browser;
const PREVIEW = () => `http://127.0.0.1:${ports.web}`;
const NORMAL = () => `http://127.0.0.1:${ports.normal}`;

async function context(vp, { theme = "light", reducedMotion = "no-preference", origin = PREVIEW() } = {}) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], colorScheme: theme, reducedMotion, serviceWorkers: "block" });
  await ctx.addInitScript((t) => { try { localStorage.setItem("datamatic-theme", t); } catch { /* storage off */ } }, theme);
  await ctx.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { traffic.blocked_origins.add(url.origin.replace(/\d+$/, "port")); return route.abort("blockedbyclient"); }
    if (url.pathname.startsWith("/api/v1/preview/")) traffic.preview_paths[url.pathname] = (traffic.preview_paths[url.pathname] ?? 0) + 1;
    return route.continue();
  });
  return ctx;
}

const settled = (p, timeout = 20000) => p.waitForFunction(() => {
  const main = document.querySelector("main");
  return document.querySelector("#outlet-select") && main && main.getAttribute("aria-busy") === "false" && !document.querySelector("[data-testid=today-loading]");
}, null, { timeout });
async function open(p, query = "") {
  const res = await p.goto(`${PREVIEW()}/preview/today${query}`, { waitUntil: "networkidle" });
  await settled(p);
  return res;
}
const mainText = (p) => p.evaluate(() => document.querySelector("main")?.innerText ?? "");
const panelText = (p) => p.locator("[data-testid=evidence-panel]").innerText();
const activeTrigger = (p) => p.evaluate(() => document.activeElement?.getAttribute("data-evidence-trigger") ?? document.activeElement?.id ?? document.activeElement?.tagName);
/** Radix restores focus in a setTimeout(0) after the panel unmounts: wait (briefly) for it, then report where focus is. */
async function focusAfterClose(p, subject) {
  await p.waitForFunction((s) => document.activeElement?.getAttribute("data-evidence-trigger") === s, subject, { timeout: 2000 }).catch(() => {});
  return activeTrigger(p);
}
async function waitPanel(p) {
  await p.locator("[data-testid=evidence-panel]").waitFor({ state: "visible", timeout: 15000 });
  await p.waitForFunction(() => { const b = document.querySelector("[data-testid=evidence-panel] .dm-panel-body"); return b && b.getAttribute("aria-busy") === "false"; }, null, { timeout: 15000 });
}
const waitPanelClosed = (p) => p.locator("[data-testid=evidence-panel]").waitFor({ state: "detached", timeout: 15000 });
const evidenceParam = (p) => new URL(p.url()).searchParams.get("evidence");
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function shot(p, name, full = false) {
  await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full, animations: "disabled" });
  results.screens[name] = `screens/${name}.png`;
}

// ---------- the journey (1440, light) ----------
async function journeyDesktop() {
  await harness.reset();
  const ctx = await context(1440);
  const p = await ctx.newPage();
  const t = await (async () => { const r = await open(p); return { status: r.status() }; })();
  const text = await mainText(p);
  const top = await p.locator(".dm-topbar").innerText();
  check("Today renders from the preview build", ok(t.status === 200), t);
  check("scope: outlet, today's date and the trading date are separate and visible",
    ok(/Tampines/.test(await p.locator("#outlet-select option:checked").innerText()) && /TUESDAY, 19 JANUARY 2027/i.test(text) && /Trading day Mon, 18 Jan 2027/.test(text)),
    { business: (await p.getByTestId("business-date").innerText()).trim() });
  check("freshness and Sample data label visible", ok(/Updated 07:54 SGT/.test(text) && /Sample data/.test(top)), { freshness: (await p.getByTestId("freshness").innerText()).trim() });
  check("source coverage separate from outlet coverage", ok((await p.getByTestId("source-coverage").innerText()).trim() === "3 of 3 sources current" && (await p.getByTestId("outlet-coverage").innerText()).trim() === "1 of 1 outlet reporting"));
  const net = (await p.getByTestId("net-sales").innerText()).replace(/\s+/g, " ");
  check("figures: SGD 12,480 · +4.0% · SGD +480.00 · 312 covers · SGD 40.00",
    ok(/SGD 12,480/.test(net) && /\+4\.0%/.test(text) && /SGD \+480\.00 vs prior four Mondays/.test(text) && /312/.test(await p.getByTestId("covers").innerText()) && /SGD\s40\.00/.test(await p.getByTestId("average-check").innerText())), { net });
  const chart = await p.getByTestId("sales-chart").innerText();
  check("five-Monday chart: exact labels, zero baseline, current day marked, text table",
    ok(["11,400", "12,300", "11,700", "12,600", "12,480", "21 Dec", "28 Dec", "4 Jan", "11 Jan", "18 Jan", "SGD 0", "Prior average SGD 12,000"].every((s) => chart.includes(s))
      && (await p.locator(".dm-bar-current").count()) === 1
      && (await p.locator("[data-testid=sales-chart] table caption").innerText()).includes("start at zero")));
  await shot(p, "today-1440-light-viewport");

  // Calculation evidence
  await p.getByTestId("view-calculation").click();
  await waitPanel(p);
  const calc = await panelText(p);
  check("calculation: formula, mean, difference, change and four dated inputs",
    ok(/\(Net sales − mean of the previous four Mondays\) ÷ that mean/.test(calc) && /SGD 12,000\.00/.test(calc) && /SGD \+480\.00/.test(calc) && /\+4\.0%/.test(calc)
      && ["Mon, 21 Dec 2026", "Mon, 28 Dec 2026", "Mon, 4 Jan 2027", "Mon, 11 Jan 2027"].every((d) => calc.includes(d))
      && ["SGD 11,400.00", "SGD 12,300.00", "SGD 11,700.00", "SGD 12,600.00"].every((d) => calc.includes(d))),
    { evidence_param: evidenceParam(p) });
  const hl = await p.locator("[data-testid=record-TP-0118] [data-highlighted=true]").allInnerTexts();
  check("source: POS close TP-0118 revision 1, line 07 highlighted with SGD 12,480.00",
    ok(/POS daily close TP-0118 · Revision 1/.test(calc) && hl.length === 1 && /^07\s/.test(hl[0]) && /SGD 12,480\.00/.test(hl[0])), { highlighted: hl });
  check("evidence carries scope, snapshot and UTC timestamps", ok(/Tampines · Mon, 18 Jan 2027 · Asia\/Singapore/.test(calc) && /snap-tampines-20270118-r1/.test(calc) && /UTC\)/.test(calc)));
  await shot(p, "evidence-1440-light");
  await p.keyboard.press("Escape");
  await waitPanelClosed(p);
  check("Escape closes evidence and returns focus to View calculation", ok((await focusAfterClose(p, "metric:change_vs_prior_mondays")) === "metric:change_vs_prior_mondays" && evidenceParam(p) === null));

  // Net sales evidence, explicit close
  await p.getByTestId("net-sales").click();
  await waitPanel(p);
  const netEv = await panelText(p);
  check("net sales evidence: definition and highlighted line 07", ok(/Net sales for the trading day/.test(netEv) && (await p.locator("[data-highlighted=true][data-line='07']").count()) >= 1));
  await p.getByTestId("evidence-close").click();
  await waitPanelClosed(p);
  check("explicit close returns focus to net sales", ok((await focusAfterClose(p, "metric:net_sales")) === "metric:net_sales"));

  // PO evidence
  await p.getByTestId("attention-po-1182").click();
  await waitPanel(p);
  const po = await panelText(p);
  check("PO-1182: order 10, receipt 8, still due 2; promise only from the supplier message",
    ok(/Ordered[\s\S]{0,80}?\b10\b/.test(po) && /Accepted[\s\S]{0,80}?\b8\b/.test(po) && /Still due\s+2/.test(po) && /MSG-3041/.test(po) && /Thursday 21 January/.test(po) && /PO-1182/.test(po) && /GR-2207/.test(po)));
  check("no dispatch or approval actions in evidence", ok((await p.locator("[data-testid=evidence-panel] button").allInnerTexts()).every((b) => !/approve|dispatch|send|order/i.test(b))));
  await p.evaluate(() => history.back());
  await waitPanelClosed(p);
  check("Back closes evidence and returns focus to the PO row", ok((await focusAfterClose(p, "exception:po-1182")) === "exception:po-1182" && evidenceParam(p) === null));

  // Owner filter
  await p.selectOption("#owner-filter", "buyer");
  const rows = await p.locator("[data-testid=attention-list] > li").count();
  check("owner filter narrows to the buyer's row and lives in the URL", ok(rows === 1 && new URL(p.url()).searchParams.get("owner") === "buyer"));
  await p.getByTestId("attention-po-1182").click();
  await waitPanel(p);
  await p.keyboard.press("Escape");
  await waitPanelClosed(p);
  await p.reload({ waitUntil: "networkidle" });
  await settled(p);
  check("filter survives evidence and reload", ok((await p.locator("#owner-filter").inputValue()) === "buyer" && (await p.locator("[data-testid=attention-list] > li").count()) === 1));
  await p.selectOption("#owner-filter", "");
  check("All owners restores three ranked rows", ok((await p.locator("[data-testid=attention-list] > li").allInnerTexts()).map((r) => r.split("\n")[0]).join("|") === "Two units still due|Opening checklist overdue|Stock count needs review"));
  const attn = await p.locator("#attention").innerText();
  check("rows show owner, next step, deadline status and records",
    ok(/Buyer/.test(attn) && /Procurement/.test(attn) && /Thu, 21 Jan/.test(attn) && /Promised/.test(attn) && /07:30 SGT/.test(attn) && /Overdue/.test(attn) && /10:00 SGT/.test(attn) && /Due today/.test(attn) && /14 expected, 12 counted/.test(attn) && /Records: PO-1182, GR-2207, MSG-3041/.test(attn) && /Next:/.test(attn)));

  // In-page links
  await p.locator(".dm-rail a", { hasText: "Needs attention" }).click();
  await sleep(300);
  check("rail in-page link moves to Needs attention and focuses it", ok((await p.evaluate(() => document.activeElement?.id)) === "attention"));

  // Theme toggle
  await p.getByTestId("theme-toggle").click();
  const theme = await p.evaluate(() => document.documentElement.getAttribute("data-theme"));
  check("theme control switches to dark", ok(theme === "dark"));
  await p.getByTestId("theme-toggle").click();
  await ctx.close();
}

async function journeyKeyboard() {
  await harness.reset();
  const ctx = await context(1440);
  const p = await ctx.newPage();
  await open(p);
  await p.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const order = [];
  let found = false;
  for (let i = 0; i < 40; i++) {
    await p.keyboard.press("Tab");
    const a = await p.evaluate(() => ({ t: document.activeElement?.getAttribute("data-evidence-trigger") || document.activeElement?.id || (document.activeElement?.textContent ?? "").trim().slice(0, 24), outline: getComputedStyle(document.activeElement).outlineStyle }));
    order.push(a.t);
    if (a.t === "metric:change_vs_prior_mondays") { found = a; break; }
  }
  check("keyboard: skip link first, then reaches View calculation with a visible focus ring", ok(found && /Skip to Today/.test(order[0]) && found.outline !== "none"), { first: order.slice(0, 6) });
  await p.keyboard.press("Enter");
  await waitPanel(p);
  let trapped = true;
  for (let i = 0; i < 14; i++) {
    await p.keyboard.press("Tab");
    trapped &&= await p.evaluate(() => Boolean(document.activeElement?.closest("[data-testid=evidence-panel]")));
  }
  check("keyboard: Enter opens evidence and focus stays inside it", ok(trapped));
  await p.keyboard.press("Escape");
  await waitPanelClosed(p);
  check("keyboard: Escape returns focus to the invoking control", ok((await focusAfterClose(p, "metric:change_vs_prior_mondays")) === "metric:change_vs_prior_mondays"));
  await p.locator("#owner-filter").focus({ timeout: 5000 }).catch(async (e) => {
    throw new Error(`owner filter not focusable at ${new URL(p.url()).search}: ${(await mainText(p)).slice(0, 120).replace(/\s+/g, " ")} (${e.message.split("\n")[0]})`);
  });
  await p.keyboard.press("ArrowDown");
  await sleep(200);
  const owner = new URL(p.url()).searchParams.get("owner");
  check("keyboard: the owner filter works from the keyboard", ok(owner !== null), { owner });
  await p.selectOption("#owner-filter", "");
  await p.locator("[data-testid=attention-chk-014]").focus({ timeout: 5000 });
  await p.keyboard.press("Enter");
  await waitPanel(p);
  await p.keyboard.press("Escape");
  await waitPanelClosed(p);
  check("keyboard: a row opens with Enter and focus returns to it", ok((await focusAfterClose(p, "exception:chk-014")) === "exception:chk-014"));
  await ctx.close();
}

async function journeyPhone() {
  await harness.reset();
  const ctx = await context(390, { theme: "dark" });
  const p = await ctx.newPage();
  await open(p);
  const row = p.getByTestId("attention-po-1182");
  // The inherited stylesheet scrolls smoothly: move instantly and let it settle before tapping.
  await p.evaluate(() => { const r = document.querySelector("[data-testid=attention-po-1182]").getBoundingClientRect(); window.scrollTo({ top: window.scrollY + r.top - 200, behavior: "instant" }); });
  await sleep(400);
  // The tap may first scroll the row's centre into view: measure where the page is when it lands.
  await p.evaluate(() => document.addEventListener("click", () => { window.__tapY = Math.round(window.scrollY); }, { capture: true, once: true }));
  await row.tap();
  const before = await p.evaluate(() => window.__tapY);
  await waitPanel(p);
  const box = await p.locator("[data-testid=evidence-panel]").boundingBox();
  check("phone: evidence is a full-height sheet", ok(box && Math.round(box.width) === 390 && Math.round(box.height) >= 840), box);
  await p.evaluate(() => history.back());
  await waitPanelClosed(p);
  await sleep(600);
  const after = await p.evaluate(() => Math.round(window.scrollY));
  check("phone: Back restores scroll position and focus to the row", ok(Math.abs(after - before) <= 2 && (await focusAfterClose(p, "exception:po-1182")) === "exception:po-1182"), { before, after });
  await p.getByRole("button", { name: "Open navigation" }).tap();
  await p.locator(".dm-navsheet a", { hasText: "Performance" }).tap();
  await sleep(500);
  check("phone: navigation sheet links work", ok((await p.evaluate(() => document.activeElement?.id)) === "performance" && !(await p.locator(".dm-navsheet").isVisible().catch(() => false))));
  await ctx.close();
}

async function journeyStates() {
  await harness.reset();
  const ctx = await context(1440);
  const p = await ctx.newPage();
  await open(p);

  // missing supplier message
  await harness.scenario("tampines", { scenario: "no_message" });
  await p.reload({ waitUntil: "networkidle" });
  await settled(p);
  const attn = await p.getByTestId("attention-po-1182").innerText();
  check("missing message: promise date gone, two units still outstanding", ok(/Two units still due/.test(attn) && /No date known/.test(attn) && !/21 Jan/.test(attn)));
  await p.getByTestId("attention-po-1182").click();
  await waitPanel(p);
  const po = await panelText(p);
  check("missing message: evidence has no supplier message and says so", ok(!/MSG-3041/.test(po) && /Still due\s+2/.test(po) && /No supplier message supports a delivery date/.test(po) && /-nomsg-r1/.test(po)));
  await p.keyboard.press("Escape");
  await waitPanelClosed(p);
  await harness.reset();

  // denied
  await p.reload({ waitUntil: "networkidle" });
  await settled(p);
  await p.selectOption("#outlet-select", "woodlands");
  await settled(p);
  const denied = await mainText(p);
  check("denied outlet: typed message, no figures from any outlet", ok(/This outlet isn't available to you\./.test(denied) && !/12,480|9,860|Net sales/.test(denied) && (await p.locator("[data-testid=performance-card]").count()) === 0));
  await shot(p, "denied-1440-light");
  for (const outlet of ["woodlands", "atlantis"]) {
    await open(p, `?outlet=${outlet}`);
    check(`direct URL ?outlet=${outlet} is denied the same way`, ok(/This outlet isn't available to you\./.test(await mainText(p))));
  }

  // delayed A, switch to B
  await open(p, "?outlet=jurong-east");
  await harness.scenario("tampines", { delay_ms: 3000 });
  const lateA = [];
  p.on("response", (r) => { if (/today\?outlet_id=tampines/.test(r.url())) lateA.push(r.status()); });
  await p.selectOption("#outlet-select", "tampines");
  await p.getByTestId("today-loading").waitFor({ state: "visible" });
  await shot(p, "loading-1440-light");
  await p.selectOption("#outlet-select", "jurong-east");
  await settled(p);
  await sleep(3800);
  const after = await mainText(p);
  check("delayed outlet A never reappears after switching to B",
    ok((await p.locator("#outlet-select").inputValue()) === "jurong-east" && /9,860/.test(after) && !/12,480/.test(after) && new URL(p.url()).searchParams.get("outlet") === "jurong-east"),
    { tampines_reply_after_switch: lateA.length ? lateA : "aborted before reply" });
  await harness.reset();

  // partial (Jurong East: a comparison day missing, a source missing)
  const partial = await mainText(p);
  check("partial: comparison withheld with coverage, missing day shown, sources 2 of 3",
    ok(/Comparison withheld · 3 of 4 days available/.test(partial) && /No record/.test(partial) && /2 of 3 sources current/.test(partial) && !/%/.test(await p.getByTestId("comparison").innerText())));
  await shot(p, "partial-1440-light");

  // stale → recovered
  await harness.scenario("tampines", { scenario: "stale" });
  await open(p, "?outlet=tampines&owner=buyer");
  const stale = await mainText(p);
  check("stale: figures suppressed, last sync and a retry path shown", ok(/These figures are out of date\./.test(stale) && /18 Jan 2027 at 07:54 SGT/.test(stale) && !/12,480/.test(stale) && (await p.getByTestId("today-retry").isVisible())));
  await shot(p, "stale-1440-light");
  await harness.reset();
  await p.getByTestId("today-retry").click();
  await p.getByTestId("today-recovered").waitFor({ timeout: 15000 });
  await settled(p);
  check("recovered after stale, keeping the owner filter", ok(/12,480/.test(await mainText(p)) && new URL(p.url()).searchParams.get("owner") === "buyer" && (await p.locator("#owner-filter").inputValue()) === "buyer"));
  await shot(p, "recovered-1440-light");

  // malformed, unavailable
  for (const fault of ["malformed", "unavailable"]) {
    await harness.scenario("tampines", { fault });
    await open(p, "?outlet=tampines");
    const txt = await mainText(p);
    const expected = fault === "malformed" ? /Today couldn't be read\./ : /Today is temporarily unavailable\./;
    check(`${fault}: nothing from the reply is shown, retry offered`, ok(expected.test(txt) && !/12,480/.test(txt)));
    await harness.reset();
    await p.getByTestId("today-retry").click();
    await p.getByTestId("today-recovered").waitFor({ timeout: 15000 });
    check(`${fault}: retry recovers`, ok(/12,480/.test(await mainText(p))));
  }

  // offline
  await p.context().setOffline(true);
  await p.selectOption("#outlet-select", "jurong-east");
  await p.getByTestId("today-offline").waitFor({ timeout: 15000 });
  check("offline: says so, shows no figures", ok(!/9,860|12,480/.test(await mainText(p))));
  await shot(p, "offline-1440-light");
  await p.context().setOffline(false);
  const auto = await p.getByTestId("today-recovered").waitFor({ timeout: 6000 }).then(() => true).catch(() => false);
  if (!auto) await p.getByTestId("today-retry").click();
  await p.getByTestId("today-recovered").waitFor({ timeout: 15000 });
  check("offline: recovers when the connection returns", ok(/9,860/.test(await mainText(p))), { automatic: auto });

  // empty and zero covers
  await harness.scenario("tampines", { scenario: "empty" });
  await open(p, "?outlet=tampines");
  check("empty: no trading recorded, nothing estimated", ok(/No trading recorded/.test(await mainText(p)) && (await p.locator("[data-testid=net-sales]").count()) === 0));
  await harness.scenario("tampines", { scenario: "zero_covers" });
  await open(p, "?outlet=tampines");
  const zc = await p.getByTestId("average-check").innerText();
  check("zero covers: average check unavailable with its reason", ok(/Not available/.test(zc) && /No covers were recorded/.test(zc)));

  // revised snapshot: evidence follows the new snapshot, never the old value
  await harness.reset();
  await open(p, "?outlet=tampines&evidence=metric:net_sales");
  await waitPanel(p);
  const r1 = await p.getByTestId("evidence-snapshot").innerText();
  await harness.scenario("tampines", { scenario: "revised" });
  await p.reload({ waitUntil: "networkidle" });
  await settled(p);
  await waitPanel(p);
  const r2 = await p.getByTestId("evidence-snapshot").innerText();
  check("revised data gets a new snapshot ID; evidence is the new snapshot's",
    ok(r1.endsWith("-r1") && r2.endsWith("-r2") && /12,520/.test(await p.getByTestId("net-sales").innerText()) && /SGD 12,520\.00/.test(await panelText(p))), { r1, r2 });
  await harness.reset();
  await ctx.close();
}

// ---------- direct requests ----------
async function directRequests() {
  const get = (base, path, init) => fetch(`${base}${path}`, init).then(async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), body: await r.text() }));
  const P = PREVIEW();
  const today = await get(P, "/api/v1/preview/today?outlet_id=tampines");
  check("preview proxy: allowed call answers with no-store", ok(today.status === 200 && today.cache === "no-store"));
  const refused = await Promise.all([
    get(P, "/api/v1/preview/today?outlet_id=tampines", { method: "POST" }),
    get(P, "/api/v1/preview/today?outlet_id=tampines&debug=1"),
    get(P, "/api/v1/preview/scenario"),
    get(P, "/api/v1/preview/harness/v1/requests"),
    get(P, "/harness/v1/requests"),
  ]);
  check("preview proxy: other methods, keys, paths and the harness controls are 404", ok(refused.every((r) => r.status === 404)), refused.map((r) => r.status));
  const denied = await get(P, "/api/v1/preview/today?outlet_id=woodlands");
  const unknown = await get(P, "/api/v1/preview/today?outlet_id=atlantis");
  check("denied and unknown outlets get the same 403 body shape and wording", ok(denied.status === 403 && unknown.status === 403 && JSON.parse(denied.body).message === JSON.parse(unknown.body).message && !/tampines|jurong/i.test(denied.body)));
  const mismatch = await get(P, "/api/v1/preview/today/evidence?outlet_id=jurong-east&trading_date=2027-01-18&snapshot_id=snap-tampines-20270118-r1&subject=metric:net_sales");
  check("evidence for another outlet's snapshot is refused without data", ok(mismatch.status === 409 && !/12480|TP-0118/.test(mismatch.body)));

  const N = NORMAL();
  const normal = await Promise.all([
    get(N, "/preview/today"),
    get(N, "/api/v1/preview/today?outlet_id=tampines"),
    get(N, "/api/v1/preview/today?outlet_id=tampines", { headers: { "x-datamatic-preview": "1" } }),
    get(N, "/api/v1/preview/outlets"),
    get(N, "/api/backend/preview/today?outlet_id=tampines"),
    get(N, "/harness/v1/requests"),
  ]);
  check("normal build: every preview path fails closed (404), whatever the headers", ok(normal.every((r) => r.status === 404) && normal.every((r) => !/12480|Tampines|TP-0118/.test(r.body))), normal.map((r) => r.status), "REAL");

  const ctx = await context(1440, { origin: N });
  const p = await ctx.newPage();
  const previewCallsBefore = JSON.stringify(traffic.preview_paths);
  await p.goto(`${N}/today`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForURL(/\/login/, { timeout: 15000 }).catch(() => {});
  await sleep(1000);
  const body = await p.evaluate(() => document.body.innerText);
  const protectedView = /\/login/.test(p.url()) || /Checking your session/.test(body);
  check("normal build: signed-out /today stays protected (no figures, no preview call)", ok(protectedView && !/Net sales|12,480|Sample data/.test(body) && JSON.stringify(traffic.preview_paths) === previewCallsBefore), { path: new URL(p.url()).pathname, shows: body.trim().slice(0, 60) }, "REAL");
  await ctx.close();
}

function scanBuilds() {
  const markers = ["TP-0118", "PO-1182", "GR-2207", "MSG-3041", "Tampines", "Jurong East", "Woodlands", "Sample manager", "12480.00", "dm03-synthetic"];
  const scan = (dir) => {
    const hits = {};
    const walk = (d) => {
      for (const n of readdirSync(d)) {
        const f = join(d, n);
        if (n === "cache") continue;
        if (statSync(f).isDirectory()) walk(f);
        else if (/\.(js|html|json|rsc|txt|css|body|meta)$/.test(n)) {
          const t = readFileSync(f, "utf8");
          for (const m of markers) if (t.includes(m)) hits[m] = (hits[m] ?? 0) + 1;
        }
      }
    };
    walk(dir);
    return hits;
  };
  const normal = scan(join(WS, ".next"));
  const preview = scan(join(WS, ".next-preview"));
  const manifest = JSON.parse(readFileSync(join(WS, ".next", "app-path-routes-manifest.json"), "utf8"));
  const routes = Object.values(manifest);
  check("normal build output: no preview route, no fixture data", ok(Object.keys(normal).length === 0 && !routes.some((r) => /preview/.test(r))), { routes, fixture_hits: normal }, "REAL");
  check("preview build output: no fixture data either (it comes only from the harness)", ok(Object.keys(preview).length === 0), { fixture_hits: preview });
}

// ---------- screens, accessibility, measurements ----------
async function measureTargets(p) {
  return p.evaluate(() => {
    const els = [...document.querySelectorAll("button, a[href], select, summary, input")].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && !e.closest(".sr-only") && !e.classList.contains("dm-skip"); });
    const sizes = els.map((e) => { const r = e.getBoundingClientRect(); return { name: (e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; });
    return { controls: sizes.length, under24: sizes.filter((s) => s.w < 24 || s.h < 24), under44: sizes.filter((s) => s.w < 44 || s.h < 44).length };
  });
}

async function contrastScan(p) {
  return p.evaluate(() => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.95) return c; } return parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255 }; };
    const fails = [];
    let min = 99; let checked = 0;
    for (const el of document.querySelectorAll("body *")) {
      if (el.closest(".sr-only")) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === "hidden" || cs.opacity === "0") continue;
      const fg = parse(cs.color); if (!fg) continue;
      const v = ratio(fg, bgOf(el)); checked++;
      const size = parseFloat(cs.fontSize); const bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
      min = Math.min(min, v);
      if (v < need) fails.push({ text: el.textContent.trim().slice(0, 30), ratio: Math.round(v * 100) / 100, need });
    }
    const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const hex = (h) => { const x = h.replace("#", ""); return { r: parseInt(x.slice(0, 2), 16), g: parseInt(x.slice(2, 4), 16), b: parseInt(x.slice(4, 6), 16) }; };
    const pairs = {
      "chart prior vs surface (≥3)": ratio(hex(v("--dm-chart-prior")), hex(v("--dm-surface"))),
      "chart current vs surface (≥3)": ratio(hex(v("--dm-chart-current")), hex(v("--dm-surface"))),
      "focus ring vs canvas (≥3)": ratio(hex(v("--dm-focus")), hex(v("--dm-canvas"))),
      "border-strong vs surface (info)": ratio(hex(v("--dm-border-strong")), hex(v("--dm-surface"))),
    };
    return { checked, min: Math.round(min * 100) / 100, fails: fails.slice(0, 10), pairs: Object.fromEntries(Object.entries(pairs).map(([k, x]) => [k, Math.round(x * 100) / 100])) };
  });
}

async function screens() {
  await harness.reset();
  const matrix = {};
  for (const theme of ["light", "dark"]) {
    for (const w of [360, 390, 768, 1024, 1440]) {
      const ctx = await context(w, { theme });
      const p = await ctx.newPage();
      await p.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
      await open(p);
      await sleep(300);
      await shot(p, `today-${w}-${theme}`, true);
      if (w === 390 || w === 1440) await shot(p, `today-${w}-${theme}-viewport`);
      const row = { overflow_px: await overflow(p), cls: Math.round((await p.evaluate(() => window.__cls)) * 1000) / 1000, targets: await measureTargets(p), contrast: await contrastScan(p) };
      if (w === 390 || w === 1440) {
        await p.getByTestId("view-calculation").click();
        await waitPanel(p);
        await sleep(200);
        await shot(p, `evidence-${w}-${theme}`);
        row.evidence_overflow_px = await overflow(p);
        row.evidence_contrast = await contrastScan(p);
        await p.keyboard.press("Escape");
        await waitPanelClosed(p);
      }
      matrix[`${w}-${theme}`] = row;
      await ctx.close();
    }
  }
  results.measurements.matrix = matrix;
  const rows = Object.entries(matrix);
  check("5 widths × 2 themes: no horizontal overflow (page and evidence)", ok(rows.every(([, r]) => r.overflow_px <= 0 && (r.evidence_overflow_px ?? 0) <= 0)), Object.fromEntries(rows.map(([k, r]) => [k, r.overflow_px])));
  check("touch targets: none under 24×24 (WCAG 2.2 2.5.8)", ok(rows.every(([, r]) => r.targets.under24.length === 0)), Object.fromEntries(rows.map(([k, r]) => [k, r.targets.under24.length])));
  check("text contrast meets AA in both themes", ok(rows.every(([, r]) => r.contrast.fails.length === 0 && (r.evidence_contrast?.fails.length ?? 0) === 0)), Object.fromEntries(rows.map(([k, r]) => [k, r.contrast.min])));
  check("chart marks and focus ring at least 3:1", ok(rows.every(([, r]) => Object.entries(r.contrast.pairs).every(([k, v]) => k.includes("info") || v >= 3))), rows.filter(([k]) => k.startsWith("1440")).map(([k, r]) => [k, r.contrast.pairs]));
  check("layout shift during load under 0.1", ok(rows.every(([, r]) => r.cls < 0.1)), Object.fromEntries(rows.map(([k, r]) => [k, r.cls])));

  // phone states for the contact sheet
  const phone = await context(390);
  const p = await phone.newPage();
  await open(p, "?outlet=woodlands");
  await shot(p, "denied-390-light");
  await harness.scenario("tampines", { scenario: "stale" });
  await open(p, "?outlet=tampines");
  await shot(p, "stale-390-light");
  await harness.reset();
  await p.getByTestId("today-retry").tap();
  await p.getByTestId("today-recovered").waitFor({ timeout: 15000 });
  await shot(p, "recovered-390-light");
  await phone.close();
}

async function zoomMotionLabels() {
  await harness.reset();
  for (const vp of ["zoom200", "zoom200-1280"]) {
    const ctx = await context(vp);
    const p = await ctx.newPage();
    await open(p);
    const o = await overflow(p);
    const menu = await p.getByRole("button", { name: "Open navigation" }).isVisible();
    await p.getByTestId("view-calculation").click();
    await waitPanel(p);
    const eo = await overflow(p);
    await shot(p, `zoom-${vp}`);
    await p.keyboard.press("Escape");
    await waitPanelClosed(p);
    check(`200% zoom (${vp === "zoom200" ? "1440" : "1280"} px window): reflows without horizontal scroll, navigation and evidence work`, ok(o <= 0 && eo <= 0 && menu), { overflow: o, evidence_overflow: eo });
    await ctx.close();
  }

  const rm = await context(1440, { reducedMotion: "reduce" });
  const p = await rm.newPage();
  await open(p);
  await p.getByTestId("view-calculation").click();
  await waitPanel(p);
  const motion = await p.evaluate(() => ({
    panel: getComputedStyle(document.querySelector(".dm-panel")).animationName,
    duration: getComputedStyle(document.documentElement).getPropertyValue("--dm-duration").trim(),
    button: getComputedStyle(document.querySelector(".dm-btn, .dm-figure-btn")).transitionDuration,
  }));
  check("reduced motion: no panel animation, zero transition durations", ok(motion.panel === "none" && motion.duration === "0ms" && parseFloat(motion.button) < 0.001), motion);
  await rm.close();

  for (const w of [360, 1440]) {
    const ctx = await context(w);
    await ctx.route(/\/api\/v1\/preview\/(outlets|today)(\?|$)/, async (route) => {
      const r = await route.fetch();
      const body = await r.json();
      const long = "Tampines Hub Level Three Food Court Kiosk With An Exceptionally Long Outlet Name";
      if (body.outlets) body.outlets = body.outlets.map((o) => (o.outlet_id === "tampines" ? { ...o, name: long } : o));
      if (body.scope) {
        body.scope.outlet_name = long;
        body.attention = body.attention.map((a) => ({ ...a, title: `${a.title} — and a much longer explanation than usual to test wrapping`, next_step: `${a.next_step} once the supervisor on the late shift has confirmed the count`, owner: { ...a.owner, role: `${a.owner.role} (regional, covering two outlets)` } }));
      }
      await route.fulfill({ response: r, json: body });
    });
    const p2 = await ctx.newPage();
    await open(p2);
    const o = await overflow(p2);
    await shot(p2, `long-labels-${w}`, true);
    check(`long labels at ${w}px wrap without clipping or horizontal scroll`, ok(o <= 0), { overflow: o }, "FIXTURE");
    await ctx.close();
  }
}

async function timings() {
  await harness.reset();
  const runs = {};
  for (const [name, vp, cpu] of [["desktop-1440", 1440, 1], ["phone-390", 390, 1], ["phone-390-cpu4x", 390, 4]]) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const ctx = await context(vp);
      const p = await ctx.newPage();
      if (cpu > 1) { const cdp = await ctx.newCDPSession(p); await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu }); }
      await p.addInitScript(() => { window.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); });
      await p.goto(`${PREVIEW()}/preview/today`, { waitUntil: "load" });
      const figure = await p.waitForFunction(() => document.querySelector("[data-testid=net-sales]") && performance.now(), null, { timeout: 30000 }).then((h) => h.jsonValue());
      await sleep(300);
      const nav = await p.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0];
        const fcp = performance.getEntriesByName("first-contentful-paint")[0];
        return { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), fcp: Math.round(fcp?.startTime ?? 0), lcp: Math.round(window.__lcp) };
      });
      samples.push({ ...nav, figures_visible: Math.round(figure) });
      await ctx.close();
    }
    const median = (k) => samples.map((s) => s[k]).sort((a, b) => a - b)[1];
    runs[name] = Object.fromEntries(["ttfb", "fcp", "lcp", "dcl", "load", "figures_visible"].map((k) => [k, median(k)]));
  }
  results.measurements.lab_timings_ms = {
    conditions: "median of 3 cold loads per row; production builds served by `next start` on loopback; headless Chromium shell; no network throttling; CPU throttling only where named; synthetic harness with no added delay; this workstation",
    ...runs,
  };
  check("lab timings recorded", "PASS", runs, "MEASURED");
}

function buildSize() {
  const measure = (dist, page) => {
    const manifest = JSON.parse(readFileSync(join(WS, dist, "app-build-manifest.json"), "utf8"));
    const files = (manifest.pages[page] ?? []).filter((f) => f.endsWith(".js") || f.endsWith(".css"));
    let raw = 0; let gz = 0;
    for (const f of files) { const b = readFileSync(join(WS, dist, f)); raw += b.length; gz += gzipSync(b, { level: 9 }).length; }
    return { files: files.length, raw_kb: Math.round(raw / 102.4) / 10, gzip_kb: Math.round(gz / 102.4) / 10 };
  };
  // Preview pages are named by their page extension in the manifest: page.preview, not page.
  const sizes = {
    "preview /preview/today (Today UI)": measure(".next-preview", "/preview/today/page.preview"),
    "normal /today": measure(".next", "/(app)/today/page"),
    "normal /login": measure(".next", "/(auth)/login/page"),
  };
  results.measurements.build_size = { method: "all JS and CSS files listed for the route in app-build-manifest.json (shared chunks included), raw and gzip -9, measured from the production build output", ...sizes };
  // A route that resolves to no files was not measured: never report it as a size.
  const unmeasured = Object.entries(sizes).filter(([, s]) => s.files === 0).map(([k]) => k);
  check("production build size measured", unmeasured.length ? "FAIL" : "PASS", unmeasured.length ? { unmeasured, sizes } : sizes, "MEASURED");
}

async function contactSheet() {
  const items = [
    ["today-1440-light-viewport", "Today · desktop 1440 · light"],
    ["today-390-light-viewport", "Today · phone 390 · light"],
    ["evidence-1440-light", "Evidence open · desktop · light"],
    ["evidence-1440-dark", "Evidence open · desktop · dark"],
    ["evidence-390-dark", "Evidence open · phone · dark"],
    ["evidence-390-light", "Evidence open · phone · light"],
    ["stale-1440-light", "Stale · figures suppressed"],
    ["denied-390-light", "Denied outlet · phone"],
    ["recovered-1440-light", "Recovered after retry"],
    ["today-1440-dark-viewport", "Today · desktop · dark"],
  ].filter(([n]) => existsSync(join(SHOTS, `${n}.png`)));
  const cells = items.map(([n, label]) => `<figure><img src="data:image/png;base64,${readFileSync(join(SHOTS, `${n}.png`)).toString("base64")}"/><figcaption>${label}</figcaption></figure>`).join("");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#e9eee9;font:14px system-ui"><h1 style="font-size:18px;margin:0 0 4px">Datamatic DM-03 · Today preview · contact sheet</h1><p style="margin:0 0 16px;color:#3f5753">Sample data only (synthetic preview harness). Captured ${new Date().toISOString().slice(0, 16)}Z.</p><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:16px;align-items:start">${cells}</div><style>figure{margin:0;background:#fff;padding:8px;border-radius:8px}img{width:100%;display:block;border:1px solid #d9e2dd;max-height:900px;object-fit:contain;object-position:top}figcaption{padding-top:6px;color:#162f2c;font-weight:600}</style></body></html>`;
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.route("**/*", (r) => (r.request().url().startsWith("data:") ? r.continue() : r.abort()));
  const p = await ctx.newPage();
  await p.setContent(html, { waitUntil: "load" });
  await p.screenshot({ path: join(OUT, "contact-sheet.png"), fullPage: true });
  results.screens.contact_sheet = "contact-sheet.png";
  await ctx.close();
}

// ---------- main ----------
async function main() {
  const expected = expectedBrowser(WS);
  const exe = shellExecutable(BROWSERS, expected.revision);
  if (!existsSync(exe)) { check("browser present (locked revision, project-local)", "BLOCKED", { setup: "node scripts/datamatic.mjs browser" }); return 3; }
  for (const k of ["api", "web", "normal", "deadProxy"]) ports[k] = await freePort(taken);
  const sampler = startSampler({ api: () => ports.api, web: () => ports.web, normal: () => ports.normal });
  let code = 0;
  try {
    results.timings = { harness_start_ms: await startHarness() };
    const preview = await startWeb("preview-web", ports.web, runner.previewServerEnv(WS, ports.api));
    const normalEnv = { ...runner.scrubbedEnv(WS, { allowPorts: [ports.api] }), NODE_ENV: "production", DATAMATIC_BACKEND_URL: `http://127.0.0.1:${ports.api}` };
    const normal = await startWeb("normal-web", ports.normal, normalEnv);
    results.timings.preview_web_start_ms = preview.ms;
    results.timings.normal_web_start_ms = normal.ms;

    const pw = resolvePlaywright(WS).load();
    browser = await pw.chromium.launch({
      executablePath: exe,
      proxy: { server: `http://127.0.0.1:${ports.deadProxy}`, bypass: "127.0.0.1" },
      args: ["--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    results.browser = { name: expected.name, revision: expected.revision, version: browser.version() };
    check("browser: the locked headless shell revision", ok(browser.version() === expected.browserVersion), results.browser, "REAL");

    for (const [name, fn] of [["journey (desktop)", journeyDesktop], ["journey (keyboard)", journeyKeyboard], ["journey (phone)", journeyPhone], ["states", journeyStates], ["direct requests", directRequests], ["screens", screens], ["zoom, motion, labels", zoomMotionLabels], ["timings", timings]]) {
      try { await fn(); } catch (error) { check(`${name} completed`, "FAIL", { error: sanitise(error?.message ?? String(error)).split("\n")[0].slice(0, 300) }); }
    }
    scanBuilds();
    buildSize();
    await contactSheet();

    const guard = (f) => readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    const attempts = [...guard(preview.guard), ...guard(normal.guard)].filter((e) => e.kind !== "loaded");
    const external = attempts.filter((e) => e.target === "external");
    results.traffic.web_servers = { attempts: attempts.length, external_attempts: external.length, allowed: attempts.filter((e) => e.verdict === "allowed").length, loopback_ports_contacted: [...new Set(attempts.filter((e) => e.verdict === "allowed").map((e) => (e.port === ports.api ? "harness" : e.port)))] };
    results.traffic.browser = { blocked_other_origins: [...traffic.blocked_origins], preview_paths: traffic.preview_paths };
    check("web servers made no external connection; only the harness port was allowed", ok(external.length === 0 && results.traffic.web_servers.loopback_ports_contacted.every((x) => x === "harness")), results.traffic.web_servers, "REAL");
    check("browser reached only the app's own origin", ok(traffic.blocked_origins.size === 0), results.traffic.browser.blocked_other_origins, "REAL");
  } catch (error) {
    check("runner completed", "FAIL", { error: sanitise(error?.message ?? String(error)).slice(0, 400) });
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const pid of owned) killTree(pid);
    const seen = await sampler.stop();
    if (sampler.available) {
      results.traffic.netstat = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, [...v.outbound].map((d) => d.replace(String(ports.api), "harness-port"))]));
      const ext = Object.values(results.traffic.netstat).flat().filter((d) => d === "EXTERNAL");
      check("netstat: no external connection from the harness or either web server", ok(ext.length === 0), results.traffic.netstat, "REAL");
    }
    await sleep(500);
    const left = await Promise.all(Object.entries(ports).filter(([k]) => k !== "deadProxy").map(async ([k, port]) => [k, await fetch(`http://127.0.0.1:${port}/`).then(() => "still answering").catch(() => "closed")]));
    check("cleanup: every process this run started is stopped", ok(left.every(([, s]) => s === "closed")), Object.fromEntries(left), "REAL");
    results.finished = new Date().toISOString();
    const counts = results.checks.reduce((a, c) => ({ ...a, [c.status]: (a[c.status] ?? 0) + 1 }), {});
    results.summary = counts;
    code = counts.FAIL ? 1 : counts.BLOCKED ? 3 : 0;
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    console.log(`\n${JSON.stringify(counts)}\nevidence: ${sanitise(OUT)}\nprivate logs: ${sanitise(LOGS)}`);
  }
  return code;
}

process.exitCode = await main();
