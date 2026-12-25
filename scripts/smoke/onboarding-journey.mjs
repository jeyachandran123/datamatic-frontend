#!/usr/bin/env node
// DM-05 onboarding journey (05-F): a fresh installation set up end to end through the production
// build, the API, PostgreSQL and the local OpenID Connect issuer (Keycloak, HTTPS, TOTP). All of
// it is run-owned and on loopback: `stack up --identity --onboarding` starts PostgreSQL, the API
// (with the test credential adapter) and the issuer, and seeds people without any grant; this
// runner starts `next start` behind an HTTPS front with the run's certificate and drives the
// locked headless shell (fresh profile, never a personal one).
//
// Journey: start empty; refuse sign-in before the operator designates anyone; designate; race
// two claims on two sessions; build the organisation and grants through Setup (owners, a
// deactivated owner, a missing owner, duplicate names across scopes); a stale edit, an outage
// and an offline save with retry; resume after an API restart and after a new sign-in; preview,
// confirm and reconcile mappings (100 eligible with incomplete coverage, then 140, and a replay
// leaves 140) with Today unchanged; configure channels, expire and renew one, revoke one while a
// delayed check is in flight; manager, IT and steward limits through both UI and API; an offline
// outlet transfer that leaves no prior-outlet data. Screens at 360, 390, 768, 1024 and 1440 in
// both themes, contact sheets, accessibility probes, bundle sizes and timings.
//
// DM-05R adds (labelled NEW): every Setup editor opened by an eligible user and scanned with the
// locked axe-core in its initial, invalid, corrected and saved states (the form's fields asserted
// visible first, or the scan fails); keyboard-only use of the owner picker, error summaries and
// confirmation; focus return; the page's own network traffic, storage and HTML showing no people
// directory for a connection-only IT administrator; a delayed picker reply after a scope change;
// owner review after a transfer; a permission lost between lookup and save; sticky bars that
// never cover the focused field, the errors or the last row at 360 to 1440 px, 200% zoom,
// reduced motion and long names; and the owner-picker screenshots at 390 and 1440 px.
//
// DM-05A section 05A.0 adds (labelled NEW-05A): a delegated administrator searching for people
// who have no access anywhere gets exactly the answer a name nobody has gets, on the page, in
// the API's bodies and by ID; empty states that speak only of the viewer's scope; and an outlet
// whose owner moved elsewhere, flagged without any write and corrected through its own picker.
//
// Passwords and TOTP seeds are read from the run's secrets and only typed into the issuer's own
// pages; no code, seed, password, token, cookie, CSRF value or credential handle is printed,
// written to evidence or photographed. Exit: 0 PASS, 1 FAIL, 3 BLOCKED, 2 setup error.

import { spawnSync } from "node:child_process";
import { createHash, createHmac, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { expectedBrowser, installedRevisions, resolvePlaywright, shellExecutable, defaultBrowsersDir } from "./browser.mjs";
import { freePort, isWindows, killTree, portIsFree, sanitise, sleep, waitFor } from "./processes.mjs";
import { summaryLine, tally } from "./results.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[++i];
  return out;
}
const opts = parseArgs(process.argv.slice(2));
for (const k of ["frontend-root", "workspace", "backend-root"]) {
  if (!opts[k]) { console.error(`missing --${k}`); process.exit(2); }
}
const FE = resolve(opts["frontend-root"]);
const WS = resolve(opts.workspace);
const BE = resolve(opts["backend-root"]);
const BWS = resolve(opts["backend-workspace"] ?? join(BE, "..", "datamatic-build", "backend"));
const BROWSERS = resolve(opts.browsers ?? defaultBrowsersDir(WS));
const OUT = resolve(opts.out ?? join(dirname(WS), "evidence", `onboarding-journey-${new Date().toISOString().replace(/[:.]/g, "-")}`));
const PY = join(BWS, ".venv", isWindows ? "Scripts" : "bin", isWindows ? "python.exe" : "python");

const results = {
  runner: "scripts/smoke/onboarding-journey.mjs", started: new Date().toISOString(), node: process.version,
  platform: `${process.platform}-${process.arch}`, checks: [], timings: {}, screenshots: [], a11y: {}, matrix: [], providers: {},
  axe: {}, dm05r: { network: {}, lookups: [], keyboard: {}, focus: {}, layout: [], motion: [], storage: {}, refusals: {} },
  dm05r_f: { matrix: [], owner_states: {}, network: {}, bodies: {} },
};
/** A request list with every opaque selection masked (os_, oo_, ga_ never leave in evidence). */
const maskSelections = (list) => [...new Set(list.map((x) => x.replace(/\b(os|oo|ga)_[0-9a-f]{40}\b/g, "$1_<selection>")))].sort();
const T0 = Date.now();
const check = (id, status, detail, label = "REAL") => {
  results.checks.push({ id, label, status, ...(detail === undefined ? {} : { detail }) });
  console.log(`${status.padEnd(7)} [${label}] ${id}${detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 300)}`);
};
const ok = (cond) => (cond ? "PASS" : "FAIL");
/** One section: a thrown error fails that section and the journey goes on where it can. */
const AUDIT = { actions: new Set(), leaked: false, records: 0 };
function collectAudit() {
  if (!RUN) return;
  const records = stack(["audit"]).value?.records ?? [];
  for (const r of records) AUDIT.actions.add(r.action);
  AUDIT.records = Math.max(AUDIT.records, records.length);
  if (/test-cred:|@example\.test/.test(JSON.stringify(records))) AUDIT.leaked = true;
  results.audit = records.slice(-80);
}
async function section(name, fn) {
  const t = Date.now();
  try { return await fn(); } catch (error) {
    const lines = sanitise(String(error?.message ?? error)).split("\n");
    const waiting = lines.find((l) => /waiting for|locator\(/.test(l))?.trim().slice(0, 200) ?? null;
    const at = /onboarding-journey\.mjs:(\d+)/.exec(String(error?.stack ?? ""))?.[1] ?? null;
    const pages = [];
    for (const pg of PAGES) {
      if (pg.isClosed()) continue;
      try {
        const u = new URL(pg.url());
        if (u.origin !== WEB) { pages.push({ origin: u.origin === IDP ? "issuer" : "other" }); continue; }
        const file = `fail-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${pages.length}.png`;
        await pg.screenshot({ path: join(OUT, file), timeout: 5000 }).catch(() => {});
        pages.push({ path: u.pathname + u.search, file });
      } catch { /* closed meanwhile */ }
    }
    check(`${name}: completed`, "FAIL", { error: lines[0].slice(0, 400), waiting, line: at, pages: pages.slice(-4) });
    return null;
  } finally { results.timings[`section_${name}_ms`] = Date.now() - t; collectAudit(); }
}

const MARKERS = new Set();
const mark = (...values) => { for (const v of values) if (typeof v === "string" && v.length >= 8) MARKERS.add(v); };

// ---------- the backend's stack commands ----------
const baseEnv = () => {
  const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA",
    "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "PATH", "PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
};
let RUN = null;
const stackLog = [];
function stack(args, { timeout = 900000 } = {}) {
  const t = Date.now();
  const full = [...args.slice(0, 1), ...(RUN && !["up", "preflight"].includes(args[0]) ? ["--run", RUN] : []), ...args.slice(1)];
  const r = spawnSync(PY, ["-I", join(BE, "scripts", "datamatic.py"), "--workspace", BWS, "stack", ...full], {
    cwd: BE, env: baseEnv(), encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  const ms = Date.now() - t;
  stackLog.push({ at_ms: t - T0, command: `stack ${full.filter((a) => !a.startsWith("https://")).join(" ")}`, exit: r.status, ms });
  const out = r.stdout ?? "";
  const start = out.search(/^\{\s*$/m);
  let value = null;
  try { value = start >= 0 ? JSON.parse(out.slice(start)) : null; } catch { value = null; }
  return { exit: r.status, value, ms, error: r.status === 0 ? null : sanitise((r.stderr || out).slice(-800)) };
}

// ---------- the web app and its HTTPS front ----------
const owned = new Set();
const ports = {};
let WEB = null;
let IDP = null;
async function startWeb(apiPort) {
  const log = join(OUT, "web-run.log");
  const guard = join(OUT, "web-attempts.jsonl");
  writeFileSync(guard, "");
  const fd = openSync(log, "w");
  const t0 = Date.now();
  const child = spawn(process.execPath, [join(FE, "scripts", "datamatic.mjs"), "--workspace", WS, "start", "--port", String(ports.next)], {
    cwd: FE,
    env: { ...baseEnv(), DATAMATIC_BACKEND_URL: `http://127.0.0.1:${apiPort}`, DATAMATIC_HEALTH_CHECK: "ready", DATAMATIC_GUARD_LOG: guard, DATAMATIC_WEB_ORIGIN: WEB },
    stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows,
  });
  owned.add(child.pid);
  await waitFor(() => /Ready in/.test(readFileSync(log, "utf8")), 120000, "web startup");
  return { pid: child.pid, ms: Date.now() - t0 };
}
function startFront(cert, key) {
  const log = join(OUT, "front.log");
  writeFileSync(log, "");
  const server = createHttpsServer({ cert, key, minVersion: "TLSv1.2" }, (req, res) => {
    const t0 = Date.now();
    const upstream = httpRequest({ host: "127.0.0.1", port: ports.next, method: req.method, path: req.url, headers: { ...req.headers, "x-forwarded-proto": "https" } }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
      up.on("end", () => appendFileSync(log, `${new Date().toISOString()} ${req.method} ${req.url.split("?")[0]} ${up.statusCode} ${Date.now() - t0}ms\n`));
    });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  return new Promise((r) => server.listen({ port: ports.web, host: "127.0.0.1" }, () => r(server)));
}
function rawApi(path) {
  return new Promise((r) => {
    const req = httpRequest({ host: "127.0.0.1", port: ports.api, path, method: "GET" }, (res) => { res.resume(); res.on("end", () => r(res.statusCode)); });
    req.on("error", () => r(null));
    req.setTimeout(8000, () => req.destroy());
    req.end();
  });
}

// ---------- TOTP ----------
const lastStep = {};
function totpAt(seed, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", Buffer.from(seed, "utf8")).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}
async function freshCode(user) {
  for (;;) {
    const now = Date.now() / 1000;
    const step = Math.floor(now / 30);
    const left = (step + 1) * 30 - now;
    if ((lastStep[user.username] ?? -1) < step && left > 4) { lastStep[user.username] = step; return totpAt(user.totp_seed, step); }
    await sleep(Math.ceil(left * 1000) + 250);
  }
}

// ---------- browser ----------
const WIDTHS = [1440, 1024, 768, 390, 360];
const VIEW = {
  1440: { width: 1440, height: 900 }, 1024: { width: 1024, height: 768 }, 768: { width: 768, height: 1024 },
  390: { width: 390, height: 844 }, 360: { width: 360, height: 780 },
};
const traffic = { destinations: {}, blocked: [] };
let browser = null;
let front = null;
const stray = [];
const pageErrors = [];
const PAGES = [];
process.on("unhandledRejection", (e) => { stray.push(String(e?.message ?? e).split("\n")[0].slice(0, 300)); });
async function newContext(width = 1440, theme = "light") {
  const ctx = await browser.newContext({ viewport: VIEW[width], colorScheme: theme, serviceWorkers: "block" });
  ctx.on("page", (pg) => PAGES.push(pg));
  ctx.on("page", (pg) => pg.on("pageerror", (e) => {
    if (new URL(pg.url()).origin === WEB) pageErrors.push(sanitise(String(e?.message ?? e).split("\n")[0].slice(0, 200)));
  }));
  await ctx.addInitScript((t) => { try { if (!localStorage.getItem("datamatic-theme")) localStorage.setItem("datamatic-theme", t); } catch { /* ignore */ } }, theme);
  await ctx.route("**/*", (route) => {
    const origin = new URL(route.request().url()).origin;
    const k = origin === WEB ? "web" : origin === IDP ? "issuer" : origin;
    traffic.destinations[k] = (traffic.destinations[k] ?? 0) + 1;
    if (origin === WEB || origin === IDP) return route.fallback();
    traffic.blocked.push(origin);
    return route.abort();
  });
  return ctx;
}
/** Screens of the web app only (never the issuer's): every width, both themes. ``viewport`` captures what is
 * on screen instead of the full page; ``at`` is the element brought to the middle of it first. */
async function shots(page, name, widths = WIDTHS, { viewport = false, at = null } = {}) {
  if (new URL(page.url()).origin !== WEB) throw new Error("refusing to photograph a page outside the web app");
  const original = page.viewportSize();
  for (const width of widths) {
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize(VIEW[width]);
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      if (at) await page.evaluate((q) => document.querySelector(q)?.scrollIntoView({ block: "center" }), at);
      await sleep(250);
      const file = `${name}-${width}-${theme}.png`;
      await page.screenshot({ path: join(OUT, file), fullPage: !viewport && width <= 390 });
      results.screenshots.push(file);
    }
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await page.setViewportSize(original);
}
const STATE_WIDTHS = [1440, 390];
const sessionCookie = async (ctx) => (await ctx.cookies(WEB)).find((c) => c.name === "__Host-datamatic_session") ?? null;
const pageJson = (page, path, init = {}) => page.evaluate(async ([p, i]) => {
  const r = await fetch(p, { cache: "no-store", credentials: "same-origin", ...i });
  let body = null; try { body = await r.json(); } catch { body = null; }
  return { status: r.status, body };
}, [path, init]);
/** This script's own API calls carry this header (the proxy drops it) so they are never counted as the page's traffic. */
const PROBE_HEADER = "x-dm-journey-probe";
/** One API call through the web app's proxy, as the page's own session (CSRF on writes). */
async function api(page, method, path, body) {
  const session = await pageJson(page, "/api/auth/session");
  const csrf = session.body?.csrf_token;
  mark(csrf);
  const r = await pageJson(page, `/api/backend/${path}`, method === "GET" ? { headers: { [PROBE_HEADER]: "1" } } : {
    method, headers: { "content-type": "application/json", "x-datamatic-csrf": csrf ?? "", [PROBE_HEADER]: "1" }, body: JSON.stringify(body ?? {}),
  });
  ALL_TEXT.push(JSON.stringify(r.body ?? ""));
  return r;
}
const ALL_TEXT = [];

/** Company sign-in through the issuer's pages; `start` is where the browser first goes. */
async function signIn(page, user, { start } = {}) {
  let callbackUrl = null;
  const seen = (req) => { if (req.url().startsWith(`${WEB}/api/auth/callback`)) callbackUrl = req.url(); };
  page.on("request", seen);
  if (start) {
    await page.goto(`${WEB}${start}`, { waitUntil: "networkidle" });
    await page.waitForURL((u) => u.pathname === "/login", { timeout: 30000 });
  } else {
    await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
  }
  const loginResponse = page.waitForResponse((r) => r.url() === `${WEB}/api/auth/login`, { timeout: 30000 });
  await page.getByTestId("company-sign-in").click();
  const lr = await loginResponse.catch(() => null);
  for (const c of (lr ? (await lr.headerValue("set-cookie")) ?? "" : "").split("\n")) {
    const m = /__Host-datamatic_signin=([A-Za-z0-9_-]{43})/.exec(c);
    if (m) mark(m[1]);
  }
  await page.waitForSelector("#password", { timeout: 30000 });
  if (await page.$("#username")) await page.fill("#username", user.username);
  await page.fill("#password", user.password);
  await page.click("#kc-login");
  await page.waitForSelector("#otp", { timeout: 30000 });
  await page.fill("#otp", await freshCode(user));
  await page.click("#kc-login");
  await page.waitForURL((u) => u.origin === WEB && !u.pathname.startsWith("/api/"), { timeout: 60000 }).catch(async () => {
    const at = await page.evaluate(() => ({ title: (document.querySelector("#kc-page-title")?.textContent ?? document.title).trim().slice(0, 80) })).catch(() => null);
    throw new Error(`sign-in for ${user.username} stopped at the issuer: ${JSON.stringify(at)}`);
  });
  await page.waitForLoadState("networkidle").catch(() => {});
  page.off("request", seen);
  if (callbackUrl) { const u = new URL(callbackUrl); mark(u.searchParams.get("code"), u.searchParams.get("state")); }
  mark((await sessionCookie(page.context()))?.value);
  const url = new URL(page.url());
  return { path: url.pathname, search: url.search, state: url.searchParams.get("state") };
}
async function person(username, { width = 1440, theme = "light", start } = {}) {
  const ctx = await newContext(width, theme);
  const page = await ctx.newPage();
  const landed = await signIn(page, USERS[username], { start });
  return { ctx, page, landed };
}

// ---------- Setup helpers ----------
const sel = (id) => `[data-testid="${id}"]`;
async function wizard(page, step) {
  if (step) await page.goto(`${WEB}/setup?step=${step}`, { waitUntil: "networkidle" });
  await page.waitForSelector(sel("setup-root"), { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="setup-loading"]'), null, { timeout: 30000 }).catch(() => {});
  await sleep(300);
}
/** Confirms the open change with a reason; returns the API's status for the write. */
async function confirm(page, reason) {
  await page.waitForSelector(sel("confirm-change"), { timeout: 15000 });
  if (reason) await page.selectOption(sel("confirm-reason"), reason);
  const response = page.waitForResponse((r) => r.url().includes("/api/backend/setup/") && r.request().method() === "POST", { timeout: 30000 });
  await page.click(sel("confirm-submit"));
  const r = await response;
  if (r.status() === 200) await page.waitForSelector(sel("confirm-change"), { state: "detached", timeout: 15000 }).catch(() => {});
  return r.status();
}
async function a11y(page, name) {
  const probe = await page.evaluate(() => {
    const visible = (el) => !el.closest('[aria-hidden="true"]') && el.getClientRects().length > 0;
    const fields = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")].filter(visible);
    const unlabeled = fields.filter((f) => !(f.labels?.length) && !f.getAttribute("aria-label") && !f.getAttribute("aria-labelledby")).map((f) => f.getAttribute("data-testid") ?? f.id ?? f.tagName);
    const buttons = [...document.querySelectorAll("button, a[href]")].filter(visible);
    const unnamed = buttons.filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label") && !b.getAttribute("title")).map((b) => b.getAttribute("data-testid") ?? b.tagName);
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    const duplicates = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
    const describedMissing = [...document.querySelectorAll("[aria-describedby]")].flatMap((e) => e.getAttribute("aria-describedby").split(/\s+/)).filter((id) => id && !document.getElementById(id));
    return { fields: fields.length, unlabeled, unnamed, duplicates, describedMissing, h1: document.querySelectorAll("h1").length, lang: document.documentElement.lang };
  });
  results.a11y[name] = probe;
  return probe.unlabeled.length === 0 && probe.unnamed.length === 0 && probe.duplicates.length === 0 && probe.describedMissing.length === 0 && probe.h1 >= 1 && Boolean(probe.lang);
}


// ---------- DM-05R: open forms, axe, keyboard, network and layout ----------
/** The locked axe-core from the approved install (it arrives with eslint-plugin-jsx-a11y); null when absent. */
const AXE = (() => {
  try {
    const store = join(WS, "node_modules", ".pnpm");
    const dir = readdirSync(store).filter((d) => /^axe-core@\d/.test(d)).sort().pop();
    if (!dir) return null;
    return { version: dir.slice("axe-core@".length), source: readFileSync(join(store, dir, "node_modules", "axe-core", "axe.min.js"), "utf8") };
  } catch { return null; }
})();
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const $sel = (s) => (/^[[.#]/.test(s) ? s : sel(s));
async function axeRun(page) {
  if (!(await page.evaluate(() => typeof window.axe === "object"))) {
    // Through the DevTools protocol, as a console would: the page's CSP is left as it is.
    const cdp = await page.context().newCDPSession(page);
    const injected = await cdp.send("Runtime.evaluate", { expression: AXE.source, returnByValue: false });
    await cdp.detach().catch(() => {});
    if (injected.exceptionDetails) throw new Error("axe-core could not be loaded into the page");
  }
  return page.evaluate(async (tags) => {
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations", "incomplete"] });
    return {
      violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, targets: v.nodes.slice(0, 4).map((n) => n.target.join(" ")) })),
      incomplete: r.incomplete.map((v) => ({ id: v.id, nodes: v.nodes.length,
        why: [...new Set(v.nodes.map((n) => n.any?.[0]?.data?.messageKey ?? (n.any?.[0]?.message ?? "").slice(0, 60)))].slice(0, 6),
        targets: v.nodes.slice(0, 6).map((n) => n.target.join(" ").slice(0, 80)) })),
      passes: r.passes.length,
    };
  }, AXE_TAGS);
}
/** One open editor, scanned in both themes. Its fields and controls must be visible first, or the check fails. */
async function scanForm(page, id, expect, note) {
  await settleScroll(page); // a just-opened form may still be scrolling into view
  const missing = [];
  for (const s of expect) if (!(await page.locator($sel(s)).first().isVisible().catch(() => false))) missing.push(s);
  if (missing.length) { check(`DM-05R.A ${id}: ${note}`, "FAIL", { form_absent: missing }, "NEW"); return false; }
  if (!AXE) { check(`DM-05R.A ${id}: ${note}`, "BLOCKED", { reason: "axe-core is not in the locked install" }, "NEW"); return false; }
  const themes = {};
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await sleep(200);
    themes[theme] = await axeRun(page);
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  const probe = await a11y(page, `r5-${id}`);
  results.axe[id] = { note, expect, light: themes.light, dark: themes.dark };
  // DM-05R-F: unique form states and scan invocations, counted per theme.
  const scans = (results.dm05r_f.scans ??= { invocations: { light: 0, dark: 0 }, states: [] });
  scans.invocations.light += 1;
  scans.invocations.dark += 1;
  if (!scans.states.includes(id)) scans.states.push(id);
  const violations = [...themes.light.violations, ...themes.dark.violations];
  check(`DM-05R.A ${id}: ${note}; the expected fields are visible, axe ${AXE.version} (WCAG 2.2 A/AA rules) finds no violation in either theme and the label, name and ID probe passes`,
    ok(violations.length === 0 && probe), { light: themes.light.violations, dark: themes.dark.violations, needs_review: [...new Set([...themes.light.incomplete, ...themes.dark.incomplete].map((v) => v.id))], probe: probe ? "pass" : results.a11y[`r5-${id}`] }, "NEW");
  return violations.length === 0 && probe;
}
/** After a failed submit: the summary has focus and is announced; its links reach fields; each invalid field names its message. */
async function errorWiring(page) {
  return page.evaluate(() => {
    const summary = document.querySelector('[data-testid="error-summary"]');
    const links = [...(summary?.querySelectorAll("a") ?? [])].map((a) => (a.getAttribute("href") ?? "").slice(1));
    const invalid = [...document.querySelectorAll('[aria-invalid="true"]')].map((el) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/)
      .map((i) => document.getElementById(i)).some((m) => m?.classList.contains("dm-field-error") && (m.textContent ?? "").trim().length > 3));
    return { summary_focused: Boolean(summary) && document.activeElement === summary, role: summary?.getAttribute("role") ?? null, links: links.length,
      links_resolve: links.every((id) => id && document.getElementById(id)), invalid_fields: invalid.length, invalid_named: invalid.every(Boolean) };
  });
}
const wiringOk = (w) => w.summary_focused && w.role === "alert" && w.links > 0 && w.links_resolve && w.invalid_named;
/** From the focused summary: Tab to its first link, Enter, and focus lands on that field. */
async function summaryLinkByKeyboard(page) {
  const target = await page.evaluate(() => (document.querySelector('[data-testid="error-summary"] a')?.getAttribute("href") ?? "").slice(1));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await sleep(200);
  return { target_kind: target.replace(/^.*-/, ""), landed: await page.evaluate((t) => Boolean(t) && document.activeElement?.id === t, target) };
}
const focusedId = (page) => page.evaluate(() => { const el = document.activeElement; return !el || el === document.body ? null : (el.getAttribute("data-testid") || el.id || el.tagName); });
/** Tab (or Shift+Tab) until the control with this test ID has focus; each stop records whether its focus is visible. */
async function tabTo(page, testid, { back = false, max = 60 } = {}) {
  const stops = [];
  for (let i = 1; i <= max; i += 1) {
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow !== "none" && cs.boxShadow !== "");
      return { id: el.getAttribute("data-testid") || el.id || el.tagName, label: (el.closest("label")?.textContent ?? "").trim().slice(0, 40), ring, focus_visible: el.matches(":focus-visible") };
    });
    if (at) stops.push({ id: at.id, ring: at.ring, focus_visible: at.focus_visible });
    if (at && (at.id === testid || at.label === testid)) return { presses: i, stops };
  }
  return { presses: -1, stops };
}
/** Choose a select's option by typing its label, as a keyboard user does. */
async function typeOption(page, testid, value) {
  const label = await page.$eval(sel(testid), (s, v) => [...s.options].find((o) => o.value === v)?.textContent ?? "", value);
  await page.keyboard.type(label, { delay: 15 });
  await sleep(150);
  return (await page.$eval(sel(testid), (s) => s.value)) === value;
}
/** The page's own requests to the API proxy (never this script's probes), as "METHOD path". */
function recordApi(page) {
  const seen = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.origin === WEB && u.pathname.startsWith("/api/backend/") && !r.headers()[PROBE_HEADER]) seen.push(`${r.method()} ${u.pathname.slice("/api/backend/".length)}`);
  });
  return seen;
}
/** Owner-lookup replies the page itself received: status and field names only (never the names or IDs). */
function recordLookups(page, who) {
  page.on("response", async (r) => {
    if (!r.url().endsWith("/api/backend/setup/owner-candidates") || r.request().headers()[PROBE_HEADER]) return;
    let body = null;
    try { body = await r.json(); } catch { body = null; }
    const req = (() => { try { return JSON.parse(r.request().postData() ?? "{}"); } catch { return {}; } })();
    results.dm05r.lookups.push({ who, status: r.status(), top: body ? Object.keys(body).sort() : null,
      fields: body ? [...new Set((body.candidates ?? []).flatMap((c) => Object.keys(c)))].sort() : null, count: body?.candidates?.length ?? null,
      truncated: body?.truncated ?? null, scope: { provider: req.provider, parent: `${req.parent_kind}:${req.parent_key}`, outlets: req.outlets, query_length: (req.query ?? "").length, limit: req.limit } });
  });
}
/** Resolves once the page has stopped scrolling (smooth scrolling included): five still frames, or 3 s. */
const settleScroll = (page) => page.evaluate(() => new Promise((done) => {
  let last = -1; let still = 0; let frames = 0;
  const tick = () => {
    const y = window.scrollY;
    still = y === last ? still + 1 : 0;
    last = y;
    if (still >= 5 || frames++ > 180) done(null); else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
/** One width and theme with a form open: a failed submit, a summary link, then the end of the page. Nothing may be hidden under a bar. */
async function layoutPass(page, label, submit, size, theme) {
  await page.setViewportSize(size);
  await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
  await sleep(250);
  await page.locator($sel(submit)).first().click();
  await settleScroll(page);
  const measure = (what) => page.evaluate((w) => {
    // The sticky and fixed bars at the top and the foot of the viewport.
    const b = { top: 0, foot: innerHeight };
    for (const e of document.querySelectorAll("body *")) {
      const p = getComputedStyle(e).position;
      if (p !== "sticky" && p !== "fixed") continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.top <= 1 && r.bottom < innerHeight / 2) b.top = Math.max(b.top, r.bottom);
      else if (r.bottom >= innerHeight - 1 && r.top > innerHeight / 2) b.foot = Math.min(b.foot, r.top);
    }
    const el = w === "focus" ? document.activeElement : w === "summary" ? document.querySelector('[data-testid="error-summary"]')
      : [...(document.querySelector("main .dm-section")?.querySelectorAll("button, a[href], input, select, textarea") ?? [])].filter((e) => e.getClientRects().length).pop();
    if (!el || el === document.body) return { found: false };
    const r = el.getBoundingClientRect();
    return { found: true, clear: w === "summary" ? r.top >= b.top - 1 && r.top < b.foot : r.top >= b.top - 1 && r.bottom <= b.foot + 1,
      at: [Math.round(r.top), Math.round(r.bottom)], bars: [Math.round(b.top), Math.round(b.foot)], what: (el.getAttribute("data-testid") || el.id || el.tagName).slice(0, 40) };
  }, what);
  const summary = await measure("summary");
  await page.locator('[data-testid="error-summary"] a').last().click();
  await settleScroll(page);
  const field = await measure("focus");
  // To the very end, as a person scrolling down would: the step's own scroller if it has one, else the page.
  await page.evaluate(() => {
    let e = document.querySelector("main .dm-section");
    while (e && e !== document.body) {
      const s = getComputedStyle(e).overflowY;
      if ((s === "auto" || s === "scroll") && e.scrollHeight > e.clientHeight + 1) { e.scrollTo({ top: e.scrollHeight, behavior: "instant" }); return; }
      e = e.parentElement;
    }
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  });
  await settleScroll(page);
  const last = await measure("last");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  const row = { form: label, width: size.width, height: size.height, theme, errors_visible: summary.found && summary.clear, focused_field_visible: field.found && field.clear, last_row_visible: last.found && last.clear, sideways_px: Math.max(0, overflow),
    measured: { summary: summary.at, field: [field.what, field.at], last: [last.what, last.at], bars: summary.bars } };
  results.dm05r.layout.push(row);
  return row.errors_visible && row.focused_field_visible && row.last_row_visible && row.sideways_px <= 1;
}
const LAYOUT_SIZES = [["360", VIEW[360]], ["390", VIEW[390]], ["768", VIEW[768]], ["1024", VIEW[1024]], ["1440", VIEW[1440]], ["200% zoom of 1280x720", { width: 640, height: 360 }]];
/** Every width and theme, and 200% zoom, for one open form. */
async function layoutAll(page, label, submit) {
  const original = page.viewportSize();
  const failed = [];
  for (const [name, size] of LAYOUT_SIZES) for (const theme of ["light", "dark"]) if (!(await layoutPass(page, label, submit, size, theme))) failed.push(`${name}/${theme}`);
  await page.setViewportSize(original);
  return failed;
}
/** Reduced motion: the media query matches and nothing on the page animates or transitions. */
async function motion(page, label) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await sleep(200);
  const m = await page.evaluate(() => {
    const ms = (s) => Math.max(0, ...s.split(",").map((x) => parseFloat(x) * (x.trim().endsWith("ms") ? 1 : 1000)).filter((n) => !Number.isNaN(n)));
    let transition = 0; let animation = 0;
    for (const e of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(e);
      transition = Math.max(transition, ms(cs.transitionDuration));
      if (cs.animationName !== "none") animation = Math.max(animation, ms(cs.animationDuration));
    }
    return { matches: matchMedia("(prefers-reduced-motion: reduce)").matches, max_transition_ms: transition, max_animation_ms: animation, scroll_behavior: getComputedStyle(document.documentElement).scrollBehavior };
  });
  await page.emulateMedia({ reducedMotion: null });
  results.dm05r.motion.push({ form: label, ...m });
  return m.matches && m.max_transition_ms <= 1 && m.max_animation_ms <= 1 && m.scroll_behavior !== "smooth";
}
const LOOKUP = (outlets, extra = {}) => ({ provider: "facebook_page", connection_id: null, parent_kind: "company", parent_key: COMPANY.key, outlets, query: "", limit: 10, ...extra });

// ---------- the journey ----------
let USERS = {};
const COMPANY = { key: "synthetic-group", name: "Synthetic Group" };
const NAMES = {
  "it-admin": "Synthetic IT Administrator", steward: "Synthetic Data Steward", finance: "Synthetic Finance Reviewer",
  "manager-a": "Synthetic Manager A", "manager-b": "Synthetic Manager B", "former-owner": "Synthetic Outlet Owner",
};
const IDS = {};
const MAPPING_FILE = [
  "source_code,destination_kind,destination_key,effective_from,effective_to,exclude_reason",
  "STORE-TAM,outlet,tampines,2026-01-01,,",
  "STAFF-MEAL,,,2026-01-01,,staff_meal",
  "STORE-ORC,outlet,orchard,2026-01-01,,",
  "STORE-DUP,outlet,tampines,2026-01-01,,",
  "STORE-DUP,outlet,jurong-east,2026-01-01,,",
  "STORE-GUESS,outlet,Tampines,2026-01-01,,",
  "=HYPERLINK(\"x\"),outlet,tampines,2026-01-01,,",
  "STORE-BAD,outlet,tampines,2026-13-01,,",
  "",
].join("\n");

async function emptyStart() {
  // Before any designation: the person who will be the first administrator cannot get in.
  const early = await person("dm-first-admin");
  check("05-B before designation: the future first administrator's sign-in is refused (no first-login promotion, no session)",
    ok(early.landed.path === "/login" && (await sessionCookie(early.ctx)) === null), { landed: `${early.landed.path}${early.landed.search}` });
  await early.ctx.close();
  // A provisioned employee on an unclaimed installation: no Setup, no access.
  const m = await person("dm-manager-b");
  const status = await api(m.page, "GET", "setup/status");
  check("05-B unclaimed installation: an ordinary employee has no setup access and no outlets",
    ok(m.landed.path === "/today" && status.status === 403), { landed: m.landed.path, setup_status: status.status });
  await m.ctx.close();
  // The operator step, outside the web runtime.
  const d = stack(["designate-admin", "--ttl-minutes", "30"]);
  const out = d.value?.output ?? d.value ?? {};
  const text = JSON.stringify(d.value ?? {});
  check("05-B operator designation: one exact issuer and subject, short-lived; output names neither",
    ok(d.exit === 0 && /"ok":\s*true/.test(text) && !/subject-|first-admin@|dm-first-admin/.test(text)), { exit: d.exit, keys: Object.keys(out).slice(0, 10) });
}

async function claimRace() {
  const A = await person("dm-first-admin", { theme: "light" });
  const B = await person("dm-first-admin", { theme: "dark" });
  const meA = await pageJson(A.page, "/api/auth/session");
  const meB = await pageJson(B.page, "/api/auth/session");
  const todayA = await api(A.page, "GET", "today?outlet_id=tampines");
  check("05-B a designated identity gets a setup session that may only set up (lands on /setup; no Today, no capabilities)",
    ok(A.landed.path === "/setup" && B.landed.path === "/setup" && meA.body?.session_kind === "setup" && meA.body?.capabilities?.length === 0 && todayA.status >= 400),
    { landed: [A.landed.path, B.landed.path], today: todayA.status });
  // DM-05R-F §4: the race needs two sessions that are each valid for setup before it starts.
  const [cookieA, cookieB] = [await sessionCookie(A.ctx), await sessionCookie(B.ctx)];
  const [statusA0, statusB0] = [await api(A.page, "GET", "setup/status"), await api(B.page, "GET", "setup/status")];
  const before = stack(["claim-facts"]).value ?? {};
  check("DM-05R-F claim race precondition: two distinct, initially valid setup sessions for the designated identity and nothing claimed yet",
    ok(cookieA !== null && cookieB !== null && cookieA.value !== cookieB.value && meB.body?.session_kind === "setup"
      && statusA0.status === 200 && statusB0.status === 200 && before.installations === 0 && before.companies === 0
      && before.designations === 1 && before.designations_consumed === 0),
    { distinct_sessions: Boolean(cookieA && cookieB && cookieA.value !== cookieB.value), kinds: [meA.body?.session_kind, meB.body?.session_kind],
      setup_status: [statusA0.status, statusB0.status], installations: before.installations, designations: before.designations }, "NEW");
  await wizard(A.page);
  check("05-E claim screen: designated first administrator, no Today link, no steps", ok(Boolean(await A.page.$(sel("claim-step"))) && !(await A.page.$('a[href="/today"]'))));
  await shots(A.page, "01-claim");
  // Fill A's form in the UI; B posts the same claim at the same moment.
  await A.page.fill(sel("claim-name"), COMPANY.name);
  await A.page.fill(sel("claim-key"), COMPANY.key);
  await A.page.check(sel("claim-confirm"));
  const uiAnswer = A.page.waitForResponse((r) => r.url().endsWith("/api/backend/setup/claim"), { timeout: 30000 });
  const [, bAnswer] = await Promise.all([
    A.page.click(sel("claim-submit")),
    api(B.page, "POST", "setup/claim", { company_key: COMPANY.key, company_name: COMPANY.name, timezone: "Asia/Singapore", currency: "SGD", confirm: true }),
  ]);
  const aResponse = await uiAnswer;
  const aStatus = aResponse.status();
  const aCode = await aResponse.json().then((b) => b?.code ?? null).catch(() => null);
  const statuses = [aStatus, bAnswer.status];
  const winner = aStatus === 200 ? A : B;
  const loser = aStatus === 200 ? B : A;
  const loserStatus = aStatus === 200 ? bAnswer.status : aStatus;
  const loserCode = aStatus === 200 ? bAnswer.body?.code ?? null : aCode;
  const facts = stack(["claim-facts"]).value ?? {};
  const changed = (facts.claim_audits ?? []).filter((a) => a.result === "changed");
  const denied = (facts.claim_audits ?? []).filter((a) => a.result === "denied");
  const sessions = facts.claimant_sessions ?? [];
  const company = sessions.filter((s) => s.purpose === "company" && s.valid_now);
  const ended = sessions.filter((s) => s.purpose === "setup");
  // A 401 counts only when the loser's session ended because the winner's committed claim
  // activated the identity: not revoked, not expired, started before the claim, no longer valid.
  const endedByWinner = facts.claimant_status === "active" && ended.length === 1 && !ended[0].revoked && !ended[0].expired
    && ended[0].started_before_claim && !ended[0].valid_now
    && denied.every((a) => a.after_claim && ["not_authenticated", "already_claimed"].includes(a.reason));
  const loserAccepted = (loserStatus === 409 && loserCode === "already_claimed" && denied.some((a) => a.reason === "already_claimed"))
    || (loserStatus === 401 && loserCode === "session_ended" && endedByWinner);
  results.claim_race = { statuses, loser: { status: loserStatus, code: loserCode }, facts };
  check("DM-05R-F claim race: exactly one claim wins: one committed company, one initial administrator, one consumed designation, one success audit",
    ok(statuses.filter((s) => s === 200).length === 1 && facts.installations === 1 && facts.companies === 1 && facts.administrators === 1
      && facts.administrator_is_claimant === true && facts.designations === 1 && facts.designations_consumed === 1
      && facts.consumed_is_the_claimed_one === true && changed.length === 1 && company.length === 1),
    { statuses, installations: facts.installations, companies: facts.companies, administrators: facts.administrators,
      consumed: facts.designations_consumed, success_audits: changed.length, company_sessions: company.length }, "NEW");
  check("DM-05R-F claim race: the loser is refused as already_claimed (409), or 401 only because the winner's claim ended its setup session; no generic authentication failure passes",
    ok(loserAccepted),
    { loser_status: loserStatus, loser_code: loserCode, ended_by_winner: endedByWinner, denied_reasons: denied.map((a) => a.reason),
      loser_session: ended.map(({ revoked, expired, started_before_claim, valid_now }) => ({ revoked, expired, started_before_claim, valid_now })) }, "NEW");
  // The losing session gains nothing: every door stays shut.
  const loserMe = await pageJson(loser.page, "/api/auth/session");
  const doors = {
    setup_status: (await api(loser.page, "GET", "setup/status")).status,
    organisation: (await api(loser.page, "GET", "setup/organisation")).status,
    people: (await api(loser.page, "GET", "setup/people")).status,
    today: (await api(loser.page, "GET", "today?outlet_id=tampines")).status,
    claim_again: (await api(loser.page, "POST", "setup/claim", { company_key: "loser-co", company_name: "Loser", timezone: "Asia/Singapore", currency: "SGD", confirm: true })).status,
  };
  const after = stack(["claim-facts"]).value ?? {};
  const afterEnded = (after.claimant_sessions ?? []).filter((s) => s.purpose === "setup");
  check("DM-05R-F claim race: the losing session gains no access (no session, every setup, company and Today request refused; still one company, one success audit)",
    ok(!loserMe.body?.session_kind && Object.values(doors).every((s) => s === 401 || s === 403)
      && after.companies === 1 && after.installations === 1 && (after.claim_audits ?? []).filter((a) => a.result === "changed").length === 1
      && afterEnded.length === 1 && !afterEnded[0].valid_now),
    { session: loserMe.status, doors, companies: after.companies }, "NEW");
  await winner.page.goto(`${WEB}/setup`, { waitUntil: "networkidle" });
  await wizard(winner.page);
  const meW = await pageJson(winner.page, "/api/auth/session");
  await loser.page.goto(`${WEB}/setup`, { waitUntil: "networkidle" });
  await loser.page.waitForURL((u) => u.pathname === "/login", { timeout: 30000 }).catch(() => {});
  check("05-B after the claim: the winner holds a company session with administrative scope only (no Today capability); the loser's setup session has ended",
    ok(meW.body?.session_kind === "company" && meW.body.capabilities.includes("access.administrators.manage") && !meW.body.capabilities.includes("today.read") && new URL(loser.page.url()).pathname === "/login"),
    { capabilities: meW.body?.capabilities, loser: new URL(loser.page.url()).pathname });
  const again = await api(winner.page, "POST", "setup/claim", { company_key: "another", company_name: "Another", timezone: "Asia/Singapore", currency: "SGD", confirm: true });
  const redesignate = stack(["designate-admin", "--ttl-minutes", "30"]);
  check("05-B reuse refused: the claim cannot be repeated, and the operator cannot designate again on a claimed installation",
    ok(again.status >= 400 && redesignate.exit !== 0 && /already_installed|company_exists|administrator_exists/.test(JSON.stringify(redesignate.value ?? redesignate.error))),
    { claim_again: again.status, redesignate_exit: redesignate.exit, refused: redesignate.value?.refused ?? redesignate.value?.output?.refused });
  await loser.ctx.close();
  return winner;
}

async function nodeApi(page, body) {
  return api(page, "POST", "setup/organisation/nodes", { timezone: null, currency: null, trading_day_cutoff: null, opens_on: null, reason: "initial_setup", ...body });
}
async function uiCreate(page, { kind, key, name, parents = {}, cutoff, opens }) {
  await page.click(sel("org-add"));
  await page.selectOption(sel("org-kind"), kind);
  await page.fill(sel("org-name"), name);
  await page.fill(sel("org-key"), key);
  for (const [k, v] of Object.entries(parents)) await page.selectOption(sel(`org-parent-${k}`), v);
  if (cutoff) await page.fill(sel("org-cutoff"), cutoff);
  if (opens) await page.fill(sel("org-opens"), opens);
  await page.click(sel("org-submit"));
  return confirm(page, "initial_setup");
}

async function organisation(ADM) {
  const p = ADM.page;
  await wizard(p, "organisation");
  check("05-E organisation, empty: an empty state that says what to add first", ok(Boolean(await p.$(sel("organisation-empty")))));
  await shots(p, "02-organisation-empty", STATE_WIDTHS);
  ADM.net = recordApi(p);
  // Validation: nothing is sent while fields are wrong (DM-05R: the open form scanned in each state).
  await p.click(sel("org-add"));
  const orgOpened = await focusedId(p);
  await scanForm(p, "organisation-add-initial", ["org-form-title", "org-kind", "org-name", "org-key", "org-submit"], "Organisation: Add a record, just opened");
  await p.selectOption(sel("org-kind"), "outlet");
  await p.click(sel("org-submit"));
  await sleep(300);
  const orgWiring = await errorWiring(p);
  const orgLink = await summaryLinkByKeyboard(p);
  const errors = await p.$$eval(".dm-field-error", (els) => els.map((e) => e.textContent));
  check("05-E validation: field errors before anything is sent (code, name, parents)", ok(errors.length >= 3 && !(await p.$(sel("confirm-change")))), { errors: errors.length });
  await shots(p, "03-validation", STATE_WIDTHS);
  await scanForm(p, "organisation-add-invalid", ["error-summary", "org-kind", "org-name", "org-key", "org-submit"], "Organisation: Add a record after a failed submit (an outlet without name, code or parents)");
  check("DM-05R.K organisation: opening the form focuses its heading; a failed submit focuses the error summary (role=alert); its first link reaches the field by keyboard; every invalid field names its message",
    ok(orgOpened === "org-form-title" && wiringOk(orgWiring) && orgLink.landed), { opened: orgOpened, ...orgWiring, keyboard_link: orgLink }, "NEW");
  // DM-05R-F: partly corrected. Fixing one field updates its message, the summary's count and
  // links and the field's aria at once; the other problems stay; focus stays in the field.
  const partialState = () => p.evaluate(() => {
    const name = document.querySelector('[data-testid="org-name"]');
    const summary = document.querySelector('[data-testid="error-summary"]');
    return { focus: document.activeElement?.getAttribute("data-testid") ?? null, name_invalid: name?.getAttribute("aria-invalid") ?? null,
      name_error_linked: (name?.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).some((id) => document.getElementById(id)?.classList.contains("dm-field-error")),
      count: summary?.querySelectorAll("li").length ?? 0, title: summary?.querySelector("h3")?.textContent ?? "", name_link: Boolean(name && summary?.querySelector(`a[href="#${name.id}"]`)),
      errors: document.querySelectorAll(".dm-field-error").length };
  });
  const flaggedState = await partialState();
  await p.focus(sel("org-name"));
  await p.keyboard.type("Partly fixed", { delay: 10 });
  await sleep(250);
  const partial = await partialState();
  await scanForm(p, "organisation-add-partial", ["error-summary", "org-name", "org-key", "org-submit"], "Organisation: Add a record, partly corrected after a failed submit (name fixed, the rest still wrong)");
  await p.fill(sel("org-name"), "");
  await sleep(250);
  const rebroken = await partialState();
  results.dm05r_f.partial_form = { flagged: flaggedState, partly_fixed: partial, broken_again: rebroken };
  check("DM-05R-F a partly corrected form: fixing the name removes its message, its summary line and link and its aria-invalid and error description together, the count drops by one, the other problems stay and focus stays in the field; emptying it again brings the problem back",
    ok(flaggedState.name_link && flaggedState.name_invalid === "true" && partial.count === flaggedState.count - 1 && !partial.name_link && partial.name_invalid !== "true" && !partial.name_error_linked
      && partial.errors === flaggedState.errors - 1 && partial.focus === "org-name"
      && (partial.count === 1 ? /There is a problem/.test(partial.title) : partial.title.includes(String(partial.count)))
      && rebroken.count === flaggedState.count && rebroken.name_invalid === "true" && rebroken.name_link),
    results.dm05r_f.partial_form, "NEW");
  // Corrected (a market needs only its name and code), confirmed with a reason, saved.
  await p.selectOption(sel("org-kind"), "market");
  await p.fill(sel("org-name"), "Singapore");
  await p.fill(sel("org-key"), "sg");
  await scanForm(p, "organisation-add-corrected", ["org-kind", "org-name", "org-key", "org-submit"], "Organisation: Add a record, corrected and not yet sent");
  await p.click(sel("org-submit"));
  await p.waitForSelector(sel("confirm-change"));
  await scanForm(p, "organisation-confirm", ["confirm-change", "confirm-reason", "confirm-submit"], "Organisation: the confirmation dialog, open");
  const created = [];
  created.push(await confirm(p, "initial_setup"));
  await sleep(600);
  const orgReturned = await focusedId(p);
  await scanForm(p, "organisation-saved", ["setup-saved", "org-add"], "Organisation: after a confirmed save");
  check("DM-05R.K organisation: after the confirmed save the form closes, a status message says what was saved and focus returns to 'Add a record'",
    ok(created[0] === 200 && orgReturned === "org-add"), { saved: created[0], focus_after_save: orgReturned }, "NEW");
  created.push(await uiCreate(p, { kind: "brand", key: "b-alpha", name: "Brand Alpha" }));
  created.push((await nodeApi(p, { kind: "legal_entity", key: "le-1", name: "Synthetic Entity One", parents: [`company:${COMPANY.key}`], currency: "SGD" })).status);
  await wizard(p, "organisation"); // the page lists what the API saved
  created.push(await uiCreate(p, { kind: "outlet", key: "tampines", name: "Tampines", parents: { brand: "b-alpha", legal_entity: "le-1", market: "sg" }, cutoff: "04:00" }));
  // Offline save: the mask covers the page at once; the draft and the open confirmation survive it.
  await p.click(sel("org-add"));
  await p.selectOption(sel("org-kind"), "brand");
  await p.fill(sel("org-name"), "Brand Beta");
  await p.fill(sel("org-key"), "b-beta");
  await p.click(sel("org-submit"));
  await p.waitForSelector(sel("confirm-change"));
  await ADM.ctx.setOffline(true);
  await p.waitForSelector(sel("privacy-mask"), { timeout: 10000 });
  const masked = await p.evaluate(() => ({ dialogVisible: Boolean(document.querySelector('[data-testid="confirm-change"]')?.getClientRects().length), text: document.body.innerText }));
  await shots(p, "04-offline-masked", STATE_WIDTHS);
  await ADM.ctx.setOffline(false);
  await p.waitForSelector(sel("privacy-mask"), { state: "detached", timeout: 30000 }).catch(() => {});
  const dialogBack = Boolean(await p.$(sel("confirm-change")));
  const offlineSave = dialogBack ? await confirm(p, "initial_setup") : null;
  check("05-E offline: Setup is masked at once (no names or scope visible), the open confirmation and draft survive, and the save completes when back online",
    ok(!masked.dialogVisible && !/Brand Beta|Tampines|Singapore/.test(masked.text) && dialogBack && offlineSave === 200), { dialog_back: dialogBack, save: offlineSave });
  // The rest through the API, as an administrator's integration would.
  for (const [key, name, brand] of [["jurong-east", "Jurong East", "b-alpha"], ["woodlands", "Woodlands", "b-beta"]]) {
    created.push((await nodeApi(p, { kind: "outlet", key, name, parents: [`brand:${brand}`, "legal_entity:le-1", "market:sg"], timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00" })).status);
  }
  created.push((await nodeApi(p, { kind: "project", key: "pj-tampines-2", name: "Tampines", parents: ["brand:b-alpha", "market:sg"], timezone: "Asia/Singapore", currency: "SGD", opens_on: "2027-03-01" })).status);
  const bad = await nodeApi(p, { kind: "outlet", key: "orphan", name: "Orphan", parents: ["brand:b-alpha"], timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00" });
  const dupKey = await nodeApi(p, { kind: "outlet", key: "tampines", name: "Tampines again", parents: ["brand:b-alpha", "legal_entity:le-1", "market:sg"], timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00" });
  const org = await api(p, "GET", "setup/organisation");
  const nodes = org.body?.nodes ?? [];
  const tamp = nodes.filter((n) => n.name === "Tampines").map((n) => `${n.kind}:${n.key}`);
  check("05-C organisation: company, market, brands, legal entity, three outlets and an opening project with stable codes, SGT/SGD and a 04:00 trading-day cutoff",
    ok(created.every((s) => s === 200) && ["market:sg", "brand:b-alpha", "brand:b-beta", "legal_entity:le-1", "outlet:tampines", "outlet:jurong-east", "outlet:woodlands", "project:pj-tampines-2"].every((k) => nodes.some((n) => `${n.kind}:${n.key}` === k))
      && nodes.filter((n) => n.kind === "outlet").every((n) => n.timezone === "Asia/Singapore" && n.currency === "SGD" && n.trading_day_cutoff === "04:00")),
    { created, nodes: nodes.length });
  check("05-C parentage validated and codes scoped: an outlet without its entity and market is refused; a duplicate outlet code is refused; the same name may repeat across kinds",
    ok(bad.status === 422 && dupKey.status >= 400 && tamp.length === 2), { orphan: `${bad.status} ${bad.body?.code}`, duplicate_code: `${dupKey.status} ${dupKey.body?.code}`, tampines: tamp });
  // Owners: Tampines through the UI, Jurong East through the API; Woodlands left without one.
  const people = (await api(p, "GET", "setup/people")).body?.people ?? [];
  for (const [k, name] of Object.entries(NAMES)) IDS[k] = people.find((x) => x.display_name === name)?.employee_id;
  IDS.self = people.find((x) => x.is_self)?.employee_id;
  // DM-05R-F: an owner must be eligible for the record (their access covers it), so the future
  // owners get their access first. Manager B becomes a delegated administrator of Brand Alpha
  // (grants and organisation records there; no Today, no directory).
  const eligible = [];
  for (const [who, role, kind, key] of [["former-owner", "outlet_manager", "outlet", "tampines"], ["manager-a", "outlet_manager", "outlet", "tampines"], ["manager-b", "delegated_administrator", "brand", "b-alpha"]]) {
    eligible.push((await api(p, "POST", `setup/people/${IDS[who]}/access`, { action: "assign", role, scope_kind: kind, scope_key: key, grant_ids: [], reason: "setup" })).status);
  }
  await wizard(p, "organisation");
  await p.click(sel("owner-outlet-tampines"));
  await p.waitForSelector(sel("owner-form"));
  await p.click(sel("owner-submit"));
  await sleep(300);
  const ownerMissing = await p.$eval(sel("node-owner-error"), (e) => e.textContent ?? "").catch(() => "");
  await scanForm(p, "organisation-owner-open", ["owner-form", "node-owner-picker-toggle", "node-owner-error", "owner-submit"], "Organisation: the outlet owner editor after a submit with no one chosen (a server-filtered picker for this record)");
  await p.click(sel("node-owner-picker-toggle"));
  await p.waitForSelector(sel("node-owner-option"), { timeout: 15000 });
  await sleep(300);
  const offeredTampines = await p.$$eval(sel("node-owner-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await scanForm(p, "organisation-owner-picker", ["node-owner-picker", "node-owner-search", "node-owner-option", "node-owner-done"], "Organisation: the outlet owner picker, open with the people eligible for Tampines");
  await shots(p, "f-01-outlet-owner-picker", STATE_WIDTHS, { viewport: true, at: sel("node-owner-picker") });
  await p.locator("label.dm-owner-option", { hasText: NAMES["former-owner"] }).locator("input").check();
  await p.click(sel("node-owner-done"));
  const ownerErrorCleared = !(await p.$(sel("node-owner-error")));
  await p.click(sel("owner-submit"));
  const ownerUi = await confirm(p, "outlet_owner");
  const jur = (await api(p, "GET", "setup/organisation")).body.nodes.find((n) => n.key === "jurong-east");
  const jurPick = await api(p, "POST", "setup/organisation/nodes/outlet/jurong-east/owner-candidates", { query: "manager b", limit: 10 });
  const jurSel = jurPick.body?.candidates?.find((c) => c.display_name === NAMES["manager-b"])?.selection_id;
  const tamSel = (await api(p, "POST", "setup/organisation/nodes/outlet/tampines/owner-candidates", { query: "manager a", limit: 10 })).body?.candidates?.[0]?.selection_id;
  mark(jurSel, tamSel);
  // A selection belongs to its record and its purpose.
  const byId = await api(p, "POST", "setup/organisation/nodes/outlet/jurong-east/owner", { expected_revision: jur.revision, employee_id: IDS["manager-b"], reason: "outlet_owner" });
  const crossRecord = await api(p, "POST", "setup/organisation/nodes/outlet/jurong-east/owner", { expected_revision: jur.revision, owner_selection: tamSel, reason: "outlet_owner" });
  const crossPurpose = await api(p, "POST", "setup/organisation/nodes/outlet/jurong-east/owner", { expected_revision: jur.revision, owner_selection: `os_${"0".repeat(40)}`, reason: "outlet_owner" });
  const woodPick = await api(p, "POST", "setup/organisation/nodes/outlet/woodlands/owner-candidates", { query: "", limit: 25 });
  const ownerApi = await api(p, "POST", "setup/organisation/nodes/outlet/jurong-east/owner", { expected_revision: jur.revision, owner_selection: jurSel, reason: "outlet_owner" });
  const shape = bodyShape(jurPick);
  const woodNames = (woodPick.body?.candidates ?? []).map((c) => c.display_name);
  results.dm05r_f.org_owner = { eligible, offered_tampines: offeredTampines.length, woodlands_offered: woodNames.length, by_id: `${byId.status} ${byId.body?.code ?? ""}`.trim(),
    cross_record: `${crossRecord.status} ${crossRecord.body?.code ?? ""}`.trim(), cross_purpose: `${crossPurpose.status} ${crossPurpose.body?.code ?? ""}`.trim(), accepted: ownerApi.status, shape };
  check("DM-05R-F outlet owners come from a picker for that one record, never the directory: a submit with no one chosen says 'Choose an eligible owner'; Tampines offers its outlet managers; Woodlands offers neither of them nor Manager B (Brand Alpha only); replies carry only selection, name and label; the error clears once someone is chosen",
    ok(eligible.every((x) => x === 200) && /Choose an eligible owner/.test(ownerMissing) && offeredTampines.some((n) => n.includes(NAMES["former-owner"])) && offeredTampines.some((n) => n.includes(NAMES["manager-a"]))
      && woodPick.status === 200 && ![NAMES["former-owner"], NAMES["manager-a"], NAMES["manager-b"]].some((n) => woodNames.includes(n)) && shapeOk(shape, ["candidates", "truncated"]) && ownerErrorCleared),
    { owner_problem_named: /Choose an eligible owner/.test(ownerMissing), offered_tampines: offeredTampines.length, woodlands_offered: woodNames.length, shape, error_cleared: ownerErrorCleared }, "NEW");
  check("DM-05R-F an outlet owner is named only by that record's own selection: an employee ID (422), a Tampines selection used for Jurong East (owner_not_eligible) and a connection-owner selection (422) are refused; the Jurong East selection is accepted",
    ok(byId.status === 422 && crossRecord.status === 422 && crossRecord.body?.code === "owner_not_eligible" && crossPurpose.status === 422 && ownerApi.status === 200), results.dm05r_f.org_owner, "NEW");
  // Activate Tampines in the UI; activating Woodlands without an owner is refused.
  await wizard(p, "organisation");
  await p.click(sel("edit-outlet-tampines"));
  await p.selectOption(sel("edit-status"), "active");
  await p.click(sel("edit-submit"));
  const activate = await confirm(p, "opening");
  const wood = (await api(p, "GET", "setup/organisation")).body.nodes.find((n) => n.key === "woodlands");
  const noOwner = await api(p, "POST", "setup/organisation/nodes/outlet/woodlands", { expected_revision: wood.revision, name: "Woodlands", status: "active", timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00", reason: "opening" });
  check("05-C ownership: owners assigned (UI and API) and Tampines activated; Woodlands cannot be activated without an accountable owner",
    ok(ownerUi === 200 && ownerApi.status === 200 && activate === 200 && noOwner.status >= 400), { owner_ui: ownerUi, owner_api: ownerApi.status, activate, woodlands: `${noOwner.status} ${noOwner.body?.code}` });
  // Conflict: an edit opened before someone else's change is refused as stale, and the latest loads.
  await wizard(p, "organisation");
  await p.click(sel("edit-outlet-jurong-east"));
  const jur2 = (await api(p, "GET", "setup/organisation")).body.nodes.find((n) => n.key === "jurong-east");
  await api(p, "POST", "setup/organisation/nodes/outlet/jurong-east", { expected_revision: jur2.revision, name: "Jurong East", status: "active", timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00", reason: "opening" });
  await p.click(sel("edit-submit"));
  const stale = await confirm(p, "correction");
  const staleShown = await p.$('[data-testid="setup-refused"][data-code="stale"]');
  await shots(p, "05-conflict", STATE_WIDTHS);
  await scanForm(p, "organisation-edit-conflict", ['[data-testid="setup-refused"][data-code="stale"]'], "Organisation: an edit refused as stale (conflict), with the way to load the latest version");
  if (staleShown) await p.getByRole("button", { name: "Load the latest version" }).click();
  check("05-E conflict: a stale edit is refused (409 stale) with the words and a way to load the latest version; nothing is overwritten",
    ok(stale === 409 && Boolean(staleShown)), { status: stale });
  // A deactivated owner: Tampines's owner leaves; it is flagged, never silently reassigned.
  const left = await api(p, "POST", `admin/employees/${IDS["former-owner"]}/status`, { status: "disabled", reason: "left_company" });
  const after = (await api(p, "GET", "setup/organisation")).body.nodes.find((n) => n.key === "tampines");
  const status = (await api(p, "GET", "setup/status")).body;
  const item = status.steps.find((s) => s.id === "organisation").items.find((i) => i.id === "node-outlet-tampines");
  check("05-C deactivated owner: the outlet is flagged (blocked, 'Owner left'), keeps the former owner on record and is not reassigned",
    ok(left.status === 200 && after.ownership === "owner_inactive" && after.owner?.display_name === NAMES["former-owner"] && !("employee_id" in (after.owner ?? {})) && item?.state === "blocked"), { ownership: after.ownership, item: item?.state });
  // New owner through the UI; history keeps both.
  await wizard(p, "organisation");
  await p.click(sel("owner-outlet-tampines"));
  await p.waitForSelector(sel("owner-form"));
  await p.click(sel("node-owner-picker-toggle"));
  await p.waitForSelector(sel("node-owner-option"), { timeout: 15000 });
  await sleep(300);
  const offeredAfterLeft = await p.$$eval(sel("node-owner-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await p.locator("label.dm-owner-option", { hasText: NAMES["manager-a"] }).locator("input").check();
  await p.click(sel("node-owner-done"));
  await scanForm(p, "organisation-owner-change", ["owner-form", "node-owner-existing", "node-owner-current", "node-owner-picker-toggle", "owner-submit"], "Organisation: replacing an outlet owner who left, a new owner chosen and not yet sent");
  check("DM-05R-F an owner who left is never offered again; an eligible replacement is", ok(!offeredAfterLeft.some((n) => n.includes(NAMES["former-owner"])) && offeredAfterLeft.some((n) => n.includes(NAMES["manager-a"]))), { offered: offeredAfterLeft.length }, "NEW");
  await p.click(sel("owner-submit"));
  const changed = await confirm(p, "owner_left");
  await p.click(sel("history-outlet-tampines"));
  await p.waitForSelector(sel("owner-history-outlet-tampines"));
  const rows = await p.$$eval(`${sel("owner-history-outlet-tampines")} tbody tr`, (r) => r.length);
  check("05-C owner change keeps history: the former and the new owner, with times and reasons", ok(changed === 200 && rows === 2), { rows });
  await shots(p, "06-organisation");
  check("05-E accessibility probe (organisation): every field labelled, buttons named, no duplicate IDs, descriptions resolve", ok(await a11y(p, "organisation")), results.a11y.organisation);
  // The review: Woodlands has no owner; its fix link focuses it.
  await wizard(p, "review");
  await shots(p, "07-review");
  await p.locator(`${sel("review-step")} ${sel("fix-node-outlet-woodlands")}`).click();
  await sleep(600);
  const focused = await p.evaluate(() => document.activeElement?.id ?? null);
  check("05-E review: each incomplete item says why and who owns it, and its link opens the fix with focus on the item",
    ok(focused === "item-outlet:woodlands" && new URL(p.url()).searchParams.get("step") === "organisation"), { focused });
}

/** DM-05A 05A.0: the first role and the scoped empty state, seen by a delegated administrator. */
async function firstRole(ADM) {
  // Nobody has given these three any access yet: the directory (a company administrator's) knows them.
  const unassigned = ["steward", "finance", "it-admin"];
  const directory = (await api(ADM.page, "GET", "setup/people")).body?.people ?? [];
  const known = unassigned.every((k) => directory.some((x) => x.employee_id === IDS[k]));
  const B = await person("dm-manager-b");
  const p = B.page;
  const net = recordApi(p);
  const ask = async (query) => { const r = await api(p, "POST", "setup/people/assignees", { query, limit: 25 }); return { status: r.status, body: JSON.stringify(r.body), names: (r.body?.candidates ?? []).map((c) => c.display_name) }; };
  const nobody = await ask("nobody has this name");
  const answers = {};
  for (const k of unassigned) for (const q of [NAMES[k].slice(10, 14), NAMES[k].toLowerCase(), NAMES[k]]) answers[`${k}: ${q.length} letters`] = (await ask(q)).body === nobody.body;
  const listed = [...(await ask("")).names, ...(await ask("syn")).names];
  const unknownId = "00000000-0000-4000-8000-000000000001";
  const direct = {};
  for (const [k, id] of [["unknown", unknownId], ["steward", IDS.steward]]) {
    const view = await api(p, "GET", `setup/people/${id}/access`);
    const give = await api(p, "POST", `setup/people/${id}/access`, { action: "assign", role: "outlet_manager", scope_kind: "outlet", scope_key: "tampines", grant_ids: [], reason: "setup" });
    const older = await api(p, "GET", `admin/employees/${id}/grants`);
    direct[k] = [view, give, older].map((r) => { const b = { ...(r.body ?? {}) }; delete b.request_id; delete b.correlation_id; return `${r.status} ${JSON.stringify(b)}`; });
  }
  await wizard(p, "people");
  await p.click(sel("assignee-picker-toggle"));
  await p.waitForSelector(sel("assignee-search"), { timeout: 15000 });
  const typed = async (q) => {
    await p.fill(sel("assignee-search"), q);
    await p.waitForSelector(sel("assignee-none"), { timeout: 15000 });
    await sleep(400);
    return p.$eval(sel("assignee-picker"), (el) => el.innerText.replace(/\s+/g, " ").trim());
  };
  const shown = { nobody: await typed("nobody has this name"), hidden: await typed("data steward") };
  await scanForm(p, "people-first-role-none", ["assignee-picker", "assignee-search", "assignee-none", "assignee-done"], "People and access for a delegated administrator: a search that finds no one they administer");
  await shots(p, "g-01-first-role-no-match", STATE_WIDTHS, { viewport: true, at: sel("assignee-picker") });
  results.dm05a = { first_role: { known_to_company_administrator: known, no_match: { status: nobody.status }, same_answer: answers, listed: listed.length, page: shown, direct_same: JSON.stringify(direct.unknown) === JSON.stringify(direct.steward), requests: maskSelections(net) } };
  check("DM-05A first role: three employees with no access anywhere are in the company administrator's directory, but a delegated administrator searching 4 letters, the full name or any case gets the very same answer as for a name nobody has; nobody unassigned is ever listed",
    ok(known && nobody.status === 200 && Object.values(answers).every(Boolean) && !unassigned.some((k) => listed.includes(NAMES[k]))), { known, same: Object.values(answers).filter(Boolean).length, of: Object.keys(answers).length }, "NEW-05A");
  check("DM-05A first role on the page: the picker says the same words for the hidden person as for nobody, points to a company administrator, and hints at no one left out",
    ok(shown.nobody === shown.hidden && /company administrator/i.test(shown.hidden) && !/hidden|outside your scope|\d+ (more|other)/i.test(shown.hidden)), { words: shown.hidden.slice(0, 200) }, "NEW-05A");
  check("DM-05A first role by employee ID: viewing or changing the hidden person, and the older grants route, answer exactly as for an ID that does not exist",
    ok(JSON.stringify(direct.unknown) === JSON.stringify(direct.steward) && direct.steward[1].startsWith("403")), direct, "NEW-05A");
  // The organisation step speaks about the viewer's scope only.
  await wizard(p, "organisation");
  const org = (await api(p, "GET", "setup/organisation")).body?.nodes ?? [];
  const note = await p.$eval(sel("organisation-scope-note"), (e) => e.innerText.replace(/\s+/g, " ").trim()).catch(() => null);
  const emptyClaim = Boolean(await p.$(sel("organisation-empty")));
  const items = ((await api(p, "GET", "setup/status")).body?.steps ?? []).find((s) => s.id === "organisation")?.items ?? [];
  const words = JSON.stringify(items);
  await shots(p, "g-02-scoped-empty-state", STATE_WIDTHS, { viewport: true, at: sel("organisation-scope-note") });
  results.dm05a.scoped_empty = { kinds_seen: [...new Set(org.map((n) => n.kind))].sort(), note, items: items.map((i) => [i.id, i.state, i.detail]) };
  check("DM-05A scoped empty state: Brand Alpha's administrator is told 'No markets … are visible in your current scope' (page and setup status), never that none exist, though the company has one; nothing outside the scope is named or counted",
    ok(!org.some((n) => n.kind === "market") && /^No markets.* are visible in your current scope\./.test(note ?? "") && !emptyClaim && /visible in your current scope/.test(words) && !/has been saved yet|Brand Beta|Woodlands/.test(words + (note ?? ""))), results.dm05a.scoped_empty, "NEW-05A");
  await B.ctx.close();
}

/** DM-05A 05A.0: the outlet's own owner moved away. No write to the outlet, yet it needs a review. */
async function outletOwnerReview(ADM) {
  const p = ADM.page;
  const node = async () => ((await api(p, "GET", "setup/organisation")).body?.nodes ?? []).find((n) => n.kind === "outlet" && n.key === "tampines");
  const item = async () => ((await api(p, "GET", "setup/status")).body?.steps ?? []).find((s) => s.id === "organisation")?.items?.find((i) => i.id === "node-outlet-tampines");
  const before = await node();
  const flagged = await item();
  await wizard(p, "organisation");
  const badge = await p.$eval(sel("ownership-outlet-tampines"), (e) => e.innerText.trim()).catch(() => null);
  const why = await p.$eval(sel("ownership-why-outlet-tampines"), (e) => e.innerText.trim()).catch(() => null);
  const action = await p.$eval(sel("owner-outlet-tampines"), (e) => e.innerText.trim()).catch(() => null);
  await scanForm(p, "organisation-owner-review", ["ownership-outlet-tampines", "ownership-why-outlet-tampines", "owner-outlet-tampines"], "Organisation: an outlet whose owner's access no longer covers it, with its corrective action");
  await shots(p, "g-03-outlet-owner-review", STATE_WIDTHS, { viewport: true, at: sel("node-outlet-tampines") });
  // Activation waits for an owner; the owner on record, the outlet and its history stay as they were.
  const save = async (status) => { const n = await node(); const r = await api(p, "POST", "setup/organisation/nodes/outlet/tampines", { expected_revision: n?.revision, name: n?.name, status, timezone: "Asia/Singapore", currency: "SGD", trading_day_cutoff: "04:00", reason: "correction" }); return `${r.status} ${r.body?.code ?? ""}`.trim(); };
  const paused = await save("inactive");
  const activate = await save("active");
  const held = (await node())?.status;
  results.dm05a.outlet_owner = { ownership: before?.ownership, review: before?.ownership_review, status: before?.status, owner_kept: before?.owner?.display_name === NAMES["manager-a"], badge, why, action, item: flagged ? [flagged.state, flagged.detail] : null, paused, activate, held };
  check("DM-05A outlet owner review: after Manager A's transfer, with no change to the outlet itself, Tampines reads 'Needs owner review' on the page and in the setup status, keeps the owner on record (nothing reassigned) and offers 'Choose a new owner'",
    ok(before?.ownership === "owner_inactive" && before?.ownership_review === "access_ended" && before?.owner?.display_name === NAMES["manager-a"] && badge === "Needs owner review" && /access no longer covers/.test(why ?? "") && action === "Choose a new owner" && flagged?.state === "blocked" && /^Needs owner review/.test(flagged?.detail ?? "")),
    results.dm05a.outlet_owner, "NEW-05A");
  check("DM-05A outlet owner review: activating the outlet is refused until someone eligible owns it, and it stays inactive", ok(paused === "200" && activate === "409 ownership_unresolved" && held === "inactive"), { paused, activate, held }, "NEW-05A");
  await wizard(p, "organisation");
  await p.click(sel("owner-outlet-tampines"));
  await p.waitForSelector(sel("owner-form"));
  await p.click(sel("node-owner-picker-toggle"));
  await p.waitForSelector(sel("node-owner-option"), { timeout: 15000 });
  await sleep(300);
  const offered = await p.$$eval(sel("node-owner-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await p.locator("label.dm-owner-option", { hasText: NAMES.finance }).locator("input").check();
  await p.click(sel("node-owner-done"));
  await p.click(sel("owner-submit"));
  const saved = await confirm(p, "handover");
  await sleep(600);
  const activated = await save("active");
  const after = await node();
  const cleared = await item();
  await wizard(p, "organisation");
  const gone = !(await p.$(sel("ownership-why-outlet-tampines")));
  await p.click(sel("history-outlet-tampines"));
  await p.waitForSelector(sel("owner-history-outlet-tampines"));
  const rows = await p.$$eval(`${sel("owner-history-outlet-tampines")} tbody tr`, (r) => r.length);
  check("DM-05A outlet owner review resolved: the former owner is not offered, an eligible person is chosen and confirmed, the outlet activates, the flag clears everywhere and the ownership history keeps all three",
    ok(!offered.some((n) => n.includes(NAMES["manager-a"])) && saved === 200 && activated === "200" && after?.status === "active" && after?.ownership === "assigned" && after?.ownership_review === null && after?.owner?.display_name === NAMES.finance && cleared?.state !== "blocked" && gone && rows === 3),
    { offered: offered.length, saved, activated, ownership: after?.ownership, item: cleared?.state, flag_gone: gone, history: rows }, "NEW-05A");
}

async function peopleAndAccess(ADM) {
  const p = ADM.page;
  await wizard(p, "people");
  // IT administrator through the UI.
  await p.click(sel(`open-person-${IDS["it-admin"]}`));
  await p.click(sel("assign-role"));
  const assignOpened = await focusedId(p);
  await scanForm(p, "people-assign-initial", ["assign-form-title", "assign-role-choice", "assign-scope", "assign-submit"], "People and access: Assign a role, just opened");
  await p.click(sel("assign-submit"));
  await sleep(300);
  const assignWiring = await errorWiring(p);
  const assignLink = await summaryLinkByKeyboard(p);
  await scanForm(p, "people-assign-invalid", ["error-summary", "assign-role-choice", "assign-scope", "assign-submit"], "People and access: Assign a role after a failed submit (no role, no scope)");
  await p.selectOption(sel("assign-role-choice"), "it_administrator");
  await p.selectOption(sel("assign-scope"), `company:${COMPANY.key}`);
  await scanForm(p, "people-assign-corrected", ["assign-role-choice", "assign-scope", "assign-submit"], "People and access: Assign a role, corrected and not yet sent");
  await p.click(sel("assign-submit"));
  const itUi = await confirm(p, "setup");
  await sleep(600);
  const assignReturned = await focusedId(p);
  await scanForm(p, "people-assign-saved", ["setup-saved", "grant-table", "assign-role"], "People and access: after a confirmed role assignment");
  check("DM-05R.K people: opening 'Assign a role' focuses its heading; a failed submit focuses the error summary (role=alert) whose first link reaches the field by keyboard; after the save focus returns to 'Assign a role'",
    ok(assignOpened === "assign-form-title" && wiringOk(assignWiring) && assignLink.landed && assignReturned === "assign-role"), { opened: assignOpened, ...assignWiring, keyboard_link: assignLink, focus_after_save: assignReturned }, "NEW");
  const assigned = [];
  // Manager A's Tampines grant came with the organisation step (an owner needs access first).
  for (const [who, role, kind, key] of [["steward", "data_steward", "company", COMPANY.key], ["finance", "finance_reviewer", "company", COMPANY.key]]) {
    assigned.push((await api(p, "POST", `setup/people/${IDS[who]}/access`, { action: "assign", role, scope_kind: kind, scope_key: key, grant_ids: [], reason: "setup" })).status);
  }
  await wizard(p, "people");
  await p.click(sel(`open-person-${IDS["it-admin"]}`));
  await p.waitForSelector(sel("grant-table"));
  const why = await p.$eval(sel("grant-table"), (t) => t.innerText);
  check("05-B grants: roles assigned within delegated scope (UI and API); effective access is shown with why it was granted",
    ok(itUi === 200 && assigned.every((s) => s === 200) && /IT administrator/i.test(why) && /Synthetic First Admin|First Admin/.test(why)), { it_ui: itUi, api: assigned });
  await shots(p, "08-people");
  check("05-E accessibility probe (people)", ok(await a11y(p, "people")), results.a11y.people);
  // DM-05R: people rights keep the directory; they do not open the connection owner lookup.
  const admDirectory = await api(p, "GET", "setup/people");
  const admLookup = await api(p, "POST", "setup/owner-candidates", LOOKUP(["tampines"]));
  const admUiAsked = ADM.net.includes("GET setup/people");
  results.dm05r.network.administrator = [...new Set(ADM.net)].sort();
  results.matrix.push(["administrator (people rights)", "people directory", "UI+API", admDirectory.status], ["administrator (people rights)", "connection owner lookup", "API", admLookup.status]);
  check("DM-05R.P an administrator with people rights keeps the full directory (the page requested it; the API answers 200) but, holding no connection right, is refused the owner lookup (403)",
    ok(admUiAsked && admDirectory.status === 200 && (admDirectory.body?.people ?? []).length >= 6 && admLookup.status === 403),
    { page_requested_directory: admUiAsked, directory: admDirectory.status, directory_fields: [...new Set((admDirectory.body?.people ?? []).flatMap((x) => Object.keys(x)))].sort(), lookup: `${admLookup.status} ${admLookup.body?.code}` }, "NEW");
  // Self-escalation and cross-scope refusals, through the API and in the UI.
  await p.click(sel(`open-person-${IDS["it-admin"]}`)).catch(() => {});
  await p.click(sel(`open-person-${IDS.self}`));
  const selfNote = Boolean(await p.waitForSelector(sel("self-note"), { timeout: 5000 }).catch(() => null)) && !(await p.$(sel("assign-role")));
  const selfApi = await api(p, "POST", `setup/people/${IDS.self}/access`, { action: "assign", role: "it_administrator", scope_kind: "company", scope_key: COMPANY.key, grant_ids: [], reason: "setup" });
  const mine = (await api(p, "GET", `setup/people/${IDS.self}/access`)).body?.grants ?? [];
  const selfRevoke = await api(p, "POST", `setup/people/${IDS.self}/access`, { action: "revoke", grant_ids: mine.filter((g) => g.live).map((g) => g.grant_id).slice(0, 20), reason: "role_change" });
  check("05-B no self-escalation and no removal of the last administrator: the UI offers no change to your own access and the API refuses both",
    ok(selfNote && selfApi.status === 403 && selfRevoke.status >= 400), { ui: selfNote, assign_self: `${selfApi.status} ${selfApi.body?.code}`, revoke_self: `${selfRevoke.status} ${selfRevoke.body?.code}` });
  // Expire through the UI: Manager A's role ends in 30 days.
  await wizard(p, "people");
  await p.click(sel(`open-person-${IDS["manager-a"]}`));
  await p.locator('[data-testid^="expire-"]').first().click();
  const day = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  await p.fill(sel("expire-date"), day);
  await p.locator('form[aria-label^="End date"]').getByRole("button", { name: "Review" }).click();
  const expire = await confirm(p, "role_change");
  const grants = (await api(p, "GET", `setup/people/${IDS["manager-a"]}/access`)).body?.grants ?? [];
  check("05-B expiry: a role's end date is set with a reason and shown; the grant stays live until then",
    ok(expire === 200 && grants.some((g) => g.live && g.valid_until && g.valid_until.slice(0, 10) >= day.slice(0, 10))), { status: expire });
}

async function resume(ADM) {
  const p = ADM.page;
  await wizard(p, "people");
  const before = (await api(p, "GET", "setup/status")).body.steps.map((s) => `${s.id}:${s.state}`);
  const stop = stack(["stop", "api"]);
  // The outage: a retry keeps the place; the step recovers when the API is back.
  await p.click(sel("rail-step-mappings"));
  await p.waitForSelector('[data-testid="setup-unavailable"], [data-testid="setup-refused"]', { timeout: 30000 }).catch(() => {});
  const outage = Boolean(await p.$(sel("setup-unavailable")));
  await shots(p, "09-unavailable", STATE_WIDTHS);
  const start = stack(["start", "api"]);
  const back = await waitFor(async () => (await rawApi("/health/ready")) === 200, 180000, "API readiness").then(() => true).catch(() => false);
  await p.click(sel("setup-retry")).catch(() => {});
  const recovered = Boolean(await p.waitForSelector(sel("setup-recovered"), { timeout: 30000 }).catch(() => null));
  await shots(p, "10-recovered", STATE_WIDTHS);
  check("05-E outage and retry: an unavailable API is reported (nothing confirmed), Try again recovers with a 'restored' notice on the same step",
    ok(stop.exit === 0 && start.exit === 0 && back && outage && recovered && new URL(p.url()).searchParams.get("step") === "mappings"), { outage, recovered });
  // Resume after the restart: the same progress, on the step in the URL.
  await p.goto(`${WEB}/setup?step=people`, { waitUntil: "networkidle" });
  await wizard(p);
  const heading = await p.textContent("#setup-step-heading");
  const afterStates = (await api(p, "GET", "setup/status")).body.steps.map((s) => `${s.id}:${s.state}`);
  check("05-F resume after an API restart: the same step and the same saved progress", ok(heading?.trim() === "People and access" && JSON.stringify(before) === JSON.stringify(afterStates)), { before, after: afterStates });
  // Resume after a new sign-in, straight back to the step asked for.
  const again = await person("dm-first-admin", { start: "/setup?step=connections" });
  await wizard(again.page);
  check("05-F resume after signing in again: sign-in returns to /setup?step=connections", ok(again.landed.path === "/setup" && again.landed.search === "?step=connections"), { landed: `${again.landed.path}${again.landed.search}` });
  await again.ctx.close();
}

async function mappings() {
  const fx = stack(["fixtures", "samples"]);
  const fy = stack(["fixtures", "today"]);
  const M = await person("dm-manager-a");
  M.net = recordApi(M.page);
  const today0 = await todayFigures(M.page);
  const S = await person("dm-steward");
  const navSetup = Boolean(await S.page.$(sel("nav-setup")));
  await wizard(S.page, "mappings");
  await scanForm(S.page, "mappings-file-initial", ["file-check", "file-source", "file-account", "file-text", "file-check-submit"], "Source mappings: Check a mapping file, open and empty");
  await S.page.fill(sel("file-source"), "Not a code!");
  await S.page.click(sel("file-check-submit"));
  await sleep(300);
  const fileWiring = await errorWiring(S.page);
  const fileLink = await summaryLinkByKeyboard(S.page);
  await scanForm(S.page, "mappings-file-invalid", ["error-summary", "file-source", "file-text", "file-check-submit"], "Source mappings: Check a mapping file after a failed check (a bad source code, no file)");
  await S.page.fill(sel("file-source"), "pos-synthetic");
  await S.page.fill(sel("file-account"), "main-till");
  await S.page.fill(sel("file-text"), MAPPING_FILE);
  await scanForm(S.page, "mappings-file-corrected", ["file-source", "file-account", "file-text", "file-check-submit"], "Source mappings: Check a mapping file, corrected and not yet checked");
  const before = (await api(S.page, "GET", "setup/mappings")).body?.sources?.[0]?.mappings?.length ?? 0;
  // The batch the UI previews (and later confirms) is the one replayed below.
  const uiPreview = S.page.waitForResponse((r) => r.url().endsWith("/api/backend/setup/mappings/batches") && r.request().method() === "POST", { timeout: 30000 });
  await S.page.click(sel("file-check-submit"));
  const uiBatch = await (await uiPreview).json().catch(() => null);
  mark(uiBatch?.digest);
  await S.page.waitForSelector(sel("file-preview"), { timeout: 30000 });
  await scanForm(S.page, "mappings-file-checked", ["file-preview", "preview-rows", "file-confirm"], "Source mappings: the checked file's preview, every row classified");
  const rows = await S.page.$$eval(`${sel("preview-rows")} tbody tr`, (trs) => trs.map((t) => ({ status: t.getAttribute("data-status"), text: t.innerText })));
  const after = (await api(S.page, "GET", "setup/mappings")).body?.sources?.[0]?.mappings?.length ?? 0;
  const by = (code) => rows.filter((r) => r.text.includes(code)).map((r) => r.status);
  check("05-C mapping preview: every row classified with a reason; formula-like cells are data; out-of-scope, ambiguous, invalid and name-like codes are not guessed; the preview writes nothing",
    ok(fx.exit === 0 && by("STORE-TAM")[0] === "mapped" && by("STAFF-MEAL")[0] === "excluded" && by("STORE-ORC")[0] === "invalid" && by("STORE-DUP").every((s) => s === "ambiguous")
      && by("STORE-GUESS")[0] === "invalid" && rows.some((r) => r.status === "invalid" && /formula/i.test(r.text)) && by("STORE-BAD")[0] === "invalid" && before === after),
    { rows: rows.map((r) => r.status), written_by_preview: after - before });
  await S.page.click(sel("filter-invalid"));
  await shots(S.page, "11-mapping-preview");
  check("05-E accessibility probe (mappings)", ok(await a11y(S.page, "mappings")), results.a11y.mappings);
  await S.page.click(sel("filter-all"));
  const batch = await pageJson(S.page, "/api/auth/session");
  mark(batch.body?.csrf_token);
  // A second preview of the same file, never confirmed: once the mappings move on, it is stale.
  const preview = await api(S.page, "POST", "setup/mappings/batches", { source: "pos-synthetic", account: "main-till", csv: MAPPING_FILE });
  await S.page.click(sel("file-confirm"));
  const confirmed = await confirm(S.page, "initial_mapping");
  const F = await person("dm-finance");
  const rec1 = (await api(F.page, "GET", "setup/mappings/reconciliation?source=pos-synthetic&account=main-till")).body;
  await wizard(F.page, "mappings");
  await F.page.waitForSelector(sel("eligible"), { timeout: 15000 }).catch(() => {});
  const recUi1 = await F.page.$eval(sel("reconciliation"), (e) => e.innerText).catch(() => "");
  const recUiNote = await F.page.$eval(sel("amounts-only"), (e) => e.innerText).catch(() => "");
  // The steward maps STORE-JUR through the UI.
  await wizard(S.page, "mappings");
  await S.page.click(sel("map-STORE-JUR"));
  const decisionOpened = await focusedId(S.page);
  await scanForm(S.page, "mappings-decision-initial", ["decision-form-title", "decision-destination", "decision-submit"], "Source mappings: Map a code, just opened");
  await S.page.click(sel("decision-submit"));
  await sleep(300);
  const decisionWiring = await errorWiring(S.page);
  const decisionLink = await summaryLinkByKeyboard(S.page);
  await scanForm(S.page, "mappings-decision-invalid", ["error-summary", "decision-destination", "decision-submit"], "Source mappings: Map a code after a failed submit (no destination)");
  await S.page.selectOption(sel("decision-destination"), "outlet:jurong-east");
  await scanForm(S.page, "mappings-decision-corrected", ["decision-destination", "decision-submit"], "Source mappings: Map a code, corrected and not yet sent");
  await S.page.click(sel("decision-submit"));
  const decided = await confirm(S.page, "map_outlet");
  await sleep(600);
  await scanForm(S.page, "mappings-decision-saved", ["setup-saved", "source-pos-synthetic-main-till"], "Source mappings: after a confirmed mapping decision");
  check("DM-05R.K mappings: the mapping form's heading takes focus on opening; failed submits (file check and mapping) focus an error summary (role=alert) whose first link reaches the field by keyboard; invalid fields name their messages",
    ok(decisionOpened === "decision-form-title" && wiringOk(fileWiring) && fileLink.landed && wiringOk(decisionWiring) && decisionLink.landed),
    { opened: decisionOpened, file: { ...fileWiring, keyboard_link: fileLink }, decision: { ...decisionWiring, keyboard_link: decisionLink } }, "NEW");
  const rec2 = (await api(F.page, "GET", "setup/mappings/reconciliation?source=pos-synthetic&account=main-till")).body;
  const replay = uiBatch?.batch_id ? await api(S.page, "POST", `setup/mappings/batches/${uiBatch.batch_id}/confirm`, { digest: uiBatch.digest, reason: "initial_mapping" }) : null;
  const lateOther = preview.status === 200 ? await api(S.page, "POST", `setup/mappings/batches/${preview.body.batch_id}/confirm`, { digest: preview.body.digest, reason: "initial_mapping" }) : null;
  const rec3 = (await api(F.page, "GET", "setup/mappings/reconciliation?source=pos-synthetic&account=main-till")).body;
  const sgd = (r) => r?.lines?.find((l) => l.currency === "SGD") ?? {};
  check("05-C reconciliation: SGD 100 mapped and SGD 40 unmapped shows 100 eligible with incomplete coverage; after the authorised mapping 140; a replay changes nothing (140)",
    ok(confirmed === 200 && sgd(rec1).eligible === "100.00" && sgd(rec1).unmapped === "40.00" && rec1.coverage === "incomplete" && /100\.00/.test(recUi1) && /amounts/.test(recUiNote)
      && decided === 200 && sgd(rec2).eligible === "140.00" && rec2.coverage === "complete" && replay?.status === 200 && replay.body?.outcome === "already_confirmed" && sgd(rec3).eligible === "140.00"),
    { confirmed, decided, finance_ui_shows_100: /100\.00/.test(recUi1), finance_ui_amounts_only: /amounts/.test(recUiNote), before: [sgd(rec1).eligible, sgd(rec1).unmapped, rec1?.coverage], after: [sgd(rec2).eligible, rec2?.coverage], replay: replay?.body?.outcome ?? replay?.body?.code, replay_after: sgd(rec3).eligible });
  check("05-C a preview made before a later decision cannot be confirmed: refused as stale, nothing applied",
    ok(lateOther?.status === 409 && lateOther.body?.code === "stale" && sgd(rec3).eligible === "140.00"), { status: lateOther?.status, code: lateOther?.body?.code });
  await wizard(F.page, "mappings");
  await shots(F.page, "12-reconciliation", STATE_WIDTHS);
  // Decisions persist with actor, reason and time; a stale decision is refused.
  const view = (await api(S.page, "GET", "setup/mappings")).body.sources[0];
  const decision = view.mappings.find((m) => m.source_code === "STORE-JUR");
  const staleDecision = await api(S.page, "POST", "setup/mappings/decisions", { source: "pos-synthetic", account: "main-till", source_code: "STORE-ORC", destination_kind: "outlet", destination_key: "woodlands", effective_from: "2026-01-01", expected_revision: 0, reason: "correction" });
  check("05-C decisions are kept with actor, reason and time; a stale decision is refused",
    ok(Boolean(decision?.decided_by && decision.reason === "map_outlet" && decision.decided_at) && staleDecision.status === 409), { decided_by: Boolean(decision?.decided_by), stale: staleDecision.body?.code });
  // Limits: the steward sees no amounts; Today is untouched.
  const stewardAmounts = await api(S.page, "GET", "setup/mappings/reconciliation?source=pos-synthetic&account=main-till");
  const stewardConnections = await api(S.page, "GET", "setup/connections");
  const stewardUiAmounts = Boolean(await S.page.$(sel("reconciliation")));
  const stewardDirectory = await api(S.page, "GET", "setup/people");
  const stewardLookup = await api(S.page, "POST", "setup/owner-candidates", LOOKUP(["tampines"]));
  results.matrix.push(["data steward", "people directory", "API", stewardDirectory.status], ["data steward", "connection owner lookup", "API", stewardLookup.status]);
  check("DM-05R.P a data steward (no people or connection rights): the directory and the owner lookup are both refused (403)",
    ok(stewardDirectory.status === 403 && stewardLookup.status === 403), { directory: stewardDirectory.status, lookup: stewardLookup.status }, "NEW");
  results.matrix.push(["data steward", "mapping metadata", "UI+API", "allowed"], ["data steward", "reconciliation amounts", "API", stewardAmounts.status], ["data steward", "connections", "API", stewardConnections.status]);
  check("05-D/05-E steward limits: mapping metadata only (no amounts in UI or API, no connections)",
    ok(navSetup && stewardAmounts.status === 403 && stewardConnections.status === 403 && !stewardUiAmounts), { amounts: stewardAmounts.status, connections: stewardConnections.status });
  const today1 = await todayFigures(M.page, true);
  check("05-C no change to Today: the manager's Today is the same before and after mapping and reconciliation",
    ok(fy.exit === 0 && today0.length > 0 && today0 === today1), { chars: today0.length });
  await S.ctx.close();
  await F.ctx.close();
  return M;
}
async function todayFigures(page, reload = false) {
  if (reload) await page.reload({ waitUntil: "networkidle" });
  else await page.goto(`${WEB}/today`, { waitUntil: "networkidle" });
  await page.waitForSelector(sel("today-root"), { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="today-loading"]'), null, { timeout: 30000 }).catch(() => {});
  await sleep(500);
  return page.evaluate(() => (document.querySelector("main")?.innerText ?? "").replace(/\d+ (seconds?|minutes?) ago|just now/gi, ""));
}

async function connections() {
  const I = await person("dm-it-admin");
  const p = I.page;
  const itNav = Boolean(await p.$(sel("nav-setup")));
  await wizard(p, "connections");
  check("05-D connections empty: an empty registry that says who registers accounts", ok(Boolean(await p.$(sel("connections-empty")))));
  const net = recordApi(p);
  recordLookups(p, "IT administrator");
  const stops = [];
  const T = async (id, o) => { const t = await tabTo(p, id, o); stops.push(...t.stops); return t; };
  // Facebook page through the UI (DM-05R: opened, failed, completed by keyboard, owner from the picker).
  await p.click(sel("connection-add"));
  const opened = await focusedId(p);
  await scanForm(p, "connections-register-initial", ["connection-form-title", "connection-provider", "connection-name", "connection-parent", "owner-picker-toggle", "connection-submit"], "Connections: Register an account, just opened");
  await p.click(sel("connection-submit"));
  await sleep(300);
  const wiring = await errorWiring(p);
  const viaKeys = await summaryLinkByKeyboard(p);
  check("DM-05R.K connections: opening the form focuses its heading; a failed submit focuses the error summary (role=alert); its first link reaches the field by keyboard; every invalid field names its message",
    ok(opened === "connection-form-title" && wiringOk(wiring) && viaKeys.landed), { opened, ...wiring, keyboard_link: viaKeys }, "NEW");
  await shots(p, "r5-01-validation-errors", STATE_WIDTHS, { viewport: true, at: ".dm-error-summary" });
  await scanForm(p, "connections-register-invalid", ["error-summary", "connection-provider", "connection-name", "connection-parent", "connection-submit"], "Connections: Register an account after a failed submit (nothing chosen)");
  // Keyboard alone from the heading; a field the keyboard could not complete is done by mouse and reported.
  await p.focus(sel("connection-form-title"));
  const keys = {};
  const step = async (name, keyboard, mouse) => { let done = false; try { done = Boolean(await keyboard()); } catch { done = false; } keys[name] = done; if (!done) await mouse(); };
  await step("provider", async () => (await T("connection-provider")).presses > 0 && typeOption(p, "connection-provider", "facebook_page"), () => p.selectOption(sel("connection-provider"), "facebook_page"));
  await p.waitForFunction(() => document.querySelectorAll('[data-testid="connection-credential"] option').length > 1, null, { timeout: 15000 });
  const credential = await p.$eval(sel("connection-credential"), (s) => [...s.options].find((o) => o.textContent === "Test Facebook page")?.value ?? "");
  await step("credential", async () => (await T("connection-credential")).presses > 0 && typeOption(p, "connection-credential", credential), () => p.selectOption(sel("connection-credential"), credential));
  await step("name", async () => { if ((await T("connection-name")).presses < 0) return false; await p.keyboard.type("Tampines page", { delay: 10 }); return (await p.inputValue(sel("connection-name"))) === "Tampines page"; }, () => p.fill(sel("connection-name"), "Tampines page"));
  await step("parent", async () => (await T("connection-parent")).presses > 0 && typeOption(p, "connection-parent", `company:${COMPANY.key}`), () => p.selectOption(sel("connection-parent"), `company:${COMPANY.key}`));
  await step("outlet", async () => { if ((await T("connection-outlet-tampines")).presses < 0) return false; await p.keyboard.press("Space"); return p.isChecked(sel("connection-outlet-tampines")); }, () => p.check(sel("connection-outlet-tampines")));
  // The owner picker by keyboard: open, list, try to submit without choosing, search, choose, Escape.
  const toToggle = await T("owner-picker-toggle");
  await p.keyboard.press("Enter");
  await p.waitForSelector(sel("owner-option"), { timeout: 15000 });
  await sleep(200);
  const searchFocused = (await focusedId(p)) === "owner-search";
  const listed = await p.$$eval(sel("owner-option"), (els) => els.length);
  await shots(p, "r5-02-owner-picker-open", STATE_WIDTHS, { viewport: true, at: sel("owner-search") });
  await scanForm(p, "connections-owner-picker-open", ["owner-picker", "owner-search", "owner-status", "owner-option", "owner-done"], "Connections: the owner picker expanded, eligible people listed");
  await p.focus(sel("owner-search"));
  const toSubmit = await T("connection-submit");
  await p.keyboard.press("Enter");
  await sleep(300);
  const ownerWiring = await errorWiring(p);
  const ownerLink = await summaryLinkByKeyboard(p);
  const ownerProblem = await p.$eval(sel("owner-error"), (e) => e.textContent ?? "").catch(() => "");
  await shots(p, "r5-03-owner-required", STATE_WIDTHS, { viewport: true, at: sel("owner-error") });
  await scanForm(p, "connections-owner-required", ["error-summary", "owner-picker", "owner-error", "owner-option", "connection-submit"], "Connections: the open picker after a submit with no one chosen");
  await p.focus(sel("owner-picker-toggle"));
  await T("owner-search");
  await p.keyboard.type("Manager A", { delay: 20 });
  await p.waitForFunction(() => document.querySelectorAll('[data-testid="owner-option"]').length === 1 && !/Searching/.test(document.querySelector('[data-testid="owner-status"]')?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  const announced = await p.$eval(sel("owner-status"), (e) => e.textContent ?? "");
  await T("owner-option");
  await p.keyboard.press("Space");
  await sleep(150);
  const chosenLine = await p.$eval(sel("owner-current"), (e) => e.textContent ?? "");
  // DM-05R-F: choosing someone clears the owner problem at once (message, summary line, link), without moving focus.
  const ownerAfterChoice = await p.evaluate(() => ({ error: Boolean(document.querySelector('[data-testid="owner-error"]')), summary: document.querySelector('[data-testid="error-summary"]')?.textContent ?? "",
    focus: document.activeElement?.getAttribute("data-testid") ?? null }));
  check("DM-05R-F the owner picker revalidates: once someone is chosen the owner problem leaves the field and the summary at once, the other problems' state is kept and focus stays on the chosen option",
    ok(!ownerAfterChoice.error && !/Choose one of the listed people/.test(ownerAfterChoice.summary) && ownerAfterChoice.focus === "owner-option"), ownerAfterChoice, "NEW");
  await p.keyboard.press("Escape");
  await sleep(250);
  const escaped = { closed: !(await p.$(sel("owner-picker"))), focus: await focusedId(p) };
  await step("read comments", async () => { if ((await T("Read comments")).presses < 0) return false; await p.keyboard.press("Space"); return true; }, () => p.getByLabel("Read comments", { exact: false }).first().check().catch(() => {}));
  await scanForm(p, "connections-register-corrected", ["connection-provider", "connection-name", "owner-current", "owner-picker-toggle", "connection-submit"], "Connections: Register an account, corrected with an owner chosen and not yet sent");
  // Review and confirm by keyboard.
  await T("connection-submit");
  await p.keyboard.press("Enter");
  await p.waitForSelector(sel("confirm-change"), { timeout: 15000 });
  const ownerLine = await p.$eval(sel("confirm-change"), (e) => e.innerText).catch(() => "");
  await scanForm(p, "connections-confirm", ["confirm-change", "confirm-reason", "confirm-submit"], "Connections: the confirmation dialog, open");
  const dialogFocus = await focusedId(p);
  const saving = p.waitForResponse((r) => r.url().endsWith("/api/backend/setup/connections") && r.request().method() === "POST", { timeout: 30000 });
  const toConfirm = await T("confirm-submit");
  await p.keyboard.press("Enter");
  const registered = await saving.then((r) => r.status()).catch(() => null);
  await p.waitForSelector(sel("confirm-change"), { state: "detached", timeout: 15000 }).catch(() => {});
  await sleep(600);
  const returned = await focusedId(p);
  const card = sel("connection-facebook_page-fb-test-tampines");
  await p.waitForSelector(card);
  const cardText = await p.$eval(card, (e) => e.innerText);
  await shots(p, "r5-04-owner-assigned", STATE_WIDTHS, { viewport: true, at: card });
  await scanForm(p, "connections-saved", ["setup-saved", "connection-owner-name", "connection-add"], "Connections: after the confirmed registration with its owner");
  results.dm05r.keyboard.connections = { fields: keys, presses: { toggle: toToggle.presses, submit: toSubmit.presses, confirm: toConfirm.presses }, dialog_focus: dialogFocus };
  check("05-D accountable owner named through Setup (from the owner picker, without the people directory); the confirmation says ownership grants no access",
    ok(registered === 200 && /Synthetic Manager A/.test(ownerLine) && /grants no access/i.test(ownerLine) && /Owner\s*Synthetic Manager A/.test(cardText)), {});
  check("DM-05R.K keyboard alone: the form is completed with Tab, typing and Space; the owner picker opens from its button with focus in the search, lists eligible people, narrows as you type (announced in a status line), is chosen with Space and closes with Escape back to its button; a submit with the list open and no choice names the owner problem and its link returns to the picker; the confirmation is reached and sent by keyboard and focus then returns to 'Register an account'",
    ok(Object.values(keys).every(Boolean) && toToggle.presses > 0 && searchFocused && listed >= 2 && ownerWiring.summary_focused && /Choose one of the listed people/.test(ownerProblem) && ownerLink.landed
      && /^1 eligible person/.test(announced) && /Synthetic Manager A/.test(chosenLine) && escaped.closed && escaped.focus === "owner-picker-toggle" && toConfirm.presses > 0 && registered === 200 && returned === "connection-add"),
    { fields_by_keyboard: keys, listed, search_focused: searchFocused, owner_problem_named: Boolean(ownerProblem), owner_link_to_picker: ownerLink.landed, announced, escape: escaped, dialog_focus: dialogFocus, focus_after_save: returned }, "NEW");
  const ringless = [...new Set(stops.filter((s) => !s.ring).map((s) => s.id))];
  results.dm05r.focus.connections = { stops: stops.length, without_ring: ringless };
  check("DM-05R.K visible focus: every control reached by Tab in the registration, the picker and the confirmation showed a focus indicator",
    ok(stops.length > 5 && ringless.length === 0), { stops: stops.length, without_ring: ringless }, "NEW");
  // A reply that arrives after the scope changed: the first lookup is held 3 s while the outlet changes.
  let held = 0;
  await p.route("**/api/backend/setup/owner-candidates", async (route) => {
    let body = {};
    try { body = JSON.parse(route.request().postData() ?? "{}"); } catch { body = {}; }
    if (held === 0 && JSON.stringify(body.outlets) === '["tampines"]') { held += 1; await sleep(3000); }
    await route.fallback().catch(() => {});
  });
  await p.click(sel("connection-add"));
  await p.selectOption(sel("connection-provider"), "facebook_page");
  await p.fill(sel("connection-name"), "Scope test");
  await p.selectOption(sel("connection-parent"), `company:${COMPANY.key}`);
  await p.check(sel("connection-outlet-tampines"));
  await p.click(sel("owner-picker-toggle"));
  await sleep(400);
  await p.check(sel("connection-outlet-jurong-east"));
  await sleep(4000);
  const lateNames = await p.$$eval(sel("owner-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await p.unroute("**/api/backend/setup/owner-candidates");
  await p.locator("label.dm-owner-option", { hasText: NAMES.finance }).locator("input").check();
  const picked = await p.$eval(sel("owner-current"), (e) => e.textContent ?? "");
  await p.selectOption(sel("connection-parent"), "brand:b-alpha");
  await sleep(1500);
  const cleared = { owner: await p.$eval(sel("owner-current"), (e) => e.textContent ?? ""), notice: await p.$eval(sel("owner-notice"), (e) => e.textContent ?? "") };
  await p.locator(sel("connection-form")).getByRole("button", { name: "Cancel" }).click();
  await sleep(400);
  const cancelReturn = await focusedId(p);
  check("DM-05R.D a lookup reply held 3 s while the outlet changed from Tampines to Jurong East is dropped: the list shows only people for Jurong East (Manager A, who covers only Tampines, is absent); a choice is cleared, visibly and in a status message, when the scope changes again; Cancel returns focus to 'Register an account'",
    ok(held === 1 && lateNames.length >= 2 && !lateNames.some((n) => n.includes(NAMES["manager-a"])) && picked.includes(NAMES.finance) && /None/.test(cleared.owner) && /scope changed/i.test(cleared.notice) && cancelReturn === "connection-add"),
    { held, listed_after: lateNames.length, manager_a_listed: lateNames.some((n) => n.includes(NAMES["manager-a"])), cleared_owner: cleared.owner.trim(), notice: cleared.notice, focus_after_cancel: cancelReturn }, "NEW");
  // Forged and out-of-scope owner choices; bounds; another company; an unknown outlet.
  const scoped = await api(p, "POST", "setup/owner-candidates", LOOKUP(["tampines"]));
  const sid = scoped.body?.candidates?.[0]?.selection_id;
  mark(sid);
  const reg = (extra) => api(p, "POST", "setup/connections", { provider: "facebook_page", provider_account_id: "fb-refused", display_name: "Refused", parent_kind: "company", parent_key: COMPANY.key, routing: "single_outlet", outlets: [{ outlet_key: "tampines", route_key: null }], allowed_operations: [], credential_id: null, reason: "setup", ...extra });
  const forged = await reg({ owner_selection: `os_${"0".repeat(40)}` });
  const otherScope = await reg({ outlets: [{ outlet_key: "woodlands", route_key: null }], owner_selection: sid });
  const wrongCompany = await api(p, "POST", "setup/owner-candidates", LOOKUP([], { parent_key: "another-company" }));
  const wrongOutlet = await api(p, "POST", "setup/owner-candidates", LOOKUP(["no-such-outlet"]));
  const overLimit = await api(p, "POST", "setup/owner-candidates", LOOKUP(["tampines"], { limit: 26 }));
  const bounded = await api(p, "POST", "setup/owner-candidates", LOOKUP([], { limit: 2 }));
  const refusedSaved = ((await api(p, "GET", "setup/connections")).body?.connections ?? []).some((c) => c.provider_account_id === "fb-refused");
  const code = (x) => `${x.status} ${x.body?.code ?? ""}`.trim();
  results.dm05r.refusals.browser = { forged: code(forged), other_scope: code(otherScope), another_company: code(wrongCompany), unknown_outlet: code(wrongOutlet), limit_26: code(overLimit), bounded: { status: bounded.status, count: bounded.body?.candidates?.length, truncated: bounded.body?.truncated } };
  check("DM-05R.P forged and out-of-scope owner choices are refused without saying who exists (422 owner_not_eligible for a made-up selection and for a Tampines selection used for Woodlands, nothing registered); another company and an unknown outlet are refused; a limit above 25 is refused; a lookup limited to 2 returns 2 and says more match",
    ok(scoped.status === 200 && Boolean(sid) && forged.status === 422 && forged.body?.code === "owner_not_eligible" && otherScope.status === 422 && otherScope.body?.code === "owner_not_eligible" && !refusedSaved
      && wrongCompany.status >= 400 && wrongOutlet.status >= 400 && overLimit.status === 422 && bounded.status === 200 && bounded.body?.candidates?.length === 2 && bounded.body?.truncated === true),
    results.dm05r.refusals.browser, "NEW");
  const never = await p.$eval(`${card} ${sel("sync-label")}`, (e) => e.textContent);
  const live = await p.$$eval(`${card} button[disabled][aria-describedby]`, (bs) => bs.map((b) => document.getElementById(b.getAttribute("aria-describedby"))?.textContent ?? ""));
  await p.click(`${card} ${sel("connection-verify")}`);
  await p.waitForSelector(`${card} ${sel("check-outcome")}`, { timeout: 30000 });
  const first = await p.$eval(`${card} ${sel("check-outcome")}`, (e) => e.getAttribute("data-outcome"));
  await sleep(500);
  const ready = await p.$eval(`${card} ${sel("connection-state")}`, (e) => e.textContent);
  check("05-D register through Setup: draft, then 'Ready for local testing' after a local check; 'Never synced'; live controls disabled, each with its explanation",
    ok(registered === 200 && never === "Never synced" && first === "ok" && /Ready for local testing/.test(ready ?? "") && live.length > 0 && live.every((t) => t.trim().length > 10)),
    { state: ready, live_controls: live.length });
  await shots(p, "13-connections");
  check("05-E accessibility probe (connections)", ok(await a11y(p, "connections")), results.a11y.connections);
  // Real local expiry and renewal.
  const exp = stack(["expire-credential", "--label", "Test Facebook page"]);
  await p.click(`${card} ${sel("connection-verify")}`);
  await p.waitForFunction((c) => document.querySelector(`${c} [data-testid="check-outcome"]`)?.getAttribute("data-outcome") === "expired", card, { timeout: 30000 }).catch(() => {});
  await sleep(500);
  const expiredState = await p.$eval(`${card} ${sel("connection-state")}`, (e) => e.textContent);
  await shots(p, "14-expired", STATE_WIDTHS);
  await p.click(`${card} ${sel("connection-reauth")}`);
  await p.selectOption(sel("reauth-choice"), { label: "Test Facebook page renewed" });
  await p.click(sel("reauth-submit"));
  const renewed = await confirm(p, "renewed");
  await p.click(`${card} ${sel("connection-verify")}`);
  await p.waitForFunction((c) => document.querySelector(`${c} [data-testid="check-outcome"]`)?.getAttribute("data-outcome") === "ok", card, { timeout: 30000 }).catch(() => {});
  await sleep(500);
  const renewedState = await p.$eval(`${card} ${sel("connection-state")}`, (e) => e.textContent);
  check("05-D real local expiry and renewal: an expired test authorisation needs reauthorisation; a renewed reference is ready again after a check",
    ok(exp.exit === 0 && /Needs reauthorisation/.test(expiredState ?? "") && renewed === 200 && /Ready for local testing/.test(renewedState ?? "")), { expired: expiredState, renewed: renewedState, expiry_command_exit: exp.exit });
  // Gmail (explicit routing) and the slow Instagram account through the API.
  const choices = async (provider) => (await api(p, "GET", `setup/connections/credentials?provider=${provider}`)).body?.choices ?? [];
  const gmailCred = (await choices("gmail")).find((c) => c.provider_account_id === "buying@example.test");
  const igCred = (await choices("instagram"))[0];
  // DM-05R-F: verification needs an eligible owner for the whole scope, so each gets one.
  const ownerFor = async (provider, outlets, name) => {
    const r = await api(p, "POST", "setup/owner-candidates", LOOKUP(outlets, { provider, query: name.replace(/^Synthetic /, "").toLowerCase() }));
    const id = r.body?.candidates?.find((c) => c.display_name === name)?.selection_id ?? null;
    mark(id);
    return id;
  };
  const gmail = await api(p, "POST", "setup/connections", { provider: "gmail", provider_account_id: "buying@example.test", display_name: "Buying mailbox", parent_kind: "company", parent_key: COMPANY.key, routing: "explicit", outlets: [{ outlet_key: "tampines", route_key: "buying-tampines" }, { outlet_key: "jurong-east", route_key: "buying-jurong" }], allowed_operations: ["read_thread"], credential_id: gmailCred?.credential_id ?? null, owner_selection: await ownerFor("gmail", ["tampines", "jurong-east"], NAMES.steward), reason: "setup" });
  const dup = await api(p, "POST", "setup/connections", { provider: "gmail", provider_account_id: "buying@example.test", display_name: "Another", parent_kind: "company", parent_key: COMPANY.key, routing: "single_outlet", outlets: [{ outlet_key: "woodlands", route_key: null }], allowed_operations: [], credential_id: null, reason: "setup" });
  const gv = gmail.status === 200 ? await api(p, "POST", `setup/connections/${gmail.body.connection_id}/verify`, {}) : null;
  const ig = await api(p, "POST", "setup/connections", { provider: "instagram", provider_account_id: igCred?.provider_account_id ?? "ig-test-alpha", display_name: "Alpha Instagram", parent_kind: "company", parent_key: COMPANY.key, routing: "single_outlet", outlets: [{ outlet_key: "tampines", route_key: null }], allowed_operations: [], credential_id: igCred?.credential_id ?? null, owner_selection: await ownerFor("instagram", ["tampines"], NAMES["manager-a"]), reason: "setup" });
  await wizard(p, "connections");
  const reviews = await p.$eval(sel("connection-reviews"), (e) => e.innerText).catch(() => "");
  check("05-D unknown accounts go to review and conflicting duplicates are refused",
    ok(gmail.status === 200 && gv?.body?.outcome === "ok" && /ops@example\.test/.test(reviews) && dup.status === 409), { gmail_check: gv?.body?.outcome, duplicate: `${dup.status} ${dup.body?.code}` });
  // A delayed check (4 s) overtaken by a revocation: the late result cannot reactivate.
  const igCard = sel("connection-instagram-ig-test-alpha");
  const before = (await api(p, "GET", "setup/connections")).body.connections.find((c) => c.provider === "instagram");
  await p.click(`${igCard} ${sel("connection-verify")}`);
  await sleep(1000);
  const revoke = await api(p, "POST", `setup/connections/${before.connection_id}/state`, { expected_revision: before.revision, state: "revoked", reason: "lost_access" });
  await p.waitForSelector(`${igCard} ${sel("check-outcome")}`, { timeout: 30000 });
  const late = await p.$eval(`${igCard} ${sel("check-outcome")}`, (e) => e.getAttribute("data-outcome"));
  await sleep(800);
  const igAfter = (await api(p, "GET", "setup/connections")).body.connections.find((c) => c.provider === "instagram");
  const again = await api(p, "POST", `setup/connections/${before.connection_id}/verify`, {});
  check("05-D revocation is immediate: a delayed check from the old revision is reported stale and the connection stays revoked",
    ok(ig.status === 200 && revoke.status === 200 && late === "stale" && igAfter.state === "revoked" && again.status >= 400), { late, state: igAfter.state, verify_after: again.status });
  await wizard(p, "connections");
  await shots(p, "15-connections-registry");
  // IT configures without reading inbox or financial data; no credential value anywhere.
  const itToday = await api(p, "GET", "today?outlet_id=tampines");
  const itRec = await api(p, "GET", "setup/mappings/reconciliation?source=pos-synthetic&account=main-till");
  const itPeople = await api(p, "GET", "setup/people");
  const itAccess = await api(p, "GET", `setup/people/${IDS["manager-a"]}/access`);
  const itAssign = await api(p, "POST", `setup/people/${IDS["it-admin"]}/access`, { action: "assign", role: "administrator", scope_kind: "company", scope_key: COMPANY.key, grant_ids: [], reason: "setup" });
  const noDirectory = itPeople.status === 403;
  const itOrg = (await api(p, "GET", "setup/organisation")).body?.nodes ?? [];
  await wizard(p, "people");
  const peopleRefused = Boolean(await p.$(sel("people-not-yours"))) && !(await p.$('[data-testid^="open-person-"]'));
  await shots(p, "16-denied-it-people", STATE_WIDTHS);
  const page = await p.content();
  const leak = /test-cred:/.test(page) || ALL_TEXT.some((t) => /test-cred:/.test(t));
  results.matrix.push(["IT administrator", "connections", "UI+API", "allowed"], ["IT administrator", "Today", "API", itToday.status], ["IT administrator", "reconciliation amounts", "API", itRec.status], ["IT administrator", "people directory", "API", itPeople.status], ["IT administrator", "connection owner lookup", "UI+API", scoped.status], ["IT administrator", "someone's access", "UI+API", itAccess.status], ["IT administrator", "grant self administrator", "API", itAssign.status]);
  check("05-D IT limits: configures channels, but no Today, no amounts, no people directory and no one's access (owners come from the owner picker); organisation routing view without owners",
    ok(itNav && itToday.status === 403 && itRec.status === 403 && noDirectory && itAccess.status === 403 && itAssign.status === 403 && peopleRefused && itOrg.length > 0 && itOrg.every((n) => n.owner === null) && !itOrg.some((n) => n.kind === "legal_entity" || n.kind === "project")),
    { today: itToday.status, amounts: itRec.status, directory: itPeople.status, access: itAccess.status, assign_self: itAssign.status, ui_notice: peopleRefused, org_kinds: [...new Set(itOrg.map((n) => n.kind))] });
  check("05-D credentials are opaque references: no credential value in any page, API answer or URL this run saw", ok(!leak));
  // DM-05R: what the IT administrator's own browser asked for and kept.
  const storage = await p.evaluate(async () => ({ local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), caches: "caches" in window ? await caches.keys() : [] }));
  const html = await p.evaluate(async () => (await fetch("/setup?step=connections", { credentials: "same-origin", cache: "no-store" })).text());
  const others = [NAMES.steward, NAMES.finance, NAMES["manager-b"], NAMES["former-owner"], "First Admin"];
  const itLookups = results.dm05r.lookups.filter((l) => l.who === "IT administrator");
  const lookupShape = itLookups.filter((l) => l.status === 200).every((l) => JSON.stringify(l.top) === '["candidates","truncated"]' && l.fields.every((f) => ["display_name", "label", "selection_id"].includes(f)));
  results.dm05r.network.it_administrator = [...new Set(net)].sort();
  results.dm05r.storage.it_administrator = { local_keys: Object.keys(JSON.parse(storage.local)), session_keys: Object.keys(JSON.parse(storage.session)), cache_storage: storage.caches.length };
  const exposed = others.filter((n) => html.includes(n) || storage.local.includes(n) || storage.session.includes(n));
  check("DM-05R.P the connection-only IT administrator's browser never asked for the people directory: its own requests include the owner lookup and no setup/people call (the People step included); lookup replies carry only candidates [selection_id, display_name, label] and truncated; no other person's name is in the page HTML or in local or session storage, and Cache Storage is unused",
    ok(!net.some((x) => /setup\/people/.test(x)) && net.includes("POST setup/owner-candidates") && itLookups.length > 0 && lookupShape && exposed.length === 0 && storage.caches.length === 0),
    { requests: results.dm05r.network.it_administrator, lookups: itLookups.length, lookup_shape: lookupShape, names_exposed: exposed.length, storage: results.dm05r.storage.it_administrator }, "NEW");
  const providers = (await api(p, "GET", "setup/connections")).body;
  for (const pr of providers?.providers ?? []) {
    const cs = (providers.connections ?? []).filter((c) => c.provider === pr.key);
    results.providers[pr.label] = {
      registered: cs.length, states: cs.map((c) => c.state), local_check: cs.map((c) => c.readiness.local_check),
      provider_verification: "not_verified", live_operations: pr.operations.every((o) => o.live_available === false) ? "NOT RUN (no adapter in DM-05)" : "unexpected",
    };
  }
  await I.ctx.close();
}

async function managerLimits(M, ADM) {
  const p = M.page;
  await todayFigures(p, true);
  const nav = Boolean(await p.$(sel("nav-setup")));
  await p.goto(`${WEB}/setup`, { waitUntil: "networkidle" });
  await p.waitForSelector(sel("setup-not-available"), { timeout: 30000 }).catch(() => {});
  const notForYou = Boolean(await p.$(sel("setup-not-available")));
  await shots(p, "17-denied-manager", STATE_WIDTHS);
  const st = await api(p, "GET", "setup/status");
  const cn = await api(p, "GET", "setup/connections");
  const grant = await api(p, "POST", `setup/people/${IDS["manager-a"]}/access`, { action: "assign", role: "administrator", scope_kind: "company", scope_key: COMPANY.key, grant_ids: [], reason: "setup" });
  const node = await nodeApi(p, { kind: "market", key: "my", name: "Mine", parents: [`company:${COMPANY.key}`] });
  const admin = await api(p, "POST", `admin/employees/${IDS["manager-b"]}/status`, { status: "disabled", reason: "left_company" });
  const mDirectory = await api(p, "GET", "setup/people");
  const mLookup = await api(p, "POST", "setup/owner-candidates", LOOKUP(["tampines"]));
  results.dm05r.network.outlet_manager = [...new Set(M.net ?? [])].sort();
  results.matrix.push(["outlet manager", "people directory", "API", mDirectory.status], ["outlet manager", "connection owner lookup", "API", mLookup.status]);
  check("DM-05R.P an outlet manager: the directory and the owner lookup are refused (403), and the manager's own pages never requested either",
    ok(mDirectory.status === 403 && mLookup.status === 403 && !(M.net ?? []).some((x) => /setup\/(people|owner-candidates)/.test(x))), { directory: mDirectory.status, lookup: mLookup.status, page_requests: results.dm05r.network.outlet_manager }, "NEW");
  results.matrix.push(["outlet manager", "Today (own outlet)", "UI", "allowed"], ["outlet manager", "Setup", "UI", notForYou ? "not offered" : "shown"], ["outlet manager", "setup status", "API", st.status],
    ["outlet manager", "connections", "API", cn.status], ["outlet manager", "grant self administrator", "API", grant.status], ["outlet manager", "create organisation record", "API", node.status], ["outlet manager", "disable an employee", "API", admin.status]);
  check("05-E manager limits: no Setup link, Setup says it isn't theirs, and every administrative request is refused by the API",
    ok(!nav && notForYou && st.status === 403 && cn.status === 403 && grant.status === 403 && node.status === 403 && admin.status === 403),
    { status: st.status, connections: cn.status, grant: grant.status, node: node.status, admin: admin.status });
  // Ownership grants nothing: Manager B owns Jurong East; their only grant (DM-05R-F) is the
  // delegated administration of Brand Alpha that made them eligible, which carries no Today.
  const B = await person("dm-manager-b");
  const bToday = await api(B.page, "GET", "today?outlet_id=jurong-east");
  const bConnections = await api(B.page, "GET", "setup/connections");
  const bDirectory = await api(B.page, "GET", "setup/people");
  check("05-D ownership grants nothing: the owner of Jurong East (whose only grant is delegated administration of Brand Alpha) sees no Today for it, no connections and no people directory",
    ok(bToday.status === 403 && bConnections.status === 403 && bDirectory.status === 403), { today: bToday.status, connections: bConnections.status, directory: bDirectory.status });
  await B.ctx.close();
  // The offline transfer: Manager A moves from Tampines to Jurong East while offline.
  await p.goto(`${WEB}/today`, { waitUntil: "networkidle" });
  await todayFigures(p);
  const t0 = await p.evaluate(() => document.body.innerText); // the outlet's name is in the header, outside <main>
  await M.ctx.setOffline(true);
  await p.waitForSelector(sel("privacy-mask"), { timeout: 10000 }).catch(() => {});
  const grants = (await api(ADM.page, "GET", `setup/people/${IDS["manager-a"]}/access`)).body?.grants ?? [];
  const revoke = await api(ADM.page, "POST", `setup/people/${IDS["manager-a"]}/access`, { action: "revoke", grant_ids: grants.filter((g) => g.live && g.scope_key === "tampines").map((g) => g.grant_id), reason: "transfer" });
  const assign = await api(ADM.page, "POST", `setup/people/${IDS["manager-a"]}/access`, { action: "assign", role: "outlet_manager", scope_kind: "outlet", scope_key: "jurong-east", grant_ids: [], reason: "transfer" });
  await M.ctx.setOffline(false);
  await p.waitForSelector(sel("privacy-mask"), { state: "detached", timeout: 30000 }).catch(() => {});
  await p.waitForSelector(sel("today-root"), { timeout: 30000 }).catch(() => {});
  await sleep(1500);
  const t1 = await p.evaluate(() => document.body.innerText);
  check("05-F offline transfer: after reconnecting, no Tampines data remains; Today shows Jurong East only",
    ok(/Tampines/.test(t0) && revoke.status === 200 && assign.status === 200 && !/Tampines/.test(t1) && /Jurong East/.test(t1)),
    { before_tampines: /Tampines/.test(t0), revoke: revoke.status, assign: assign.status, after_tampines: /Tampines/.test(t1), after_jurong_east: /Jurong East/.test(t1) });
  await shots(p, "18-after-transfer", STATE_WIDTHS);
}

// ---------- DM-05R: owner review, conflicts, lost permission, layout ----------
async function ownerReview(ADM) {
  const I = await person("dm-it-admin");
  const p = I.page;
  const net = recordApi(p);
  recordLookups(p, "IT administrator (after the transfer)");
  await wizard(p, "connections");
  const card = sel("connection-facebook_page-fb-test-tampines");
  const form = `${card} [data-testid="connection-form"]`;
  const inCard = (id) => `${card} [data-testid="${id}"]`;
  await p.waitForSelector(card, { timeout: 30000 });
  // Manager A moved from Tampines to Jurong East: the page they own now needs review.
  const flagged = await p.$eval(card, (el) => {
    const verify = el.querySelector('[data-testid="connection-verify"]');
    return { badge: Boolean(el.querySelector('[data-testid="owner-review"]')), notice: /Choose an eligible owner/.test(el.querySelector('[data-testid="owner-review-notice"]')?.textContent ?? ""),
      fix: Boolean(el.querySelector('[data-testid="owner-fix"]')), verify_disabled: verify ? verify.disabled : null,
      verify_reason: Boolean(verify && (document.getElementById(verify.getAttribute("aria-describedby") ?? "")?.textContent ?? "").trim()) };
  });
  const fb = ((await api(p, "GET", "setup/connections")).body?.connections ?? []).find((c) => c.provider === "facebook_page");
  const verifyApi = fb ? await api(p, "POST", `setup/connections/${fb.connection_id}/verify`, {}) : null;
  const items = ((await api(p, "GET", "setup/status")).body?.steps ?? []).find((s) => s.id === "connections")?.items ?? [];
  const blocked = items.some((i) => i.state === "blocked" && /owner/i.test(JSON.stringify(i)));
  await shots(p, "r5-05-owner-review", STATE_WIDTHS, { viewport: true, at: sel("owner-review-notice") });
  check("DM-05R.O after Manager A's transfer away from Tampines the page's owner needs review: a badge and a 'Choose an eligible owner' notice with its fix on the card, the local check disabled with its reason, the setup item blocked, the API refuses the check (409 owner_review), readiness withdrawn (no longer ready_local) and nothing was reassigned",
    ok(flagged.badge && flagged.notice && flagged.fix && flagged.verify_disabled === true && flagged.verify_reason && verifyApi?.status === 409 && verifyApi.body?.code === "owner_review" && blocked && fb?.owner?.display_name === NAMES["manager-a"] && fb?.owner_state === "review" && fb?.state !== "ready_local"),
    { ...flagged, verify: verifyApi ? `${verifyApi.status} ${verifyApi.body?.code}` : null, setup_item_blocked: blocked, owner_kept: fb?.owner?.display_name === NAMES["manager-a"], state: fb?.state, owner_state: fb?.owner_state }, "NEW");
  // Resolved through the picker in the edit form.
  await p.click(inCard("connection-edit"));
  await p.waitForSelector(form);
  await scanForm(p, "connections-edit-review", [form, inCard("owner-review-note"), inCard("owner-picker-toggle"), inCard("owner-clear"), inCard("connection-submit")], "Connections: Change an account whose owner needs review, open");
  await p.click(inCard("owner-picker-toggle"));
  await p.waitForSelector(inCard("owner-option"), { timeout: 15000 });
  await sleep(300);
  const offered = await p.$$eval(inCard("owner-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await p.locator(`${card} label.dm-owner-option`, { hasText: NAMES.finance }).locator("input").check();
  await p.click(inCard("owner-done"));
  await p.click(inCard("connection-submit"));
  const fixed = await confirm(p, "correction");
  await sleep(600);
  const after = ((await api(p, "GET", "setup/connections")).body?.connections ?? []).find((c) => c.provider === "facebook_page");
  const verifyAfter = after ? await api(p, "POST", `setup/connections/${after.connection_id}/verify`, {}) : null;
  await wizard(p, "connections");
  await shots(p, "r5-06-owner-reassigned", STATE_WIDTHS, { viewport: true, at: sel("connection-facebook_page-fb-test-tampines") });
  check("DM-05R.O the review is resolved through the picker: Manager A is no longer offered for Tampines, an eligible person is chosen and confirmed, the flag clears and the local check runs again",
    ok(!offered.some((n) => n.includes(NAMES["manager-a"])) && offered.some((n) => n.includes(NAMES.finance)) && fixed === 200 && after?.owner?.display_name === NAMES.finance && after?.owner_state === "eligible" && verifyAfter?.status === 200),
    { offered: offered.length, manager_a_offered: offered.some((n) => n.includes(NAMES["manager-a"])), saved: fixed, verify_after: verifyAfter?.body?.outcome ?? verifyAfter?.status }, "NEW");
  // A conflict: the edit form is open when someone else changes the account; the save is refused as stale.
  await p.click(inCard("connection-edit"));
  await p.waitForSelector(form);
  const cur = ((await api(p, "GET", "setup/connections")).body?.connections ?? []).find((c) => c.provider === "facebook_page");
  const bump = await api(p, "POST", `setup/connections/${cur.connection_id}`, {
    expected_revision: cur.revision, display_name: cur.display_name, parent_kind: cur.parent_kind, parent_key: cur.parent_key, owner_action: "keep", owner_selection: null,
    allowed_operations: cur.operations.filter((o) => o.allowed).map((o) => o.key), routing: cur.routing, outlets: cur.outlets.map((o) => ({ outlet_key: o.outlet_key, route_key: o.route_key ?? null })), reason: "correction",
  });
  await p.fill(`${form} [data-testid="connection-name"]`, "Tampines page renamed");
  await p.click(inCard("connection-submit"));
  const stale = await confirm(p, "correction");
  const staleShown = Boolean(await p.$('[data-testid="setup-refused"][data-code="stale"]'));
  if (staleShown) await scanForm(p, "connections-edit-conflict", ['[data-testid="setup-refused"][data-code="stale"]'], "Connections: an edit refused as stale (conflict), with the way to load the latest version");
  else check("DM-05R.A connections-edit-conflict: the stale refusal is shown and scanned", "FAIL", { stale }, "NEW");
  check("DM-05R.C connections conflict: an edit opened before someone else's change is refused as stale (409) with the words and a way to load the latest; the other change stands",
    ok(bump.status === 200 && stale === 409 && staleShown), { other_change: bump.status, stale }, "NEW");
  // Long names: a 120-character account name.
  const longName = "Synthetic central purchasing and supplier correspondence account for the Woodlands outlet kitchen and its opening team";
  const longSaved = await api(p, "POST", "setup/connections", { provider: "outlook", provider_account_id: "long-name-account", display_name: longName.slice(0, 120), parent_kind: "company", parent_key: COMPANY.key, routing: "single_outlet", outlets: [{ outlet_key: "woodlands", route_key: null }], allowed_operations: [], credential_id: null, reason: "setup" });
  await wizard(p, "connections");
  const sideways = {};
  const original = p.viewportSize();
  for (const w of [360, 390, 768, 1024, 1440]) {
    for (const theme of ["light", "dark"]) {
      await p.setViewportSize(VIEW[w]);
      await p.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await sleep(200);
      sideways[`${w}/${theme}`] = await p.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
    }
  }
  await p.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await p.setViewportSize(original);
  await shots(p, "r5-07-long-names", [1440, 390, 360]);
  check("DM-05R.M long names (connections): a 120-character account name wraps; nothing scrolls sideways at 360 to 1440 px in either theme",
    ok(longSaved.status === 200 && Object.values(sideways).every((v) => v <= 1)), { saved: longSaved.status, sideways_px: sideways }, "NEW");
  // The open form at every width, both themes and 200% zoom; then reduced motion.
  await p.click(sel("connection-add"));
  await p.waitForSelector(sel("connection-form"));
  const failed = await layoutAll(p, "Connections: Register an account", "connection-submit");
  check("DM-05R.M connections at 360, 390, 768, 1024 and 1440 px in both themes and at 200% zoom: after a failed submit the errors, the focused field and the last row are never under the sticky bars, and nothing scrolls sideways",
    ok(failed.length === 0), { failed, passes: LAYOUT_SIZES.length * 2 }, "NEW");
  await p.click(sel("connection-provider")).catch(() => {});
  await p.selectOption(sel("connection-provider"), "facebook_page");
  await p.selectOption(sel("connection-parent"), `company:${COMPANY.key}`);
  await p.check(sel("connection-outlet-tampines"));
  await p.click(sel("owner-picker-toggle"));
  await p.waitForSelector(sel("owner-option"), { timeout: 15000 });
  check("DM-05R.M reduced motion (connections, picker open): the preference is honoured, nothing on the page transitions or animates, and scrolling is not smooth",
    ok(await motion(p, "Connections: Register an account, picker open")), results.dm05r.motion.at(-1), "NEW");
  await p.locator(sel("connection-form")).getByRole("button", { name: "Cancel" }).click();
  // Permission lost between lookup and save: an owner is chosen, an administrator removes the IT role, the save is refused and nothing changes.
  await wizard(p, "connections");
  await p.click(inCard("connection-edit"));
  await p.waitForSelector(form);
  await p.click(inCard("owner-picker-toggle"));
  await p.waitForSelector(inCard("owner-option"), { timeout: 15000 });
  await p.locator(`${card} label.dm-owner-option`, { hasText: NAMES.steward }).locator("input").check();
  await p.click(inCard("owner-done"));
  await p.click(inCard("connection-submit"));
  await p.waitForSelector(sel("confirm-change"));
  const itGrants = (await api(ADM.page, "GET", `setup/people/${IDS["it-admin"]}/access`)).body?.grants ?? [];
  const removed = await api(ADM.page, "POST", `setup/people/${IDS["it-admin"]}/access`, { action: "revoke", grant_ids: itGrants.filter((g) => g.live).map((g) => g.grant_id), reason: "role_change" });
  const lost = await confirm(p, "correction");
  const refusedCode = await p.$eval('[data-testid="setup-refused"]', (e) => e.getAttribute("data-code")).catch(() => null);
  const restored = await api(ADM.page, "POST", `setup/people/${IDS["it-admin"]}/access`, { action: "assign", role: "it_administrator", scope_kind: "company", scope_key: COMPANY.key, grant_ids: [], reason: "setup" });
  const kept = ((await api(p, "GET", "setup/connections")).body?.connections ?? []).find((c) => c.provider === "facebook_page");
  check("DM-05R.P permission lost between lookup and save: the IT administrator chose an owner, an administrator removed the IT role before the confirmation, the save is refused (403 not_permitted) and the owner stays as it was",
    ok(removed.status === 200 && lost === 403 && refusedCode === "not_permitted" && restored.status === 200 && kept?.owner?.display_name === NAMES.finance),
    { role_removed: removed.status, save: lost, shown: refusedCode, role_restored: restored.status, owner_kept: kept?.owner?.display_name === NAMES.finance }, "NEW");
  results.dm05r.network.it_administrator_after_transfer = [...new Set(net)].sort();
  check("DM-05R.P the IT administrator's second session also never asked for the people directory", ok(!net.some((x) => /setup\/people/.test(x)) && net.includes("POST setup/owner-candidates")), { requests: results.dm05r.network.it_administrator_after_transfer }, "NEW");
  await I.ctx.close();
}

// ---------- DM-05R-F: owner states, purpose-specific lookups and personas ----------
const bodyShape = (r) => ({ top: Object.keys(r.body ?? {}).sort(), fields: [...new Set((r.body?.candidates ?? []).flatMap((c) => Object.keys(c)))].sort() });
const shapeOk = (shape, top) => JSON.stringify(shape.top) === JSON.stringify([...top].sort()) && shape.fields.every((f) => ["display_name", "label", "selection_id"].includes(f));
const codeOf = (x) => (x ? `${x.status} ${x.body?.code ?? ""}`.trim() : null);

async function ownerStates() {
  const I = await person("dm-it-admin");
  const p = I.page;
  const out = results.dm05r_f.owner_states;
  const list = async () => (await api(p, "GET", "setup/connections")).body?.connections ?? [];
  const upd = (c, extra) => api(p, "POST", `setup/connections/${c.connection_id}`, {
    expected_revision: c.revision, display_name: c.display_name, parent_kind: c.parent_kind, parent_key: c.parent_key, owner_action: "keep", owner_selection: null,
    allowed_operations: c.operations.filter((o) => o.allowed).map((o) => o.key), routing: c.routing, outlets: c.outlets.map((o) => ({ outlet_key: o.outlet_key, route_key: o.route_key ?? null })), reason: "correction", ...extra,
  });
  const cardUi = (card) => p.$eval(card, (el) => {
    const verify = el.querySelector('[data-testid="connection-verify"]');
    const enable = el.querySelector('[data-testid="connection-enable"]');
    const notice = el.querySelector('[data-owner-state]');
    const reason = (b) => (b ? (document.getElementById(b.getAttribute("aria-describedby") ?? "")?.textContent ?? "").trim().length > 0 : null);
    return { state: el.querySelector('[data-testid="connection-state"]')?.textContent ?? "", notice: notice?.textContent ?? "", notice_role: notice?.getAttribute("role") ?? null,
      notice_owner_state: notice?.getAttribute("data-owner-state") ?? null, missing_badge: Boolean(el.querySelector('[data-testid="owner-missing"]')), fix: Boolean(el.querySelector('[data-testid="owner-fix"]')),
      verify_disabled: verify ? verify.disabled : null, verify_reason: reason(verify), enable_disabled: enable ? enable.disabled : null, enable_reason: reason(enable) };
  });
  // a. A new unassigned draft: the long-name Outlook account was registered with no owner.
  await wizard(p, "connections");
  const card = sel("connection-outlook-long-name-account");
  await p.waitForSelector(card, { timeout: 30000 });
  const draft = (await list()).find((c) => c.provider_account_id === "long-name-account");
  const ui = await cardUi(card);
  const verifyDraft = draft ? await api(p, "POST", `setup/connections/${draft.connection_id}/verify`, {}) : null;
  await p.locator(card).scrollIntoViewIfNeeded();
  await shots(p, "f-02-owner-missing", STATE_WIDTHS, { viewport: true, at: `${card} ${sel("owner-missing-notice")}` });
  await reflow320(p, "connections-it");
  await p.click(`${card} ${sel("owner-fix")}`);
  await p.waitForSelector(`${card} [data-testid="connection-form"]`, { timeout: 15000 });
  const fixOpens = await p.isVisible(`${card} [data-testid="owner-picker-toggle"]`);
  await scanForm(p, "connections-owner-missing", [`${card} [data-owner-state]`, `${card} [data-testid="connection-form"]`, `${card} [data-testid="owner-picker-toggle"]`], "Connections: an account with no owner: 'Choose an eligible owner' with its edit form opened from the fix");
  await p.locator(`${card} [data-testid="connection-form"]`).getByRole("button", { name: "Cancel" }).click();
  out.new_draft = { state: draft?.state, owner_state: draft?.owner_state, readiness_owner: draft?.readiness?.owner, verify: codeOf(verifyDraft), ui, fix_opens_form: fixOpens };
  check("DM-05R-F a new draft with no owner: the card says 'Choose an eligible owner' (a note with the reason and a button that opens the fix), the local check is disabled with that reason, the API refuses the check (409 owner_required) and readiness reports the owner missing",
    ok(draft?.state === "draft" && draft?.owner_state === "missing" && draft?.readiness?.owner === "missing" && /Choose an eligible owner/.test(ui.notice) && ui.notice_role === "note"
      && ui.missing_badge && ui.fix && ui.verify_disabled === true && ui.verify_reason && verifyDraft?.status === 409 && verifyDraft.body?.code === "owner_required" && fixOpens), out.new_draft, "NEW");
  // b. Removal from a ready record: the Gmail mailbox, ready with the data steward as owner.
  const gm0 = (await list()).find((c) => c.provider === "gmail" && c.provider_account_id === "buying@example.test");
  const cleared = gm0 ? await upd(gm0, { owner_action: "clear" }) : null;
  const gm1 = (await list()).find((c) => c.connection_id === gm0?.connection_id);
  const verifyCleared = gm1 ? await api(p, "POST", `setup/connections/${gm1.connection_id}/verify`, {}) : null;
  const disable = gm1 ? await api(p, "POST", `setup/connections/${gm1.connection_id}/state`, { expected_revision: gm1.revision, state: "disabled", reason: "correction" }) : null;
  const gm2 = (await list()).find((c) => c.connection_id === gm0?.connection_id);
  const enable = gm2 ? await api(p, "POST", `setup/connections/${gm2.connection_id}/state`, { expected_revision: gm2.revision, state: "enabled", reason: "correction" }) : null;
  await wizard(p, "connections");
  const gCard = sel("connection-gmail-buying@example.test");
  await p.waitForSelector(gCard, { timeout: 30000 });
  const gUi = await cardUi(gCard);
  await p.locator(gCard).scrollIntoViewIfNeeded();
  await shots(p, "f-03-owner-removed-disabled", STATE_WIDTHS, { viewport: true, at: `${gCard} ${sel("owner-missing-notice")}` });
  out.removed = { before: gm0 ? [gm0.state, gm0.owner_state] : null, clear: cleared?.status, after: gm1 ? [gm1.state, gm1.owner_state, gm1.readiness.owner] : null, verify: codeOf(verifyCleared), disable: disable?.status, enable: codeOf(enable), ui: gUi };
  check("DM-05R-F removing the owner of a ready account withdraws readiness at once (draft, owner missing) and a check is refused (409 owner_required); disabled, it cannot be enabled again without an owner (409 owner_required; Enable disabled with the reason on the card)",
    ok(gm0?.state === "ready_local" && cleared?.status === 200 && gm1?.state === "draft" && gm1?.owner_state === "missing" && verifyCleared?.status === 409 && verifyCleared.body?.code === "owner_required"
      && disable?.status === 200 && enable?.status === 409 && enable.body?.code === "owner_required" && gUi.enable_disabled === true && gUi.enable_reason && /Choose an eligible owner/.test(gUi.notice)), out.removed, "NEW");
  // c. A valid reassignment and a fresh verification: the steward again, enabled, checked.
  const stewardSel = (await api(p, "POST", "setup/owner-candidates", LOOKUP(["tampines", "jurong-east"], { provider: "gmail", connection_id: gm2?.connection_id ?? null, query: "data steward" }))).body?.candidates?.find((c) => c.display_name === NAMES.steward)?.selection_id ?? null;
  mark(stewardSel);
  const gm3 = (await list()).find((c) => c.connection_id === gm0?.connection_id);
  const reassigned = gm3 ? await upd(gm3, { owner_action: "set", owner_selection: stewardSel }) : null;
  const gm4 = (await list()).find((c) => c.connection_id === gm0?.connection_id);
  const enabled = gm4 ? await api(p, "POST", `setup/connections/${gm4.connection_id}/state`, { expected_revision: gm4.revision, state: "enabled", reason: "correction" }) : null;
  const gm5 = (await list()).find((c) => c.connection_id === gm0?.connection_id);
  const fresh = gm5 ? await api(p, "POST", `setup/connections/${gm5.connection_id}/verify`, {}) : null;
  const gm6 = (await list()).find((c) => c.connection_id === gm0?.connection_id);
  out.reassigned = { set: reassigned?.status, after_set: gm4 ? [gm4.state, gm4.owner_state] : null, enable: enabled?.status, after_enable: gm5 ? [gm5.state, gm5.owner_state] : null, verify: fresh?.body?.outcome ?? codeOf(fresh), after_verify: gm6 ? [gm6.state, gm6.owner_state] : null };
  check("DM-05R-F a valid reassignment needs a fresh verification: with an eligible owner chosen again the account stays out of readiness until it is enabled and checked; then it is ready_local",
    ok(reassigned?.status === 200 && gm4?.state === "disabled" && gm4?.owner_state === "eligible" && enabled?.status === 200 && gm5?.state === "draft" && fresh?.status === 200 && fresh.body?.outcome === "ok" && gm6?.state === "ready_local"), out.reassigned, "NEW");
  // d. The DB tests own the rest of the matrix (invalid owner then clear, grant expiry, transfer, delayed success, revoked stays revoked, the use gate).
  await I.ctx.close();
}

async function personas(ADM) {
  const rows = results.dm05r_f.matrix;
  const EXPECT = {
    "people administrator (first administrator)": { directory: 200, assignees: 200, other_by_id: 200, outlet_owner_tampines: 200, outlet_owner_woodlands: 200, unknown_record: 403, connection_owner: 403 },
    "delegated grant manager (Manager B, Brand Alpha)": { directory: 403, assignees: 200, other_by_id: 403, outlet_owner_tampines: 200, outlet_owner_woodlands: 403, unknown_record: 403, connection_owner: 403 },
    "organisation-only manager (Manager B, Brand Alpha)": { directory: 403, assignees: 403, other_by_id: 403, outlet_owner_tampines: 200, outlet_owner_woodlands: 403, unknown_record: 403, connection_owner: 403 },
    "connection-only IT administrator": { directory: 403, assignees: 403, other_by_id: 403, outlet_owner_tampines: 403, outlet_owner_woodlands: 403, unknown_record: 403, connection_owner: 200 },
    "ordinary employee (Manager A)": { directory: 403, assignees: 403, other_by_id: 403, outlet_owner_tampines: 403, outlet_owner_woodlands: 403, unknown_record: 403, connection_owner: 403 },
  };
  const OUTSIDE_B = [NAMES.finance, NAMES.steward, NAMES["it-admin"], "Synthetic First Admin"];
  const probe = async (who, page) => {
    const r = {
      directory: await api(page, "GET", "setup/people"),
      assignees: await api(page, "POST", "setup/people/assignees", { query: "", limit: 25 }),
      other_by_id: await api(page, "GET", `setup/people/${IDS.finance}/access`),
      outlet_owner_tampines: await api(page, "POST", "setup/organisation/nodes/outlet/tampines/owner-candidates", { query: "", limit: 25 }),
      outlet_owner_woodlands: await api(page, "POST", "setup/organisation/nodes/outlet/woodlands/owner-candidates", { query: "", limit: 25 }),
      // Another company's record cannot exist here (one company per installation): an unknown
      // record must be refused exactly like an out-of-scope one, saying nothing about existence.
      unknown_record: await api(page, "POST", "setup/organisation/nodes/outlet/another-company-outlet/owner-candidates", { query: "", limit: 25 }),
      connection_owner: await api(page, "POST", "setup/owner-candidates", LOOKUP(["tampines"], { limit: 25 })),
    };
    const out = {};
    for (const [k, v] of Object.entries(r)) {
      out[k] = { status: v.status, ...(v.status === 200 && v.body?.candidates ? { names: v.body.candidates.map((c) => c.display_name).sort(), shape: bodyShape(v) } : {}),
        ...(v.status === 200 && v.body?.people ? { people: v.body.people.length } : {}), ...(v.status !== 200 ? { code: v.body?.code ?? null, keys: Object.keys(v.body ?? {}).sort() } : {}) };
      rows.push([who, k, v.status, out[k].names?.length ?? out[k].people ?? null]);
    }
    results.dm05r_f.bodies[who] = out;
    const expected = EXPECT[who];
    const statusesOk = Object.entries(expected).every(([k, st]) => out[k].status === st);
    // A refusal carries the error envelope only: no names, no counts.
    const refusalsBare = Object.values(r).filter((v) => v.status !== 200).every((v) => !JSON.stringify(v.body ?? {}).includes("Synthetic"));
    return { r, out, statusesOk, refusalsBare };
  };
  // 1. The people administrator (company-wide access.employees.manage): the directory stays.
  const adm = await probe("people administrator (first administrator)", ADM.page);
  check("DM-05R-F people administrator: keeps the directory and the lookups (directory 200, assignees 200, someone's access by ID 200, outlet owners 200); an unknown record is refused (403) like an out-of-scope one; no connection right, so no connection-owner lookup (403)",
    ok(adm.statusesOk && adm.refusalsBare && adm.out.assignees.shape && shapeOk(adm.out.assignees.shape, ["candidates", "truncated", "roles"])), results.dm05r_f.bodies["people administrator (first administrator)"], "NEW");
  // 2. The delegated grant manager: delegated administration of Brand Alpha (grants + organisation).
  const B = await person("dm-manager-b");
  const bNet = recordApi(B.page);
  const del = await probe("delegated grant manager (Manager B, Brand Alpha)", B.page);
  const searched = await api(B.page, "POST", "setup/people/assignees", { query: "synthetic", limit: 25 });
  const searchedNames = (searched.body?.candidates ?? []).map((c) => c.display_name);
  await wizard(B.page, "people");
  const lookupShown = Boolean(await B.page.$(sel("assignee-lookup"))) && !(await B.page.$('[data-testid^="open-person-"]'));
  await scanForm(B.page, "people-assignee-lookup", ["assignee-lookup", "assignee-picker-toggle"], "People and access for a delegated administrator: a lookup instead of the directory");
  await B.page.click(sel("assignee-picker-toggle"));
  await B.page.waitForSelector(sel("assignee-option"), { timeout: 15000 });
  await sleep(300);
  const offered = await B.page.$$eval(sel("assignee-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await scanForm(B.page, "people-assignee-picker", ["assignee-picker", "assignee-search", "assignee-option", "assignee-done"], "People and access for a delegated administrator: the lookup open with the people they administer");
  await B.page.locator("label.dm-owner-option", { hasText: NAMES["manager-a"] }).locator("input").check();
  await B.page.click(sel("assignee-done"));
  await B.page.waitForSelector(sel("grant-table"), { timeout: 15000 });
  const grantsShown = await B.page.$eval(sel("grant-table"), (t) => t.innerText);
  await shots(B.page, "f-04-delegated-assignee", STATE_WIDTHS, { viewport: true, at: sel("grant-table") });
  await reflow320(B.page, "people-delegated");
  // Changes through the selection: inside Brand Alpha allowed, outside refused; nothing by ID; no self-change.
  const ga = (await api(B.page, "POST", "setup/people/assignees", { query: "manager a", limit: 5 })).body?.candidates?.[0]?.selection_id ?? null;
  mark(ga);
  const inside = ga ? await api(B.page, "POST", `setup/people/${ga}/access`, { action: "assign", role: "area_manager", scope_kind: "outlet", scope_key: "jurong-east", grant_ids: [], reason: "setup" }) : null;
  const outside = ga ? await api(B.page, "POST", `setup/people/${ga}/access`, { action: "assign", role: "outlet_manager", scope_kind: "outlet", scope_key: "woodlands", grant_ids: [], reason: "setup" }) : null;
  const byId = await api(B.page, "POST", `setup/people/${IDS["manager-a"]}/access`, { action: "assign", role: "area_manager", scope_kind: "outlet", scope_key: "jurong-east", grant_ids: [], reason: "setup" });
  const selfChange = await api(B.page, "POST", `setup/people/${IDS["manager-b"]}/access`, { action: "assign", role: "area_manager", scope_kind: "brand", scope_key: "b-alpha", grant_ids: [], reason: "setup" });
  const selfView = await api(B.page, "GET", `setup/people/${IDS["manager-b"]}/access`);
  // Selections are bound to their purpose: an assignee selection cannot name an outlet owner.
  const jur = ((await api(B.page, "GET", "setup/organisation")).body?.nodes ?? []).find((n) => n.key === "jurong-east");
  const gaAsOwner = jur && ga ? await api(B.page, "POST", "setup/organisation/nodes/outlet/jurong-east/owner", { expected_revision: jur.revision, owner_selection: ga, reason: "outlet_owner" }) : null;
  const ooSel = del.r.outlet_owner_tampines.body?.candidates?.[0]?.selection_id ?? null;
  mark(ooSel);
  const ooAsPerson = ooSel ? await api(B.page, "GET", `setup/people/${ooSel}/access`) : null;
  const bRequests = maskSelections(bNet);
  results.dm05r_f.network.delegated = bRequests;
  results.dm05r_f.delegated = { offered: offered.length, searched: searchedNames.length, lookup_shown: lookupShown, inside: codeOf(inside), outside: codeOf(outside), by_id: codeOf(byId), self_change: codeOf(selfChange), self_view: selfView.status, ga_as_owner: codeOf(gaAsOwner), oo_as_person: codeOf(ooAsPerson) };
  check("DM-05R-F delegated grant manager: no directory (403) and no one's access by ID (403); the assignee and Tampines owner lookups answer (200) with only selection, name and label (plus role templates), and Woodlands (Brand Beta) is refused (403)",
    ok(del.statusesOk && del.refusalsBare && shapeOk(del.out.assignees.shape ?? { top: [], fields: [] }, ["candidates", "truncated", "roles"]) && shapeOk(del.out.outlet_owner_tampines.shape ?? { top: [], fields: [] }, ["candidates", "truncated"])),
    results.dm05r_f.bodies["delegated grant manager (Manager B, Brand Alpha)"], "NEW");
  check("DM-05R-F delegated grant manager: out-of-scope people of the same company (company-wide finance, data steward, IT, the first administrator) are never listed, even when searched for; Manager A, now at Jurong East in Brand Alpha, is",
    ok(searched.status === 200 && searchedNames.includes(NAMES["manager-a"]) && !OUTSIDE_B.some((n) => searchedNames.includes(n) || (del.out.assignees.names ?? []).includes(n)) && !(del.out.assignees.names ?? []).includes(NAMES["manager-b"])),
    { listed: del.out.assignees.names, searched: searchedNames }, "NEW");
  check("DM-05R-F delegated grant manager in the browser: the People step shows a lookup, never the directory; choosing Manager A opens their access (Jurong East) by an opaque selection; the page asked for setup/people/assignees and setup/people/<selection>/access and never for setup/people",
    ok(lookupShown && offered.some((n) => n.includes(NAMES["manager-a"])) && /Jurong East/.test(grantsShown) && bRequests.includes("POST setup/people/assignees") && bRequests.some((x) => /^GET setup\/people\/ga_<selection>\/access$/.test(x)) && !bRequests.includes("GET setup/people") && !bRequests.some((x) => /setup\/people\/[0-9a-f]{8}-/.test(x))),
    { lookup_shown: lookupShown, offered: offered.length, requests: bRequests }, "NEW");
  check("DM-05R-F delegated grant manager cannot widen anything: a change inside Brand Alpha through the selection is allowed (200); outside it (Woodlands) refused (403); the same change by employee ID refused (403); their own access cannot be changed (403) though they may view it (200); an assignee selection cannot name an outlet owner (422) and an outlet-owner selection cannot open a person (refused)",
    ok(inside?.status === 200 && outside?.status === 403 && byId.status === 403 && selfChange.status === 403 && selfView.status === 200 && gaAsOwner?.status === 422 && ooAsPerson && ooAsPerson.status >= 400 && ooAsPerson.status < 500),
    results.dm05r_f.delegated, "NEW");
  await B.ctx.close();
  // 3. The organisation-only manager: the delegated grant goes; organisation.manage at Brand Alpha stays (fixture).
  const bGrants = (await api(ADM.page, "GET", `setup/people/${IDS["manager-b"]}/access`)).body?.grants ?? [];
  const dropped = await api(ADM.page, "POST", `setup/people/${IDS["manager-b"]}/access`, { action: "revoke", grant_ids: bGrants.filter((g) => g.live).map((g) => g.grant_id), reason: "role_change" });
  const fixture = stack(["fixture-grant", "--person", "manager-b", "--capability", "organisation.manage", "--kind", "brand", "--key", "b-alpha"]);
  const O = await person("dm-manager-b");
  const oNet = recordApi(O.page);
  const org = await probe("organisation-only manager (Manager B, Brand Alpha)", O.page);
  await wizard(O.page, "people");
  const notYours = Boolean(await O.page.$(sel("people-not-yours"))) && !(await O.page.$(sel("assignee-lookup"))) && !(await O.page.$('[data-testid^="open-person-"]'));
  await wizard(O.page, "organisation");
  await O.page.click(sel("owner-outlet-tampines"));
  await O.page.waitForSelector(sel("owner-form"));
  await O.page.click(sel("node-owner-picker-toggle"));
  await O.page.waitForSelector(sel("node-owner-option"), { timeout: 15000 });
  await sleep(300);
  const oOffered = await O.page.$$eval(sel("node-owner-option"), (els) => els.map((e) => e.closest("label")?.innerText ?? ""));
  await shots(O.page, "f-05-organisation-only-owner-picker", STATE_WIDTHS, { viewport: true, at: sel("node-owner-picker") });
  const oRequests = maskSelections(oNet);
  results.dm05r_f.network.organisation_only = oRequests;
  check("DM-05R-F organisation-only manager: organisation.manage opens no people data: directory, assignee lookup and someone's access are refused (403); the Tampines owner lookup answers (200, minimal fields) and Woodlands (Brand Beta) is refused (403)",
    ok(dropped.status === 200 && fixture.exit === 0 && org.statusesOk && org.refusalsBare && shapeOk(org.out.outlet_owner_tampines.shape ?? { top: [], fields: [] }, ["candidates", "truncated"])),
    { revoke_delegated: dropped.status, fixture: fixture.value?.granted ?? fixture.error, ...results.dm05r_f.bodies["organisation-only manager (Manager B, Brand Alpha)"] }, "NEW");
  check("DM-05R-F organisation-only manager in the browser: the People step says it is not theirs (no lookup, no list); the outlet owner picker works from its own route; the page asked for that route and never for anything under setup/people",
    ok(notYours && oOffered.length > 0 && !oOffered.some((n) => n.includes(NAMES["manager-a"])) && oRequests.includes("POST setup/organisation/nodes/outlet/tampines/owner-candidates") && !oRequests.some((x) => /setup\/people/.test(x))),
    { people_not_yours: notYours, offered: oOffered.length, manager_a_offered: oOffered.some((n) => n.includes(NAMES["manager-a"])), requests: oRequests }, "NEW");
  await O.ctx.close();
  // 4. The connection-only IT administrator and 5. an ordinary employee.
  const I = await person("dm-it-admin");
  const it = await probe("connection-only IT administrator", I.page);
  check("DM-05R-F connection-only IT administrator: only the connection-owner lookup answers (200); directory, assignees, someone's access and outlet owners are refused (403)",
    ok(it.statusesOk && it.refusalsBare && shapeOk(it.out.connection_owner.shape ?? { top: [], fields: [] }, ["candidates", "truncated"])), results.dm05r_f.bodies["connection-only IT administrator"], "NEW");
  await I.ctx.close();
  const M = await person("dm-manager-a");
  const emp = await probe("ordinary employee (Manager A)", M.page);
  const me = await pageJson(M.page, "/api/auth/session");
  check("DM-05R-F ordinary employee: every lookup and the directory are refused (403), each refusal bare (no names, no counts); their own profile and access stay readable (their session view, 200)",
    ok(emp.statusesOk && emp.refusalsBare && me.status === 200 && me.body?.session_kind === "company"), { ...results.dm05r_f.bodies["ordinary employee (Manager A)"], me: me.status }, "NEW");
  await M.ctx.close();
}

async function orgLayout(ADM) {
  const p = ADM.page;
  const longBrand = "Synthetic brand with an unusually long name to show how Setup wraps long organisation names on small phone screens";
  const made = await nodeApi(p, { kind: "brand", key: "b-long", name: longBrand, parents: [`company:${COMPANY.key}`] });
  await wizard(p, "organisation");
  const sideways = {};
  const original = p.viewportSize();
  for (const w of [360, 390, 768, 1024, 1440]) {
    for (const theme of ["light", "dark"]) {
      await p.setViewportSize(VIEW[w]);
      await p.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await sleep(200);
      sideways[`${w}/${theme}`] = await p.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
    }
  }
  await p.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await p.setViewportSize(original);
  await shots(p, "r5-08-organisation-long-names", [390, 360]);
  check("DM-05R.M long names (organisation): a long brand name wraps; nothing scrolls sideways at 360 to 1440 px in either theme",
    ok(made.status === 200 && Object.values(sideways).every((v) => v <= 1)), { saved: made.status, sideways_px: sideways }, "NEW");
  await p.click(sel("org-add"));
  await p.selectOption(sel("org-kind"), "outlet");
  const failed = await layoutAll(p, "Organisation: Add a record", "org-submit");
  check("DM-05R.M organisation at 360, 390, 768, 1024 and 1440 px in both themes and at 200% zoom: after a failed submit the errors, the focused field and the last row are never under the sticky bars, and nothing scrolls sideways",
    ok(failed.length === 0), { failed, passes: LAYOUT_SIZES.length * 2 }, "NEW");
  check("DM-05R.M reduced motion (organisation, form open with errors)", ok(await motion(p, "Organisation: Add a record")), results.dm05r.motion.at(-1), "NEW");
  await p.locator(sel("org-form")).getByRole("button", { name: "Cancel" }).click();
  await sleep(400);
  const back = await focusedId(p);
  check("DM-05R.K focus return on cancel: closing 'Add a record' returns focus to the button that opened it", ok(back === "org-add"), { focus: back }, "NEW");
  // On a phone: the current step is in view in the step chips and the foot names the next step.
  await p.setViewportSize(VIEW[390]);
  const phone = {};
  for (const step of ["organisation", "review"]) {
    await wizard(p, step);
    phone[step] = await p.evaluate(() => {
      const bar = document.querySelector(".dm-stepper")?.getBoundingClientRect();
      const chip = document.querySelector('.dm-stepper-item[aria-current="step"]')?.getBoundingClientRect();
      return { chip_in_view: Boolean(bar && chip && chip.left >= bar.left - 1 && chip.right <= bar.right + 1), foot: (document.querySelector(".dm-setup-foot")?.textContent ?? "").replace(/\s+/g, " ").trim() };
    });
  }
  await p.setViewportSize(original);
  check("DM-05R.M phones: the current step's chip is scrolled into view (first and last steps) and the foot names the next step",
    ok(phone.organisation?.chip_in_view && phone.review?.chip_in_view && /Next: \S/.test(phone.organisation?.foot ?? "")), phone, "NEW");
}

/** Resolved text contrast for the first visible element of each selector (WCAG 2.x ratio). */
const contrastProbe = (page, selectors) => page.evaluate((list) => {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = "1"] = m[1].split(/[ ,/]+/).filter(Boolean); return [Number(r), Number(g), Number(b), Number(a)]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const background = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return null; // not measurable: an image or gradient
      const c = parse(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let bg = [255, 255, 255, 1];
    for (const l of layers.reverse()) bg = over(l, bg);
    return bg;
  };
  const out = {};
  for (const s of list) {
    const el = [...document.querySelectorAll(s)].find((e) => e.getClientRects().length && (e.textContent ?? "").trim());
    if (!el) { out[s] = { measured: false, reason: "not on screen" }; continue; }
    const cs = getComputedStyle(el);
    const bg = background(el);
    const fg0 = parse(cs.color);
    if (!bg || !fg0) { out[s] = { measured: false, reason: "background image or unparsed colour" }; continue; }
    const fg = over(fg0, bg);
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    const size = parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    const ratio = Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
    out[s] = { measured: true, ratio, needed: large ? 3 : 4.5, ok: ratio >= (large ? 3 : 4.5) };
  }
  return out;
}, selectors);

/** 320 CSS px wide, short and tall: how far the page scrolls sideways (WCAG 1.4.10 wants none). */
async function reflow320(p, name) {
  const out = (results.dm05r_f.reflow_320 ??= {});
  const original = p.viewportSize();
  for (const height of [256, 800]) {
    await p.setViewportSize({ width: 320, height });
    await sleep(250);
    out[`${name}/320x${height}`] = await p.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
  }
  await p.setViewportSize(original);
}

async function zoomModalContrast(ADM) {
  const p = ADM.page;
  const original = p.viewportSize();
  const out = (results.dm05r_f.short_viewports = {});
  await wizard(p, "organisation");
  await p.click(sel("org-add"));
  await p.selectOption(sel("org-kind"), "outlet");
  await p.click(sel("org-submit"));
  await sleep(300);
  // Short viewports. 320 px is a simulation of reflow (a 320x256 viewport, what 400% zoom of
  // 1280x1024 leaves); real 400% browser zoom stays an open human test.
  const SHORT = [["320x256", { width: 320, height: 256 }], ["640x360", { width: 640, height: 360 }], ["844x390", { width: 844, height: 390 }]];
  for (const [name, size] of SHORT) {
    for (const theme of ["light", "dark"]) {
      await p.setViewportSize(size);
      await p.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await sleep(250);
      await p.evaluate(() => window.scrollTo({ top: 400, behavior: "instant" }));
      await sleep(150);
      out[`${name}/${theme}`] = await p.evaluate(() => {
        const vh = window.innerHeight; const vw = window.innerWidth;
        let stuck = 0;
        for (const el of document.querySelectorAll("body *")) {
          const cs = getComputedStyle(el);
          if (cs.position !== "sticky" && cs.position !== "fixed") continue;
          const r = el.getBoundingClientRect();
          if (!r.height || r.width < vw * 0.5 || r.bottom <= 0 || r.top >= vh || r.height >= vh * 0.95) continue;
          stuck += Math.min(r.bottom, vh) - Math.max(r.top, 0);
        }
        return { sticky_px: Math.round(stuck), usable_ratio: Math.round(((vh - stuck) / vh) * 100) / 100, sideways_px: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth) };
      });
      const file = `f-06-short-${name}-${theme}.png`;
      await p.screenshot({ path: join(OUT, file) });
      results.screenshots.push(file);
    }
  }
  await p.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  check("DM-05R-F short viewports (320x256 reflow simulation, 640x360 = 200% of 1280x720, 844x390 sideways phone; both themes): no bar sticks, so the form keeps the whole height, and nothing scrolls sideways (real 400% browser zoom is a separate, open human test)",
    ok(Object.values(out).every((v) => v.sticky_px === 0 && v.sideways_px <= 1)), out, "NEW");
  // The confirmation dialog: focus stays inside while open; Escape closes it and focus returns.
  const modal = (results.dm05r_f.modal = {});
  for (const [name, size] of [["1440x900", VIEW[1440]], ["320x256", { width: 320, height: 256 }]]) {
    await p.setViewportSize(size);
    await p.selectOption(sel("org-kind"), "market");
    await p.fill(sel("org-name"), "Zoom check");
    await p.fill(sel("org-key"), "zoom-check");
    await p.focus(sel("org-submit"));
    await p.keyboard.press("Enter");
    await p.waitForSelector(sel("confirm-change"), { timeout: 15000 });
    await sleep(300);
    const inside = [];
    for (let i = 0; i < 14; i++) { await p.keyboard.press("Tab"); inside.push(await p.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))); }
    for (let i = 0; i < 6; i++) { await p.keyboard.press("Shift+Tab"); inside.push(await p.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))); }
    await p.focus(sel("confirm-submit"));
    const reach = await p.evaluate(() => { const b = document.querySelector('[data-testid="confirm-submit"]'); b?.scrollIntoView({ block: "nearest" }); const r = b?.getBoundingClientRect(); const d = document.querySelector('[data-testid="confirm-change"]')?.getBoundingClientRect();
      return { submit_in_view: Boolean(r && r.top >= 0 && r.bottom <= window.innerHeight), dialog_fits_width: Boolean(d && d.left >= 0 && d.right <= window.innerWidth + 1) }; });
    if (name === "320x256") { const file = "f-07-confirm-320x256.png"; await p.screenshot({ path: join(OUT, file) }); results.screenshots.push(file); }
    await p.keyboard.press("Escape");
    await p.waitForSelector(sel("confirm-change"), { state: "detached", timeout: 5000 }).catch(() => {});
    await sleep(300);
    modal[name] = { tab_stops: inside.length, all_inside: inside.every(Boolean), ...reach, closed: !(await p.$(sel("confirm-change"))), focus_after_escape: await focusedId(p) };
  }
  await p.setViewportSize(original);
  check("DM-05R-F the confirmation dialog contains focus (14 Tabs and 6 Shift+Tabs never leave it) at 1440x900 and at 320x256, its send button can be brought into view at 320x256, and Escape closes it with focus back on the button that opened it",
    ok(Object.values(modal).every((m) => m.all_inside && m.closed && m.focus_after_escape === "org-submit" && m.submit_in_view && m.dialog_fits_width)), modal, "NEW");
  // Resolved contrast, where it can be measured, in both themes (axe's colour-contrast rule also runs in every scan).
  const SELECTORS = [".dm-field-error", ".dm-error-summary a", ".dm-error-summary-title", ".dm-field-hint", ".dm-form-title", "label", ".dm-btn", ".dm-muted"];
  await p.selectOption(sel("org-kind"), "outlet");
  await p.fill(sel("org-name"), "");
  await p.click(sel("org-submit"));
  await sleep(300);
  const contrast = (results.dm05r_f.contrast = {});
  for (const theme of ["light", "dark"]) {
    await p.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await sleep(250);
    contrast[theme] = await contrastProbe(p, SELECTORS);
  }
  await p.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  const measured = Object.values(contrast).flatMap((t) => Object.values(t)).filter((m) => m.measured);
  check("DM-05R-F resolved text contrast on the open form with errors, both themes: every measured element meets WCAG AA (4.5:1, or 3:1 for large text); anything not measurable is listed, not passed",
    ok(measured.length >= 10 && measured.every((m) => m.ok)), contrast, "NEW");
  await p.locator(sel("org-form")).getByRole("button", { name: "Cancel" }).click();
  // Every step at 320 CSS px (the IT administrator's Connections, with a long account name, was measured on their page).
  for (const step of ["organisation", "people", "mappings", "connections", "review"]) { await wizard(p, step); await reflow320(p, step); }
  const reflow = results.dm05r_f.reflow_320;
  check("DM-05R-F reflow at 320 CSS px (320x256 and 320x800; a simulation of 400% zoom): no Setup step scrolls sideways, including the IT administrator's Connections with a long account name and the delegated People step",
    ok(Object.keys(reflow).length === 14 && Object.values(reflow).every((v) => v <= 1)), reflow, "NEW");
  // Viewport screenshots (not full page) at 390 and 1440 px in both themes.
  await wizard(p, "connections");
  await shots(p, "f-08-connections-viewport", STATE_WIDTHS, { viewport: true });
  await wizard(p, "people");
  await shots(p, "f-09-people-viewport", STATE_WIDTHS, { viewport: true });
}

async function measure(ADM) {
  const p = ADM.page;
  const t = Date.now();
  await p.goto(`${WEB}/setup?step=organisation`, { waitUntil: "load" });
  await p.waitForSelector("#setup-step-heading", { timeout: 30000 });
  await p.waitForFunction(() => !document.querySelector('[data-testid="setup-loading"]'), null, { timeout: 30000 }).catch(() => {});
  const shown = Date.now() - t;
  const nav = await p.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0];
    const status = performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/backend/setup/")).map((r) => Math.round(r.duration));
    return { dom_content_loaded_ms: Math.round(n.domContentLoadedEventEnd), load_ms: Math.round(n.loadEventEnd), setup_api_ms: status };
  });
  results.timings.setup_first_view = { ...nav, step_ready_ms: shown };
  check("05-E timings: Setup's first view is ready in under 5 s on the production build", ok(shown < 5000), results.timings.setup_first_view);
}

function bundles() {
  const manifest = join(WS, ".next", "app-build-manifest.json");
  if (!existsSync(manifest)) { check("05-E bundle sizes recorded", "NOT RUN", { reason: "no app-build-manifest.json" }, "N/A"); return; }
  const pages = JSON.parse(readFileSync(manifest, "utf8")).pages ?? {};
  const size = (route) => {
    const files = (pages[route] ?? []).filter((f) => f.endsWith(".js"));
    let raw = 0; let gz = 0;
    for (const f of files) { const path = join(WS, ".next", f); if (!existsSync(path)) continue; raw += statSync(path).size; gz += gzipSync(readFileSync(path)).length; }
    return { files: files.length, kb: Math.round(raw / 1024), gzip_kb: Math.round(gz / 1024) };
  };
  results.bundles = { setup: size("/(app)/setup/page"), today: size("/(app)/today/page"), login: size("/(auth)/login/page") };
  check("05-E bundle sizes recorded (Setup, Today, sign-in; first-load JavaScript, gzip)", ok(results.bundles.setup.files > 0), results.bundles);
}

async function contactSheets() {
  const files = results.screenshots.filter((f) => existsSync(join(OUT, f)));
  for (const [sheet, test, w] of [["contact-sheet-desktop.png", (f) => /-(1440|1024|768)-/.test(f), 300], ["contact-sheet-mobile.png", (f) => /-(390|360)-/.test(f), 130]]) {
    const list = files.filter(test);
    const card = (f) => `<figure style="margin:0;background:#fff;border:1px solid #ddd;border-radius:6px;padding:6px;width:${w}px">
<img src="data:image/png;base64,${readFileSync(join(OUT, f)).toString("base64")}" style="width:100%;display:block;border:1px solid #eee">
<figcaption style="margin-top:4px;font-size:10px">${f.replace(".png", "")}</figcaption></figure>`;
    const html = `<body style="margin:0;background:#f4f4f6;font:12px system-ui;color:#1a1a1a"><div id="s" style="padding:16px;width:1880px">
<h1 style="font-size:16px;margin:0 0 4px">Datamatic DM-05 onboarding journey (${sheet.includes("mobile") ? "360 and 390 px" : "768, 1024 and 1440 px"}, light and dark). Synthetic company, people and records only.</h1>
<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start">${list.map(card).join("")}</div></div></body>`;
    const page = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
    await page.route("**/*", (r) => r.abort());
    await page.setContent(html);
    await page.locator("#s").screenshot({ path: join(OUT, sheet) });
    await page.close();
  }
  results.contact_sheets = ["contact-sheet-desktop.png", "contact-sheet-mobile.png"];
}

function readAttempts(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const [what, path] of [["backend launcher", join(BE, "scripts", "datamatic.py")], ["backend workspace Python", PY], ["production build", join(WS, ".next", "BUILD_ID")]]) {
    if (!existsSync(path)) { console.error(`missing ${what}`); return 2; }
  }
  results.roots = { frontend: sanitise(FE), workspace: sanitise(WS), backend: sanitise(BE), backend_workspace: sanitise(BWS), out: sanitise(OUT) };
  const expected = expectedBrowser(WS);
  const expectedExe = shellExecutable(BROWSERS, expected.revision);
  results.browser = { ...expected, browsers_dir: sanitise(BROWSERS), installed_revisions: installedRevisions(BROWSERS), profile: "fresh temporary (Playwright), never a personal profile" };
  if (!existsSync(expectedExe)) {
    check("browser: the locked revision in the project-local cache", "BLOCKED", { setup: "node scripts/datamatic.mjs browser" });
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    return 3;
  }
  const pre = stack(["preflight"]);
  if (pre.exit !== 0 || (pre.value?.images_missing ?? []).length) {
    check("Docker: verified local engine, pinned images present (the issuer included)", "BLOCKED", pre.value ?? pre.error);
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    return 3;
  }
  try {
    const taken = new Set();
    ports.web = await freePort(taken); taken.add(ports.web);
    ports.next = await freePort(taken); taken.add(ports.next);
    WEB = `https://localhost:${ports.web}`;
    const up = stack(["up", "--identity", "--onboarding", "--web-origin", WEB]);
    if (up.exit !== 0 || !up.value?.run) {
      check("stack up --identity --onboarding: run-owned PostgreSQL, API and local issuer", "BLOCKED", { error: up.error });
      throw new Error("stack up failed");
    }
    RUN = up.value.run;
    ports.api = up.value.ports.api;
    ports.idp = up.value.ports.idp;
    IDP = `https://localhost:${ports.idp}`;
    results.run = { id: RUN, images: up.value.images, seconds: Math.round(up.ms / 1000) };
    check("05-F start empty: fresh run, migrations to the latest revision, local issuer ready, people seeded without any grant, no company, no administrator",
      ok(Boolean(ports.idp)), { run: RUN, seconds: Math.round(up.ms / 1000) });
    const secrets = join(dirname(BWS), "dm02-runs", RUN, "secrets");
    USERS = Object.fromEntries(JSON.parse(readFileSync(join(secrets, "idp_users.json"), "utf8")).map((u) => [u.username, u]));
    for (const u of Object.values(USERS)) mark(u.password, u.totp_seed);
    mark(readFileSync(join(secrets, "oidc_client_secret"), "utf8").trim(), readFileSync(join(secrets, "identity_key"), "utf8").trim());
    const cert = readFileSync(join(secrets, "idp_tls_cert"));
    const key = readFileSync(join(secrets, "idp_tls_key"));
    const leaf = new X509Certificate(cert);
    const spki = createHash("sha256").update(leaf.publicKey.export({ type: "spki", format: "der" })).digest("base64");
    const w = await startWeb(ports.api);
    results.timings.web_start_ms = w.ms;
    front = await startFront(cert, key);
    const pw = resolvePlaywright(WS).load();
    browser = await pw.chromium.launch({
      executablePath: expectedExe,
      args: ["--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps",
        `--ignore-certificate-errors-spki-list=${spki}`, "--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    results.browser.actual_version = browser.version();
    check("browser: the locked headless shell, fresh profile, trusting only the run's leaf certificate", ok(browser.version() === expected.browserVersion), { version: browser.version() });

    await section("05-B empty start", emptyStart);
    const ADM = await section("05-B claim", claimRace);
    if (!ADM) throw new Error("the claim did not complete; the journey cannot go on");
    await section("05-C organisation", () => organisation(ADM));
    await section("DM-05A first role", () => firstRole(ADM));
    await section("05-B people", () => peopleAndAccess(ADM));
    await section("05-F resume", () => resume(ADM));
    const M = await section("05-C mappings", () => mappings());
    await section("05-D connections", () => connections());
    if (M) await section("05-E limits and transfer", () => managerLimits(M, ADM));
    await section("DM-05R owner review", () => ownerReview(ADM));
    await section("DM-05A outlet owner review", () => outletOwnerReview(ADM));
    await section("DM-05R-F owner states", () => ownerStates());
    await section("DM-05R-F personas", () => personas(ADM));
    await section("DM-05R organisation layout", () => orgLayout(ADM));
    await section("DM-05R-F short viewports, dialog focus and contrast", () => zoomModalContrast(ADM));
    await section("05-E timings", () => measure(ADM));
    bundles();
    collectAudit();
    const actions = AUDIT.actions;
    check("05-E every mutation committed with its audit record (claim, organisation, owner, access, mapping, connection); no contacts or credentials in the record",
      ok(["setup.claim", "organisation.node.create", "organisation.node.update", "organisation.owner.assign", "access.grant.add", "access.grant.expire", "access.grant.revoke", "mapping.confirm", "mapping.decide", "connection.register", "connection.reauthorise", "connection.state", "connection.check.finish"].every((a) => actions.has(a))
        && !AUDIT.leaked), { actions: [...actions].sort() });
    check("DM-05R audit: owner lookups and owner changes are recorded (connection.owner.lookup, connection.update) and no selection ID appears in the record",
      ok(actions.has("connection.owner.lookup") && actions.has("connection.update") && !/\b(os|oo|ga)_[0-9a-f]{40}/.test(JSON.stringify(results.audit ?? []))), { lookup: actions.has("connection.owner.lookup"), update: actions.has("connection.update") }, "NEW");
    results.dm05r.axe_version = AXE?.version ?? null;
    await contactSheets();
    check("browser: pages requested nothing beyond the web origin and the local issuer", ok(traffic.blocked.length === 0), { destinations: traffic.destinations, blocked: traffic.blocked });
  } catch (error) {
    check("runner completed", "FAIL", { error: sanitise(error?.message ?? String(error)).slice(0, 2000) });
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (front) { front.closeAllConnections?.(); await new Promise((r) => front.close(() => r())); front = null; }
    for (const pid of owned) if (pid > 0) killTree(pid);
    owned.clear();
    if (RUN) {
      const down = stack(["down"]);
      const left = down.value?.left ?? {};
      results.teardown = { left, credentials: down.value?.credentials ? "removed" : down.value?.credentials };
      check("cleanup: this run's containers, networks, volumes and generated credentials removed", ok(down.exit === 0 && left.container === 0 && left.network === 0 && left.volume === 0), { left });
    }
    await sleep(1000);
    const released = await Promise.all(Object.values(ports).map((p) => portIsFree(p)));
    check("cleanup: the web server and HTTPS front stopped; every test-owned port released", ok(released.every(Boolean)), ports);
    const attempts = readAttempts(join(OUT, "web-attempts.jsonl"));
    const kinds = {};
    for (const e of attempts) if (e.kind !== "loaded") kinds[`${e.kind}:${e.target}:${e.port === ports.api ? "api-port" : e.port}:${e.verdict}`] = (kinds[`${e.kind}:${e.target}:${e.port === ports.api ? "api-port" : e.port}:${e.verdict}`] || 0) + 1;
    check("traffic: the web server connected only to the run's API port", ok(attempts.some((e) => e.kind === "loaded") && Object.keys(kinds).every((k) => k === "connect:loopback:api-port:allowed")), kinds);
    check("live provider access", "NOT RUN", { reason: "no provider adapter or real account in DM-05 (DM-05A to DM-05C)" }, "N/A");
    results.stack_commands = stackLog;
    results.elapsed_ms = Date.now() - T0;
    for (const f of readdirSync(OUT).filter((n) => /\.(log|jsonl)$/.test(n))) writeFileSync(join(OUT, f), sanitise(readFileSync(join(OUT, f), "utf8")));
    results.finished = new Date().toISOString();
    check("runner: no stray asynchronous error", ok(stray.length === 0), stray.map((m) => sanitise(m)));
    check("browser: no uncaught exception in any web-app page", ok(pageErrors.length === 0), [...new Set(pageErrors)].slice(0, 10));
    const counts = tally(results.checks);
    results.tally = counts;
    results.result = counts.result;
    let text = sanitise(JSON.stringify(results, null, 1));
    for (const m of MARKERS) text = text.split(m).join("<redacted>");
    writeFileSync(join(OUT, "results.json"), text);
    console.log(`\nRESULT ${results.result}  (${summaryLine(counts)})  elapsed ${Math.round(results.elapsed_ms / 1000)} s  evidence: ${sanitise(OUT)}`);
  }
  return results.result === "PASS" ? 0 : results.result === "BLOCKED" ? 3 : 1;
}

process.exitCode = await main();
