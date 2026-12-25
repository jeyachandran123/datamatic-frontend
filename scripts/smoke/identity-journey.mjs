#!/usr/bin/env node
// DM-04 identity journey: real company sign-in against a disposable local OpenID Connect issuer
// (Keycloak, HTTPS, TOTP second factor) and the signed-in Today, end to end. Everything is
// run-owned and on loopback: the backend's `stack up --identity` starts PostgreSQL, the API and
// the issuer; this runner starts the production build and an HTTPS front for it (the run's own
// certificate, which the locked headless shell trusts by SPKI pin, never a personal profile).
//
// Covers DM-04 04-F: MFA success and failure, replayed and invalid callbacks, inactive and
// unprovisioned people, CSRF, rotation, idle expiry, logout and revocation; the Tampines to
// Jurong East transfer with a read paused at the API's release gate; tabs, Back, refresh, old
// URLs, counts, evidence, caches and pooled connections; total removal and disablement; a
// delayed outlet switch; issuer and database outages; redaction of logs and metrics.
//
// Passwords and TOTP seeds of the synthetic users are read from the run's secrets and used only
// to type into the issuer's own pages. No code, seed, password, token or cookie value is printed,
// written to evidence or captured in a screenshot (the issuer's pages are never photographed).
// Exit: 0 PASS, 1 FAIL, 3 BLOCKED, 2 setup error.

import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { dirname, join, resolve } from "node:path";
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
const OUT = resolve(opts.out ?? join(dirname(WS), "evidence", `identity-journey-${new Date().toISOString().replace(/[:.]/g, "-")}`));
const PY = join(BWS, ".venv", isWindows ? "Scripts" : "bin", isWindows ? "python.exe" : "python");

const results = {
  runner: "scripts/smoke/identity-journey.mjs", started: new Date().toISOString(), node: process.version,
  platform: `${process.platform}-${process.arch}`, checks: [], timelines: {}, timings: {}, screenshots: [],
};
const T0 = Date.now();
const check = (id, status, detail, label = "REAL") => {
  results.checks.push({ id, label, status, ...(detail === undefined ? {} : { detail }) });
  console.log(`${status.padEnd(7)} [${label}] ${id}${detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 300)}`);
};
const ok = (cond) => (cond ? "PASS" : "FAIL");

/** Every secret value this run touches. Counted in logs and evidence, never printed. */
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
function stackArgs(args) {
  return [...args.slice(0, 1), ...(RUN && !["up", "preflight"].includes(args[0]) ? ["--run", RUN] : []), ...args.slice(1)];
}
function stack(args, { json = true, timeout = 900000, input } = {}) {
  const t = Date.now();
  const full = stackArgs(args);
  const r = spawnSync(PY, ["-I", join(BE, "scripts", "datamatic.py"), "--workspace", BWS, "stack", ...full], {
    cwd: BE, env: baseEnv(), encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, input,
  });
  const ms = Date.now() - t;
  stackLog.push({ at_ms: t - T0, command: `stack ${full.filter((a) => !a.startsWith("https://")).join(" ")}`, exit: r.status, ms });
  if (!json) return { exit: r.status, text: r.stdout ?? "", ms };
  const out = r.stdout ?? "";
  const start = out.search(/^\{\s*$/m);
  let value = null;
  try { value = start >= 0 ? JSON.parse(out.slice(start)) : null; } catch { value = null; }
  return { exit: r.status, value, ms, error: r.status === 0 ? null : sanitise((r.stderr || out).slice(-800)) };
}

/** Sessions holding or waiting for the release gate (lock and session state only). */
function gateHolders() {
  const r = stack(["gate-holders"], { timeout: 60000 });
  return r.value ?? { error: r.error, exit: r.exit };
}

/**
 * Leftover gate holders: another exclusive holder (a test control that never let go), or any
 * session whose transaction has held or waited for the gate for more than 5 s. An API read's
 * own shared lock lasts milliseconds and is not a leftover. Unknown (no answer) counts as one.
 */
function leftoverHolders(h) {
  if (!Array.isArray(h?.holders)) return [{ unknown: true }];
  return h.holders.filter((x) => x.mode === "ExclusiveLock" || Number(x.xact_age_s ?? 0) > 5 || !x.granted);
}

/**
 * The release gate, held in one PostgreSQL session by `stack hold-gate` until released.
 * DM-05R final corrections: every stage is timed here (request) and by the holder (started,
 * lock requested with the holders then, acquired, release requested, released, cleanup), and
 * a missed acquisition reports the holder's stages, its stderr tail and who holds the gate.
 * The 30 s wait is unchanged and nothing is retried; a holder that stops before it holds the
 * gate ends the wait at once, with its error, instead of leaving it to run out.
 */
function holdGate() {
  const requested = Date.now();
  const child = spawn(PY, ["-I", join(BE, "scripts", "datamatic.py"), "--workspace", BWS, "stack", "hold-gate", "--run", RUN], {
    cwd: BE, env: baseEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  owned.add(child.pid);
  const lines = [];
  const stages = [{ stage: "requested", at_ms: requested - T0 }];
  const waiters = [];
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (d) => { stderr = (stderr + d.toString()).slice(-4000); });
  child.on("exit", (code) => { stages.push({ stage: "process_exit", code, at_ms: Date.now() - T0 }); });
  child.stdout.on("data", (d) => {
    buffer += d.toString();
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line.startsWith("{")) continue;
      const v = JSON.parse(line);
      lines.push(v);
      if (v.stage) stages.push({ ...v, at_ms: Date.now() - T0 });
      if ("waiters" in v) waiters.shift()?.(v.waiters);
    }
  });
  return {
    stages,
    held: async () => {
      try {
        await waitFor(() => lines.some((l) => l.held) || stages.some((s) => s.stage === "process_exit"), 30000, "the release gate");
        if (!lines.some((l) => l.held)) throw new Error("the release gate's holder stopped before it held the gate");
      } catch (e) {
        await sleep(200); // its last output may still be on the way
        const diagnostics = { stages, stderr_tail: sanitise(stderr).slice(-800), holders: gateHolders() };
        results.gate = diagnostics;
        throw new Error(`${e.message}; diagnostics ${JSON.stringify(diagnostics)}`);
      }
    },
    waiters: () => new Promise((r) => { waiters.push(r); child.stdin.write("waiters\n"); }),
    release: () => new Promise((r) => { child.on("exit", () => { owned.delete(child.pid); r(lines); }); child.stdin.write("release\n"); child.stdin.end(); }),
  };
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

/** TLS in front of `next start`, as a deployment's proxy would be. Logs method, path, status only. */
function startFront(cert, key) {
  const log = join(OUT, "front.log");
  writeFileSync(log, "");
  const server = createHttpsServer({ cert, key, minVersion: "TLSv1.2" }, (req, res) => {
    const t0 = Date.now();
    const upstream = httpRequest({
      host: "127.0.0.1", port: ports.next, method: req.method, path: req.url,
      headers: { ...req.headers, "x-forwarded-proto": "https" },
    }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
      up.on("end", () => appendFileSync(log, `${new Date().toISOString()} ${req.method} ${req.url.split("?")[0]} ${up.statusCode} ${Date.now() - t0}ms\n`));
    });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  return new Promise((r) => server.listen({ port: ports.web, host: "127.0.0.1" }, () => r(server)));
}

/** A request straight to the web server (no browser), with explicit cookies and headers. */
function raw(method, path, { cookie, headers = {}, body } = {}) {
  return new Promise((resolveRaw) => {
    const t0 = Date.now();
    const req = httpRequest({ host: "127.0.0.1", port: ports.next, method, path, headers: { ...(cookie ? { cookie } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null; try { json = JSON.parse(text); } catch { json = null; }
        resolveRaw({ status: res.statusCode, headers: res.headers, text, json, ms: Date.now() - t0 });
      });
    });
    req.on("error", (e) => resolveRaw({ status: null, error: e.code ?? "error", ms: Date.now() - t0 }));
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
    if (body) req.write(body);
    req.end();
  });
}
function rawApi(path) {
  return new Promise((r) => {
    const req = httpRequest({ host: "127.0.0.1", port: ports.api, path, method: "GET" }, (res) => { res.resume(); res.on("end", () => r(res.statusCode)); });
    req.on("error", () => r(null));
    req.setTimeout(8000, () => req.destroy());
    req.end();
  });
}
/** One request to the run's issuer from this process, trusting only the run's CA. */
function issuerRequest(url, method, headers, body) {
  return new Promise((resolveReq, reject) => {
    const u = new URL(url);
    const req = httpsRequest({ host: "127.0.0.1", servername: "localhost", port: Number(u.port), ca: CA, method, path: u.pathname + u.search, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolveReq({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
    if (body) req.write(body);
    req.end();
  });
}
function issuerUp(ca) {
  return new Promise((r) => {
    const req = httpsRequest({ host: "127.0.0.1", servername: "localhost", port: ports.idp, ca, path: "/realms/datamatic/.well-known/openid-configuration", headers: { host: `localhost:${ports.idp}` } }, (res) => { res.resume(); r(res.statusCode); });
    req.on("error", () => r(null));
    req.setTimeout(5000, () => req.destroy());
    req.end();
  });
}

// ---------- TOTP (RFC 6238, HMAC-SHA1, 6 digits, 30 s; the key is the seed's UTF-8 bytes) ----------
const lastStep = {};
function totpAt(seed, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", Buffer.from(seed, "utf8")).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}
/** A code this user has not used yet (codes are single-use), with time left in its window. */
async function freshCode(user) {
  for (;;) {
    const now = Date.now() / 1000;
    const step = Math.floor(now / 30);
    const left = (step + 1) * 30 - now;
    if ((lastStep[user.username] ?? -1) < step && left > 4) {
      lastStep[user.username] = step;
      return totpAt(user.totp_seed, step);
    }
    await sleep(Math.ceil(left * 1000) + 250);
  }
}

// ---------- browser ----------
const VIEW = { 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844 } };
const traffic = { destinations: {}, blocked: [] };
let browser = null;
let front = null;
const stray = [];
const pageErrors = [];
process.on("unhandledRejection", (e) => { stray.push(String(e?.message ?? e).split("\n")[0].slice(0, 300)); });
async function newContext(width = 1440, theme = "light") {
  const ctx = await browser.newContext({ viewport: VIEW[width], colorScheme: theme, serviceWorkers: "block" });
  // Uncaught exceptions in the web app's own pages (the issuer's pages are not ours to judge).
  ctx.on("page", (pg) => pg.on("pageerror", (e) => {
    if (new URL(pg.url()).origin === WEB) pageErrors.push(sanitise(String(e?.message ?? e).split("\n")[0].slice(0, 200)));
  }));
  await ctx.addInitScript((t) => { try { if (!localStorage.getItem("datamatic-theme")) localStorage.setItem("datamatic-theme", t); } catch { /* ignore */ } }, theme);
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    const origin = u.origin;
    traffic.destinations[origin === WEB ? "web" : origin === IDP ? "issuer" : origin] = (traffic.destinations[origin === WEB ? "web" : origin === IDP ? "issuer" : origin] ?? 0) + 1;
    if (origin === WEB || origin === IDP) return route.fallback();
    traffic.blocked.push(origin);
    return route.abort();
  });
  return ctx;
}
async function shots(page, name) {
  const original = page.viewportSize();
  for (const width of [1440, 390]) {
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize(VIEW[width]);
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await sleep(250);
      const file = `${name}-${width}-${theme}.png`;
      await page.screenshot({ path: join(OUT, file) });
      results.screenshots.push(file);
    }
  }
  await page.setViewportSize(original);
}
const sessionCookie = async (ctx) => (await ctx.cookies(WEB)).find((c) => c.name === "__Host-datamatic_session") ?? null;
const pageJson = (page, path, init = {}) => page.evaluate(async ([p, i]) => {
  const r = await fetch(p, { cache: "no-store", credentials: "same-origin", ...i });
  let body = null; try { body = await r.json(); } catch { body = null; }
  return { status: r.status, body, cacheControl: r.headers.get("cache-control"), access: r.headers.get("x-datamatic-access-version") };
}, [path, init]);

/**
 * Company sign-in through the issuer's own pages. `acr` "pwd" asks the issuer for a password
 * only (the insufficient-assurance case): the sign-in start's redirect is rewritten on its way
 * to the browser, which is exactly what a tampering client could do.
 */
async function signIn(page, user, { acr = "mfa", onCallback } = {}) {
  let callbackUrl = null;
  const seen = (req) => {
    if (req.url().startsWith(`${WEB}/api/auth/callback`)) callbackUrl = req.url();
  };
  page.on("request", seen);
  // Password only: the sign-in POST goes to the web server as usual (over loopback, so this run's
  // own client is not asked to trust the run's certificate), and the browser receives the same
  // answer with acr_values=pwd in the issuer address. Redirect hops cannot be routed, so the
  // rewrite happens here.
  const weaken = async (route) => {
    try {
      const req = route.request();
      const headers = Object.fromEntries(Object.entries(await req.allHeaders()).filter(([k]) => !k.startsWith(":") && k !== "content-length"));
      const r = await raw("POST", "/api/auth/login", { headers: { ...headers, "x-forwarded-proto": "https" }, body: req.postData() ?? "" });
      const out = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
      if (r.headers?.location) out.location = r.headers.location.replace("acr_values=mfa", `acr_values=${acr}`);
      if (r.headers?.["set-cookie"]) out["set-cookie"] = [].concat(r.headers["set-cookie"]).join("\n");
      await route.fulfill({ status: r.status ?? 502, headers: out, body: "" });
    } catch { await route.abort().catch(() => {}); }
  };
  if (acr !== "mfa") await page.route(`${WEB}/api/auth/login`, weaken);
  await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
  const loginResponse = page.waitForResponse((r) => r.url() === `${WEB}/api/auth/login`, { timeout: 30000 });
  await page.getByTestId("company-sign-in").click();
  const lr = await loginResponse.catch(() => null);
  for (const c of (lr ? (await lr.headerValue("set-cookie")) ?? "" : "").split("\n")) {
    const m = /__Host-datamatic_signin=([A-Za-z0-9_-]{43})/.exec(c);
    if (m) mark(m[1]);
  }
  // A fresh sign-in shows username and password; a re-authentication of the same account
  // (an issuer session already exists, prompt=login) shows the password field only.
  await page.waitForSelector("#password", { timeout: 30000 });
  if (await page.$("#username")) await page.fill("#username", user.username);
  await page.fill("#password", user.password);
  await page.click("#kc-login");
  if (acr === "mfa") {
    await page.waitForSelector("#otp", { timeout: 30000 });
    await page.fill("#otp", await freshCode(user));
    // onCallback runs after the issuer has issued the code and before the browser brings it back.
    // The return to the callback is a redirect hop, which cannot be routed, so the code form's own
    // POST is: it goes to the issuer from here (trusting only the run's CA) and the browser gets
    // the issuer's answer unchanged.
    const toIssuerForm = (u) => u.origin === IDP && u.pathname.includes("/login-actions/");
    const finalStep = async (route) => {
      try {
        const req = route.request();
        if (req.method() !== "POST") return await route.continue();
        const headers = Object.fromEntries(Object.entries(await req.allHeaders()).filter(([k]) => !k.startsWith(":") && k !== "content-length"));
        headers.host = new URL(req.url()).host;
        const r = await issuerRequest(req.url(), "POST", headers, req.postDataBuffer());
        if ((r.headers.location ?? "").startsWith(`${WEB}/api/auth/callback`)) await onCallback();
        const out = {};
        for (const [k, v] of Object.entries(r.headers)) if (!["content-length", "transfer-encoding", "connection", "keep-alive"].includes(k)) out[k] = Array.isArray(v) ? v.join("\n") : String(v);
        await route.fulfill({ status: r.status, headers: out, body: r.body });
      } catch { await route.abort().catch(() => {}); }
    };
    if (onCallback) {
      await page.route(toIssuerForm, finalStep);
      // Not awaited: the click waits for the navigation, which the routed POST holds while
      // onCallback stops the issuer (that can take most of the click's own timeout).
      const clicking = page.click("#kc-login").catch(() => {});
      await page.waitForURL((u) => u.origin === WEB, { timeout: 90000 }).catch(() => {});
      await clicking;
      await page.unroute(toIssuerForm, finalStep);
    } else {
      await page.click("#kc-login");
    }
  }
  await page.waitForURL((u) => u.origin === WEB && !u.pathname.startsWith("/api/"), { timeout: 60000 }).catch(async () => {
    // Where the issuer stopped: which form is showing and its title; never a screenshot of issuer pages.
    const at = await page.evaluate(() => ({
      otp: Boolean(document.querySelector("#otp")), password: Boolean(document.querySelector("#password")),
      title: (document.querySelector("#kc-page-title")?.textContent ?? document.title).trim().slice(0, 80),
      alert: (document.querySelector(".kc-feedback-text, .alert, [role=alert]")?.textContent ?? "").trim().slice(0, 120),
    })).catch(() => null);
    throw new Error(`sign-in for ${user.username} (acr ${acr}) stopped at the issuer: ${JSON.stringify(at)}`);
  });
  await page.waitForLoadState("networkidle").catch(() => {});
  page.off("request", seen);
  if (acr !== "mfa") await page.unroute(`${WEB}/api/auth/login`, weaken);
  if (callbackUrl) {
    const u = new URL(callbackUrl);
    mark(u.searchParams.get("code"), u.searchParams.get("state"));
  }
  const url = new URL(page.url());
  return { path: url.pathname, state: url.searchParams.get("state"), callbackUrl };
}

const TAMPINES = /tampines/i;
async function todayText(page) {
  await page.waitForSelector('[data-testid="today-root"]', { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="today-loading"]'), null, { timeout: 30000 }).catch(() => {});
  return page.evaluate(() => document.body.innerText);
}
const selectorOptions = (page) => page.$$eval("#outlet-select option", (os) => os.filter((o) => !o.disabled).map((o) => o.value)).catch(() => []);

// ---------- the journey ----------
let USERS = {};
let PEOPLE = {};
let CA = null;

async function signInChecks() {
  // 1. Successful MFA: manager A (Tampines only).
  const ctxA = await newContext(1440, "light");
  const tab1 = await ctxA.newPage();
  await tab1.goto(`${WEB}/login`, { waitUntil: "networkidle" });
  await shots(tab1, "signin");
  // The MFA handoff as the page shows it just before the browser leaves for the issuer: the
  // page's own submit handler runs, then (for this screenshot only) the form post is cancelled
  // by a window listener, which runs after React's root listener, so no request is sent.
  await tab1.evaluate(() => window.addEventListener("submit", (e) => e.preventDefault(), { once: true }));
  await tab1.getByTestId("company-sign-in").click();
  await tab1.waitForSelector('[data-testid="mfa-handoff"]');
  await shots(tab1, "mfa-handoff");

  const a = await signIn(tab1, USERS["dm-manager-a"]);
  const text = await todayText(tab1);
  const cookie = await sessionCookie(ctxA);
  mark(cookie?.value);
  const storage = await tab1.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage), caches: "caches" in window }));
  const cacheKeys = await tab1.evaluate(async () => ("caches" in window ? (await caches.keys()).length : 0));
  check("04-F.1 real local MFA (password + TOTP at the issuer) signs manager A in and lands on Today",
    ok(a.path === "/today" && /Tampines/.test(text) && cookie !== null), { landed: a.path, shows_tampines: /Tampines/.test(text) });
  check("session cookie: __Host- prefix, HttpOnly, Secure, SameSite=Strict, host-only, no persistent expiry",
    ok(cookie && cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict" && cookie.domain === "localhost" && cookie.path === "/" && cookie.expires === -1),
    cookie ? { httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite, path: cookie.path, session_cookie: cookie.expires === -1 } : null);
  const me = await pageJson(tab1, "/api/auth/session");
  mark(me.body?.csrf_token);
  check("/api/auth/session: safe identity, capabilities and scopes only; private and never cached",
    ok(me.status === 200 && me.cacheControl === "no-store, private" && !JSON.stringify(me.body).match(/(access|refresh|id|provider)_token"|email|phone|password|"sub"|@/i)
      && JSON.stringify(me.body.outlets.map((o) => o.outlet_id)) === '["tampines"]'),
    { status: me.status, cache_control: me.cacheControl, keys: me.body ? Object.keys(me.body).sort() : null, outlets: me.body?.outlets?.map((o) => o.outlet_id), capabilities: me.body?.capabilities });
  check("browser storage holds no session, token or figures (theme preference only, no Cache Storage)",
    ok(JSON.stringify(storage.local) === '["datamatic-theme"]' && storage.session.length === 0 && cacheKeys === 0), { ...storage, cache_entries: cacheKeys });
  check("signed-in selector lists only permitted outlets (manager A: Tampines)", ok(JSON.stringify(await selectorOptions(tab1)) === "[]" || JSON.stringify(await selectorOptions(tab1)) === '["tampines"]'),
    { options: await selectorOptions(tab1) });
  await shots(tab1, "today-signed-in");

  // Replayed callback: the same issuer return again, in the same browser and in a fresh one.
  let replayAnswer = null;
  const onReplay = (res) => { if (res.url().startsWith(`${WEB}/api/auth/callback`)) replayAnswer = { status: res.status(), location: res.headers().location ?? null }; };
  tab1.on("response", onReplay);
  await tab1.goto(a.callbackUrl, { waitUntil: "networkidle" });
  tab1.off("response", onReplay);
  const replaySame = new URL(replayAnswer?.location ?? "/", WEB);
  const cookieAfterReplay = await sessionCookie(ctxA);
  const ctxR = await newContext(1440, "light");
  const pr = await ctxR.newPage();
  await pr.goto(a.callbackUrl, { waitUntil: "networkidle" });
  const replayFresh = new URL(pr.url());
  check("04-F.1 replayed callback refused in the same and a fresh browser; no new session",
    ok(replayAnswer?.status === 303 && replaySame.searchParams.get("state") === "callback_invalid" && cookieAfterReplay?.value === cookie.value && replayFresh.searchParams.get("state") === "callback_invalid" && (await sessionCookie(ctxR)) === null),
    { same_browser: replaySame.pathname + "?state=" + replaySame.searchParams.get("state"), same_session_kept: cookieAfterReplay?.value === cookie.value, fresh_browser: replayFresh.pathname + "?state=" + replayFresh.searchParams.get("state") });
  // Forged callback values (no binding, wrong state).
  const forged = await raw("GET", "/api/auth/callback?state=forged-state&code=forged-code", { cookie: `__Host-datamatic_signin=${"x".repeat(43)}` });
  check("04-F.1 invalid callback (unknown binding and state) refused without a session",
    ok(forged.status === 303 && forged.headers.location === "/login?state=callback_invalid" && !(forged.headers["set-cookie"] ?? []).some((c) => c.startsWith("__Host-datamatic_session=") && !c.startsWith("__Host-datamatic_session=;"))),
    { status: forged.status, location: forged.headers.location });
  await ctxR.close();

  // The session still works after the replay attempts (a replay does not end it, nor create one).
  await tab1.goto(`${WEB}/today`, { waitUntil: "networkidle" });

  // CSRF: sign-out and an administrative write without the token, or from another origin.
  const noToken = await pageJson(tab1, "/api/auth/logout", { method: "POST" });
  const crossOrigin = await raw("POST", "/api/auth/logout", { cookie: `__Host-datamatic_session=${cookie.value}`, headers: { origin: "https://attacker.invalid", "x-datamatic-csrf": me.body.csrf_token } });
  const stillIn = await pageJson(tab1, "/api/auth/session");
  check("04-F.1 CSRF: sign-out without the token (403) and from another origin (403) both refused; the session survives",
    ok(noToken.status === 403 && crossOrigin.status === 403 && stillIn.status === 200), { no_token: noToken.status, cross_origin: crossOrigin.status, after: stillIn.status });
  return { ctxA, tab1, me: me.body };
}

async function failedSignIns() {
  // Each attempt in a fresh browser context: an issuer session left by one attempt would turn the
  // next into a re-authentication of the same account.
  const attempt = async (user, opts) => {
    const ctx = await newContext(1440, "light");
    const p = await ctx.newPage();
    const r = await signIn(p, user, opts);
    return { ctx, p, r, cookie: await sessionCookie(ctx) };
  };
  const weak = await attempt(USERS["dm-manager-a"], { acr: "pwd" });
  check("04-F.1 insufficient MFA (password only, acr=pwd) refused: mfa_required, no session",
    ok(weak.r.state === "mfa_required" && weak.cookie === null), { landed: `${weak.r.path}?state=${weak.r.state}` });
  await shots(weak.p, "state-mfa-required");
  await weak.ctx.close();
  const inactive = await attempt(USERS["dm-inactive"]);
  check("04-F.1 inactive (disabled) employee with valid MFA refused: not_authorised, no session",
    ok(inactive.r.state === "not_authorised" && inactive.cookie === null), { landed: `${inactive.r.path}?state=${inactive.r.state}` });
  await shots(inactive.p, "state-not-authorised");
  await inactive.ctx.close();
  const outsider = await attempt(USERS["dm-outsider"]);
  check("04-F.1 issuer account with no pre-provisioned employee refused: not_authorised, no session",
    ok(outsider.r.state === "not_authorised" && outsider.cookie === null), { landed: `${outsider.r.path}?state=${outsider.r.state}` });
  await outsider.ctx.close();
}

async function admin() {
  const ctx = await newContext(1440, "dark");
  const p = await ctx.newPage();
  const r = await signIn(p, USERS["dm-access-admin"]);
  const me = await pageJson(p, "/api/auth/session");
  mark(me.body?.csrf_token, (await sessionCookie(ctx))?.value);
  const text = await todayText(p);
  check("access administrator signs in with MFA; has no Today outlet of its own (configuration is not business content)",
    ok(r.path === "/today" && me.status === 200 && me.body.outlets.length === 0 && /No outlets are available/.test(text)),
    { capabilities: me.body?.capabilities, outlets: me.body?.outlets?.length });
  const call = async (method, path, body) => {
    const csrf = (await pageJson(p, "/api/auth/session")).body?.csrf_token;
    mark(csrf);
    return pageJson(p, `/api/backend/admin/employees/${path}`, method === "GET" ? {} : {
      method, headers: { "content-type": "application/json", "x-datamatic-csrf": csrf }, body: JSON.stringify(body),
    });
  };
  return { ctx, p, call };
}

async function transfer(A, ADM) {
  const { ctxA, tab1 } = A;
  const timeline = [];
  const t = (event, detail) => timeline.push({ at: new Date().toISOString(), t_ms: Date.now() - T0, event, ...(detail ? { detail } : {}) });
  // Two tabs: Today in tab 1, the evidence for its first figure in tab 2.
  await tab1.goto(`${WEB}/today`, { waitUntil: "networkidle" });
  await todayText(tab1);
  const subject = await tab1.$eval("[data-evidence-trigger]", (e) => e.getAttribute("data-evidence-trigger"));
  const tab2 = await ctxA.newPage();
  // Tab 2's history: Today for Tampines, then the evidence address (so Back stays in the app).
  await tab2.goto(`${WEB}/today?outlet=tampines`, { waitUntil: "networkidle" });
  await todayText(tab2);
  await tab2.goto(`${WEB}/today?outlet=tampines&evidence=${encodeURIComponent(subject)}`, { waitUntil: "networkidle" });
  await tab2.waitForSelector(".dm-panel-body", { timeout: 30000 }).catch(() => {});
  const evidenceBefore = (await tab2.textContent("body")) ?? "";
  const binding = await tab2.evaluate(async (s) => {
    const r = await fetch("/api/backend/today?outlet_id=tampines", { cache: "no-store" });
    const b = await r.json();
    return { outletId: b.scope.outlet_id, tradingDate: b.scope.trading_date, snapshotId: b.snapshot?.snapshot_id, subject: s };
  }, subject);
  check("transfer setup: manager A has Today (tab 1) and evidence (tab 2) open for Tampines", ok(/Tampines/.test(evidenceBefore) && Boolean(binding.snapshotId)), { subject, snapshot: binding.snapshotId });

  const grants = await ADM.call("GET", `${PEOPLE["manager-a"]}/grants`);
  const tampinesGrants = (grants.body?.grants ?? []).filter((g) => g.scope_key === "tampines").map((g) => g.grant_id);
  const cookie = (await sessionCookie(ctxA)).value;

  // Hold the release gate, start two reads (the browser tab and a client that never cancels).
  const holdersBefore = gateHolders();
  const gate = holdGate();
  await gate.held();
  t("release gate held (test control)", { holders_before: holdersBefore });
  const tabBodies = [];
  const onResponse = async (res) => {
    if (/\/api\/backend\/today\?outlet_id=tampines/.test(res.url())) tabBodies.push({ status: res.status(), body: await res.text().catch(() => "") });
  };
  tab1.on("response", onResponse);
  const reload = tab1.reload({ waitUntil: "domcontentloaded" });
  const rawRead = raw("GET", "/api/backend/today?outlet_id=tampines", { cookie: `__Host-datamatic_session=${cookie}` });
  t("tab 1 reloaded and a non-cancelling client read started (Tampines)");
  let waiting = 0;
  const waitStart = Date.now();
  while (Date.now() - waitStart < 10000) { waiting = await gate.waiters(); if (waiting >= 2) break; await sleep(100); }
  t("both reads retrieved and paused before release", { waiting });

  const change = await ADM.call("POST", `${PEOPLE["manager-a"]}/grants`, {
    revoke: tampinesGrants, add: [{ capability: "today.read", scope_kind: "outlet", scope_key: "jurong-east" }], reason: "outlet_transfer",
  });
  t("separate authorised transaction committed: Tampines revoked, Jurong East granted", { status: change.status, changed: change.body?.changed });
  const released = await gate.release();
  t("release gate opened");
  const paused = await rawRead;
  t("paused client read answered", { status: paused.status });
  await reload;
  tab1.off("response", onResponse);
  // No session is left holding or waiting for the gate once the paused reads have answered.
  const holdersAfter = gateHolders();
  const at = (name) => gate.stages.find((s) => s.stage === name)?.at_ms ?? null;
  const gateTimeline = Object.fromEntries(["requested", "started", "lock_requested", "acquired", "release_requested", "released", "cleanup", "process_exit"].map((n) => [n, at(n)]));
  results.gate = {
    timeline_ms: gateTimeline,
    request_to_acquired_ms: gateTimeline.acquired !== null ? gateTimeline.acquired - gateTimeline.requested : null,
    held_ms: gateTimeline.released !== null && gateTimeline.acquired !== null ? gateTimeline.released - gateTimeline.acquired : null,
    holders_before: holdersBefore,
    holders_at_lock_request: gate.stages.find((s) => s.stage === "lock_requested")?.holders_before ?? null,
    holders_at_holder_cleanup: gate.stages.find((s) => s.stage === "cleanup")?.holders_after ?? null,
    holders_after_reads: holdersAfter,
  };
  check("release gate timeline: requested, acquired, release requested, released and cleaned up; no session left holding or waiting",
    ok(Object.values(gateTimeline).every((v) => v !== null) && leftoverHolders(holdersBefore).length === 0 && leftoverHolders(holdersAfter).length === 0
      && gate.stages.some((s) => s.stage === "process_exit" && s.code === 0)),
    results.gate);
  check("04-F.3 the separate authorised transaction committed the transfer (revoke Tampines, grant Jurong East)",
    ok(change.status === 200 && change.body?.access_version_changed === true && tampinesGrants.length >= 1), { status: change.status, revoked: tampinesGrants.length, changed: change.body?.changed });
  check("04-F.3 a read paused after retrieval was rechecked against committed access: 403, and the response itself has no Tampines payload",
    ok(waiting >= 2 && paused.status === 403 && paused.json?.code === "scope_not_available" && !TAMPINES.test(paused.text) && !/snap-|net_sales|amount/.test(paused.text)),
    { waiting_at_gate: waiting, status: paused.status, code: paused.json?.code, body_keys: paused.json ? Object.keys(paused.json).sort() : null });
  check("04-F.3 the browser's own copy of that response (captured on the wire) carries no Tampines payload either",
    ok(tabBodies.length >= 1 && tabBodies.every((b) => b.status === 403 && !TAMPINES.test(b.body))), tabBodies.map((b) => ({ status: b.status, bytes: b.body.length })));

  // Tab 1: the refusal makes it re-check the session; access changed, so it starts again.
  await tab1.waitForSelector('[data-testid="scope-changed"]', { timeout: 20000 }).catch(() => {});
  const tab1Scope = Date.now();
  t("tab 1 shows the access-changed notice");
  const t1 = await todayText(tab1);
  const t2Seen = await tab2.waitForSelector('[data-testid="scope-changed"]', { timeout: 20000 }).then(() => Date.now()).catch(() => null);
  t("tab 2 (other tab) shows the access-changed notice", { after_tab1_ms: t2Seen ? t2Seen - tab1Scope : null });
  results.timings.cross_tab_ms = t2Seen ? t2Seen - tab1Scope : null;
  const t2 = await todayText(tab2);
  const evidenceOpen = await tab2.$(".dm-panel-body");
  check("04-F.4 tab 1: Tampines gone, Jurong East shown, URL cleared, notice shown",
    ok(!TAMPINES.test(t1) && /Jurong East/.test(t1) && new URL(tab1.url()).search === "" && JSON.stringify(await selectorOptions(tab1)) === '["jurong-east"]'),
    { url: new URL(tab1.url()).pathname + new URL(tab1.url()).search, options: await selectorOptions(tab1) });
  check("04-F.4 tab 2: evidence closed, filters and outlet cleared, only Jurong East (cross-tab notice)",
    ok(!evidenceOpen && !TAMPINES.test(t2) && new URL(tab2.url()).search === "" && t2Seen !== null),
    { evidence_open: Boolean(evidenceOpen), url: new URL(tab2.url()).search, cross_tab_ms: results.timings.cross_tab_ms });
  await shots(tab1, "scope-changed");

  // Back, refresh, old URLs, counts, evidence and caches.
  await tab2.goBack({ waitUntil: "networkidle" }).catch(() => {});
  const backKind = await tab2.evaluate(() => performance.getEntriesByType("navigation")[0]?.type ?? null).catch(() => null);
  await sleep(500);
  const backText = await todayText(tab2).catch(() => "");
  const backUrl = new URL(tab2.url());
  check("04-F.4 Back to the old Tampines address (history restoration) shows nothing from Tampines; Jurong East or the refusal instead",
    ok(backText !== "" && !TAMPINES.test(backText) && (/Jurong East/.test(backText) || /isn't available/.test(backText))),
    { url: backUrl.pathname + backUrl.search, navigation: backKind, shows_jurong_east: /Jurong East/.test(backText), denied: /isn't available/.test(backText) });
  await tab2.reload({ waitUntil: "networkidle" });
  const refreshed = await todayText(tab2);
  await tab2.goto(`${WEB}/today?outlet=tampines&evidence=${encodeURIComponent(subject)}`, { waitUntil: "networkidle" });
  const oldUrl = await todayText(tab2);
  const oldPanel = await tab2.$(".dm-panel-body");
  check("04-F.4 refresh and the old Tampines URL: refused with nothing from Tampines; no evidence panel",
    ok(!TAMPINES.test(refreshed.replace(/Jurong East/g, "")) && /isn't available/.test(oldUrl) && !/Net sales/.test(oldUrl) && !oldPanel),
    { refreshed_has_tampines: TAMPINES.test(refreshed), old_url_denied: /isn't available/.test(oldUrl) });
  await shots(tab2, "denied-old-url");
  const counts = await pageJson(tab2, "/api/backend/outlets");
  const ev = await pageJson(tab2, `/api/backend/today/evidence?outlet_id=tampines&trading_date=${binding.tradingDate}&snapshot_id=${binding.snapshotId}&subject=${encodeURIComponent(subject)}`);
  const unknown = await pageJson(tab2, `/api/backend/today/evidence?outlet_id=atlantis&trading_date=${binding.tradingDate}&snapshot_id=${binding.snapshotId}&subject=${encodeURIComponent(subject)}`);
  const strip = (b) => JSON.stringify({ ...(b ?? {}), request_id: null });
  check("04-F.4 counts and evidence: one outlet listed; Tampines evidence refused exactly like an unknown outlet",
    ok(counts.body?.outlets?.length === 1 && counts.body.outlets[0].outlet_id === "jurong-east" && ev.status === 403 && unknown.status === 403 && strip(ev.body) === strip(unknown.body)),
    { outlets: counts.body?.outlets?.map((o) => o.outlet_id), evidence: ev.status, unknown: unknown.status, same_body: strip(ev.body) === strip(unknown.body) });
  check("04-F.4 caches: every private answer is no-store, private; nothing in Cache Storage",
    ok([counts.cacheControl, ev.cacheControl].every((c) => c === "no-store, private") && (await tab2.evaluate(async () => (await caches.keys()).length)) === 0),
    { outlets: counts.cacheControl, evidence: ev.cacheControl });
  results.timelines.transfer = timeline;
  results.timelines.gate = released;
  return { tab2, subject, binding };
}

async function freshAndPool() {
  // A fresh session for manager A sees only Jurong East.
  const ctx = await newContext(390, "light");
  const p = await ctx.newPage();
  const r = await signIn(p, USERS["dm-manager-a"]);
  const text = await todayText(p);
  const me = await pageJson(p, "/api/auth/session");
  check("04-F.4 a fresh session for manager A sees only Jurong East", ok(r.path === "/today" && /Jurong East/.test(text) && !TAMPINES.test(text) && me.body?.outlets?.length === 1),
    { outlets: me.body?.outlets?.map((o) => o.outlet_id) });
  const aCookie = (await sessionCookie(ctx)).value;
  mark(aCookie);
  return { ctx, p, aCookie };
}

async function poolCheck(aCookie, bCookie) {
  // Interleaved reads by two employees across the API's pooled connections (pool size 4).
  const calls = [];
  for (let i = 0; i < 24; i++) {
    const who = i % 2 ? "b" : "a";
    calls.push(raw("GET", "/api/backend/today?outlet_id=tampines", { cookie: `__Host-datamatic_session=${who === "a" ? aCookie : bCookie}` }).then((r) => ({ who, status: r.status })));
  }
  const out = await Promise.all(calls);
  const a = out.filter((x) => x.who === "a").map((x) => x.status);
  const b = out.filter((x) => x.who === "b").map((x) => x.status);
  check("04-F.4 pooled connections: 24 interleaved concurrent reads; manager A always refused Tampines, manager B always served",
    ok(a.every((s) => s === 403) && b.every((s) => s === 200)), { a: [...new Set(a)], b: [...new Set(b)], each: a.length });
}

async function rotation(ctx, p) {
  const before = (await sessionCookie(ctx)).value;
  await sleep(16000);
  await pageJson(p, "/api/auth/session");
  const after = (await sessionCookie(ctx)).value;
  mark(after);
  const graceOld = await raw("GET", "/api/auth/session", { cookie: `__Host-datamatic_session=${before}` });
  check("04-F.1 rotation: after the 15 s rotation interval the token is replaced in the cookie (old one within its short grace only)",
    ok(before !== after && graceOld.status === 200), { rotated: before !== after, old_within_grace: graceOld.status });
  return before;
}

async function outletSwitch() {
  const ctx = await newContext(1440, "light");
  const p = await ctx.newPage();
  await signIn(p, USERS["dm-manager-b"]);
  await todayText(p);
  const options = await selectorOptions(p);
  await p.selectOption("#outlet-select", "jurong-east");
  await todayText(p);
  let release;
  const held = new Promise((r) => { release = r; });
  let lateStatus = null;
  const late = (res) => { if (res.url().endsWith("/api/backend/today?outlet_id=tampines")) lateStatus = res.status(); };
  p.on("response", late);
  const delay = async (route) => { await held; await route.continue().catch(() => {}); };
  await p.route("**/api/backend/today?outlet_id=tampines", delay);
  // Simulate failed browser cancellation: the old selection's request is not tied to its abort
  // signal, so its late reply really reaches the page, and only the controller's own checks
  // (sequence number and the selection's abort state) can keep it off the screen.
  await p.evaluate(() => {
    const w = window;
    w.__dmFetch = w.fetch;
    w.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (/\/api\/backend\/today\?outlet_id=tampines$/.test(url)) {
        if (input instanceof Request) input = new Request(input, { signal: null });
        if (init) init = { ...init, signal: null };
      }
      return w.__dmFetch(input, init);
    };
  });
  await p.selectOption("#outlet-select", "tampines");
  await sleep(300);
  await p.selectOption("#outlet-select", "jurong-east");
  await todayText(p);
  const mainBefore = await p.textContent("#main");
  release();
  await sleep(1500);
  await todayText(p);
  const mainAfter = await p.textContent("#main");
  const selected = await p.$eval("#outlet-select", (e) => e.value).catch(() => null);
  check("04-F.5 a delayed reply for the old selection (Tampines), delivered because cancellation was made to fail, never replaces the current view (Jurong East)",
    ok(lateStatus === 200 && mainAfter === mainBefore && selected === "jurong-east" && new URL(p.url()).searchParams.get("outlet") === "jurong-east"),
    { options, late_reply_status: lateStatus, view_unchanged: mainAfter === mainBefore, selected, url_outlet: new URL(p.url()).searchParams.get("outlet") });
  await p.unroute("**/api/backend/today?outlet_id=tampines", delay);
  await p.evaluate(() => { const w = window; if (w.__dmFetch) { w.fetch = w.__dmFetch; delete w.__dmFetch; } });
  p.off("response", late);
  await p.selectOption("#outlet-select", "woodlands");
  await p.waitForSelector('[data-testid="today-no-briefing"]', { timeout: 20000 }).catch(() => {});
  const empty = await p.$('[data-testid="today-no-briefing"]');
  check("Today with no records for a permitted outlet (Woodlands) shows the honest empty state, no estimate", ok(Boolean(empty) && !/Net sales/.test(await todayText(p))));
  await shots(p, "no-briefing");
  check("04-F.5 existing subscriptions: none exist in Today (no push channel or WebSocket); nothing to exercise", "PASS", { websockets: 0 }, "N/A");
  const bCookie = (await sessionCookie(ctx)).value;
  mark(bCookie);
  return { ctx, p, bCookie };
}

async function removalAndDisable(ADM, fresh, A) {
  const grants = await ADM.call("GET", `${PEOPLE["manager-a"]}/grants`);
  const all = (grants.body?.grants ?? []).map((g) => g.grant_id);
  const removed = await ADM.call("POST", `${PEOPLE["manager-a"]}/grants`, { revoke: all, add: [], reason: "access_removed" });
  await fresh.p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await fresh.p.waitForSelector('[data-testid="today-no_outlets"]', { timeout: 20000 }).catch(() => {});
  const none = await fresh.p.$('[data-testid="today-no_outlets"]');
  const outlets = await pageJson(fresh.p, "/api/backend/outlets");
  const jurong = await pageJson(fresh.p, "/api/backend/today?outlet_id=jurong-east");
  check("04-F.4 total grant removal: no outlet listed or readable; the view says so",
    ok(removed.status === 200 && Boolean(none) && outlets.body?.outlets?.length === 0 && jurong.status === 403), { revoked: all.length, outlets: outlets.body?.outlets?.length, jurong_east: jurong.status });
  await shots(fresh.p, "no-outlets");
  const disabled = await ADM.call("POST", `${PEOPLE["manager-a"]}/status`, { status: "disabled", reason: "left_company" });
  const t0 = Date.now();
  await fresh.p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await fresh.p.waitForURL(/\/login\?state=expired/, { timeout: 20000 }).catch(() => {});
  const expiredUrl = new URL(fresh.p.url());
  const old = await raw("GET", "/api/auth/session", { cookie: `__Host-datamatic_session=${fresh.aCookie}` });
  // Tab 1 of the original session ended too (sessions revoked when the account was disabled).
  await A.tab1.evaluate(() => window.dispatchEvent(new Event("focus")));
  await A.tab1.waitForURL(/\/login\?state=expired/, { timeout: 20000 }).catch(() => {});
  check("04-F.4 account disablement ends every session at once: pages go to sign-in (expired), old cookie refused",
    ok(disabled.status === 200 && expiredUrl.searchParams.get("state") === "expired" && old.status === 401 && /state=expired/.test(A.tab1.url())),
    { status: disabled.body?.status, fresh_session: expiredUrl.search, old_cookie: old.status, original_tab: new URL(A.tab1.url()).search, ms: Date.now() - t0 });
  await shots(fresh.p, "expired");
}

async function idleExpiry(B, idleSince) {
  const waitMs = Math.max(0, idleSince + 125000 - Date.now());
  await sleep(waitMs);
  await B.p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await B.p.waitForURL(/\/login\?state=expired/, { timeout: 20000 }).catch(() => {});
  const old = await raw("GET", "/api/auth/session", { cookie: `__Host-datamatic_session=${B.bCookie}` });
  check("04-F.1 idle expiry (120 s in this run's short profile): an unattended session ends; the page goes to sign-in",
    ok(/state=expired/.test(B.p.url()) && old.status === 401), { idle_s: Math.round((Date.now() - idleSince) / 1000), page: new URL(B.p.url()).search, old_cookie: old.status });
}

async function logout(ADM) {
  const second = await ADM.ctx.newPage();
  await second.goto(`${WEB}/today`, { waitUntil: "networkidle" });
  const cookie = (await sessionCookie(ADM.ctx)).value;
  const t0 = Date.now();
  await ADM.p.getByTestId("sign-out").first().click({ force: true }).catch(async () => {
    await ADM.p.setViewportSize(VIEW[1440]);
    await ADM.p.getByTestId("sign-out").first().click();
  });
  await ADM.p.waitForURL(/\/login\?state=signed_out/, { timeout: 20000 });
  const here = Date.now() - t0;
  await second.waitForURL(/\/login\?state=signed_out/, { timeout: 20000 }).catch(() => {});
  const other = Date.now() - t0;
  const old = await raw("GET", "/api/auth/session", { cookie: `__Host-datamatic_session=${cookie}` });
  const proxied = await raw("GET", "/api/backend/outlets", { cookie: `__Host-datamatic_session=${cookie}` });
  check("04-F.1 logout: revoked on the server, cookie cleared, the other tab follows; the old cookie is refused everywhere",
    ok(/state=signed_out/.test(second.url()) && old.status === 401 && proxied.status === 401 && (await sessionCookie(ADM.ctx)) === null),
    { this_tab_ms: here, other_tab_ms: other, old_cookie_session: old.status, old_cookie_proxy: proxied.status });
  results.timings.logout_cross_tab_ms = other;
  await shots(ADM.p, "signed-out");
}

async function outages(ca) {
  // Issuer stopped.
  const s = stack(["stop", "keycloak"]);
  const live = await rawApi("/health/live");
  const ready = await rawApi("/health/ready");
  const webLive = await raw("GET", "/api/health/live");
  const ctx = await newContext(1440, "light");
  const p = await ctx.newPage();
  await p.goto(`${WEB}/login`, { waitUntil: "networkidle" });
  await p.getByTestId("company-sign-in").click();
  await p.waitForLoadState("domcontentloaded").catch(() => {});
  await sleep(2000);
  const reachedIssuer = await p.$("#username");
  check("04-F.6 issuer stopped: API liveness and readiness unaffected; sign-in cannot proceed and no session appears",
    ok(s.exit === 0 && live === 200 && ready === 200 && webLive.status === 200 && !reachedIssuer && (await sessionCookie(ctx)) === null),
    { stop_exit: s.exit, api_live: live, api_ready: ready, web_live: webLive.status });
  const st = stack(["start", "keycloak"]);
  const back = await waitFor(async () => (await issuerUp(ca)) === 200, 240000, "the issuer").then(() => true).catch(() => false);
  // The issuer fails between the browser's return and the API's code exchange.
  const p2 = await ctx.newPage();
  const lost = await signIn(p2, USERS["dm-manager-b"], { onCallback: async () => { stack(["stop", "keycloak"]); } });
  check("04-F.6 issuer lost during the code exchange: issuer_unavailable, no session, no fallback",
    ok(lost.state === "issuer_unavailable" && (await sessionCookie(ctx)) === null), { landed: `${lost.path}?state=${lost.state}` });
  await shots(p2, "state-issuer-unavailable");
  stack(["start", "keycloak"]);
  const back2 = await waitFor(async () => (await issuerUp(ca)) === 200, 240000, "the issuer").then(() => true).catch(() => false);
  const rec = await signIn(p2, USERS["dm-manager-b"]);
  check("04-F.6 issuer recovered: sign-in works again", ok(st.exit === 0 && back && back2 && rec.path === "/today"), { landed: rec.path });
  mark((await sessionCookie(ctx))?.value);

  // Database stopped.
  const d = stack(["stop", "postgres"]);
  const dbLive = await rawApi("/health/live");
  const dbReady = await rawApi("/health/ready");
  await p2.reload({ waitUntil: "networkidle" });
  await p2.waitForSelector('[data-testid="session-unavailable"]', { timeout: 30000 }).catch(() => {});
  const unavailable = await p2.$('[data-testid="session-unavailable"]');
  const body = (await p2.textContent("body")) ?? "";
  const direct = await raw("GET", "/api/backend/today?outlet_id=tampines", { cookie: `__Host-datamatic_session=${(await sessionCookie(ctx))?.value}` });
  check("04-F.6 database stopped: liveness stays up, readiness reports it, the page shows a safe outage with nothing protected",
    ok(d.exit === 0 && dbLive === 200 && dbReady === 503 && Boolean(unavailable) && !/Net sales|Tampines|Jurong/.test(body) && direct.status === 503),
    { api_live: dbLive, api_ready: dbReady, page: unavailable ? "unavailable" : "other", direct_read: direct.status });
  await shots(p2, "unavailable");
  const ds = stack(["start", "postgres"]);
  const dbBack = await waitFor(async () => (await rawApi("/health/ready")) === 200, 120000, "readiness").then(() => true).catch(() => false);
  await p2.getByRole("button", { name: "Try again" }).click().catch(() => {});
  const recovered = await todayText(p2).catch(() => "");
  check("04-F.6 database recovered: the same session serves Today again (pooled connections re-established)",
    ok(ds.exit === 0 && dbBack && /Tampines|Jurong East|Woodlands/.test(recovered)), { ready: dbBack });
  await ctx.close();
}

async function redaction() {
  const markers = [...MARKERS];
  const scan = stack(["scan"], { input: JSON.stringify(markers) });
  const local = {};
  for (const f of ["front.log", "web-run.log"]) {
    const text = existsSync(join(OUT, f)) ? readFileSync(join(OUT, f), "utf8") : "";
    local[f] = markers.reduce((n, m) => n + text.split(m).length - 1, 0);
  }
  const evidence = JSON.stringify(results);
  local["results.json"] = markers.reduce((n, m) => n + evidence.split(m).length - 1, 0);
  check("04-F.6 redaction: no token, cookie, CSRF value, code, state, password, TOTP seed or client secret in API, issuer or database logs, API metrics, the front's log, the web server's log or this evidence",
    ok(scan.exit === 0 && scan.value?.clean === true && Object.values(local).every((n) => n === 0)),
    { markers: markers.length, container_and_metrics: scan.value?.hits, local });
  check("traces: no tracing exporter is configured in this stack, so there is nothing to scan", "PASS", { traces: "none configured" }, "N/A");
}

// ---------- DM-04A: the privacy mask (new checks, reported apart from DM-04's) ----------
const JURONG = /jurong east/i;
/** What the page shows and exposes right now: visible text, the accessibility tree, the mask. */
async function exposure(page) {
  const masked = await page.evaluate(() => document.documentElement.getAttribute("data-dm-masked"));
  const text = await page.evaluate(() => document.body.innerText);
  const aria = await page.locator("body").ariaSnapshot().catch(() => "");
  const visible = {
    today: await page.isVisible('[data-testid="today-root"]'),
    evidence: await page.isVisible('[data-testid="evidence-panel"]'),
    mask: await page.isVisible('[data-testid="privacy-mask"]'),
  };
  const inDom = { evidence: Boolean(await page.$('[data-testid="evidence-panel"]')) };
  return { masked, text, aria, visible, inDom };
}
/** Nothing private on screen or in the accessibility tree: no outlet, no figure label, no money. */
const covered = (e) => Boolean(e.masked) && e.visible.mask && !e.visible.today && !e.visible.evidence
  && ![e.text, e.aria].some((t) => TAMPINES.test(t) || JURONG.test(t) || /Net sales|Evidence|S\$|SGD|\d[\d,]*\.\d\d/.test(t));
const summary = (e) => ({ masked: e.masked, visible: e.visible, evidence_in_dom: e.inDom.evidence, text_chars: e.text.length, aria_lines: e.aria.split("\n").length });
async function waitMask(page, want, timeout = 20000) {
  return page.waitForFunction((w) => {
    const v = document.documentElement.getAttribute("data-dm-masked");
    return w === null ? v === null : v === w;
  }, want, { timeout }).then(() => true).catch(() => false);
}
/** Holds session checks in this context until released, counting them. */
function holdSessions(ctx) {
  const held = [];
  let answered = 0;
  const handler = (route) => { held.push(route); };
  return {
    on: () => ctx.route("**/api/auth/session", handler),
    off: () => ctx.unroute("**/api/auth/session", handler),
    count: () => held.length + answered,
    waiting: () => held.length,
    async releaseAll() { while (held.length) { const r = held.shift(); answered += 1; await r.fallback().catch(() => {}); } },
    async releaseOne() { const r = held.shift(); if (r) { answered += 1; await r.fallback().catch(() => {}); } },
  };
}
async function waitFor2(cond, timeout = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await cond()) return true; await sleep(100); }
  return false;
}

async function privacyMask(ADM, fresh) {
  const { ctx, p } = fresh;
  const timeline = [];
  const t = (event, detail) => timeline.push({ at: new Date().toISOString(), t_ms: Date.now() - T0, event, ...(detail ? { detail } : {}) });
  const move = async (from, to, reason) => {
    const grants = await ADM.call("GET", `${PEOPLE["manager-a"]}/grants`);
    const revoke = (grants.body?.grants ?? []).filter((g) => g.scope_key === from).map((g) => g.grant_id);
    const r = await ADM.call("POST", `${PEOPLE["manager-a"]}/grants`, { revoke, add: [{ capability: "today.read", scope_kind: "outlet", scope_key: to }], reason });
    return { status: r.status, changed: r.body?.access_version_changed === true, revoked: revoke.length };
  };

  // Two tabs of manager A's session: Today with open evidence (tab 1) and Today (tab 2), Jurong East.
  await p.setViewportSize(VIEW[1440]);
  await p.goto(`${WEB}/today`, { waitUntil: "networkidle" });
  await todayText(p);
  await p.click("[data-evidence-trigger]");
  await p.waitForSelector(".dm-panel-body", { timeout: 30000 }).catch(() => {});
  const tab2 = await ctx.newPage();
  await tab2.goto(`${WEB}/today`, { waitUntil: "networkidle" });
  await todayText(tab2);
  const before = await exposure(p);
  check("DM-04A.M0 setup: manager A's two tabs show Jurong East, evidence open in tab 1, no mask",
    ok(before.masked === null && JURONG.test(before.text) && before.visible.evidence && !before.visible.mask), summary(before), "NEW");
  t("two tabs open on Jurong East, evidence open in tab 1");

  // 1. Disconnection masks at once: page, open evidence and accessible text, in both tabs.
  await ctx.setOffline(true);
  t("connection lost (browser offline)");
  const m1 = await waitMask(p, "offline", 5000);
  const m1b = await waitMask(tab2, "offline", 5000);
  const off1 = await exposure(p);
  const off2 = await exposure(tab2);
  check("DM-04A.M1 offline: both tabs masked at once; figures, open evidence and accessible text covered; the evidence stays mounted underneath",
    ok(m1 && m1b && covered(off1) && covered(off2) && off1.inDom.evidence && /You're offline/.test(off1.text)),
    { tab1: summary(off1), tab2: summary(off2) }, "NEW");
  await shots(p, "mask-offline");

  // 2. A transfer while this browser is disconnected: Jurong East to Tampines.
  const moved1 = await move("jurong-east", "tampines", "outlet_transfer");
  t("transfer committed while offline: Jurong East revoked, Tampines granted", moved1);

  // 3. Reconnection with a delayed answer: the mask stays until the answer, then only Tampines.
  const hold = holdSessions(ctx);
  await hold.on();
  await ctx.setOffline(false);
  t("connection restored; session checks held (delayed answer)");
  await waitFor2(async () => hold.waiting() >= 2, 10000);
  await sleep(1500);
  const delayed1 = await exposure(p);
  const delayed2 = await exposure(tab2);
  check("DM-04A.M2 reconnected, session answer delayed 1.5 s: both tabs stay masked; nothing from either outlet",
    ok(hold.waiting() >= 2 && covered(delayed1) && covered(delayed2)), { held_checks: hold.waiting(), tab1: summary(delayed1), tab2: summary(delayed2) }, "NEW");
  await hold.off();
  await hold.releaseAll();
  t("delayed answers released");
  const r1 = await waitMask(p, null);
  const r2 = await waitMask(tab2, null);
  const after1 = await todayText(p);
  const after2 = await todayText(tab2);
  const notice1 = await p.isVisible('[data-testid="scope-changed"]');
  const evidenceAfter = await p.$('[data-testid="evidence-panel"]');
  check("DM-04A.M3 the transfer made while offline: revealed only after the answer, Tampines only, Jurong East and its open evidence cleared, notice shown, in both tabs",
    ok(moved1.status === 200 && moved1.changed && r1 && r2 && TAMPINES.test(after1) && !JURONG.test(after1) && TAMPINES.test(after2) && !JURONG.test(after2) && notice1 && !evidenceAfter && new URL(p.url()).search === ""),
    { transfer: moved1, revealed: [r1, r2], notice: notice1, evidence_open: Boolean(evidenceAfter), url: new URL(p.url()).search }, "NEW");
  t("tabs revealed: Tampines only");
  await tab2.close();

  // 4. A late answer to a check that started before the mask can never reveal.
  const late = holdSessions(ctx);
  await late.on();
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await waitFor2(async () => late.waiting() >= 1, 5000);
  await ctx.setOffline(true);
  const m4 = await waitMask(p, "offline", 5000);
  await ctx.setOffline(false);
  await sleep(300);
  await late.releaseOne();
  t("a check started before the mask answered after reconnection");
  await waitFor2(async () => late.waiting() >= 1, 5000);
  await sleep(500);
  const stale = await exposure(p);
  const staleHeld = late.waiting();
  await late.off();
  await late.releaseAll();
  const r4 = await waitMask(p, null);
  const after4 = await todayText(p);
  check("DM-04A.M4 a late 'signed in' answer to a check started before the mask keeps the page masked; only the check that follows reveals it",
    ok(m4 && covered(stale) && staleHeld >= 1 && r4 && TAMPINES.test(after4)), { masked_after_late_answer: stale.masked, next_check_waiting: staleHeld, revealed_after_next: r4 }, "NEW");

  // 5. A failed recheck keeps the mask; a successful retry restores the open evidence untouched.
  await p.click("[data-evidence-trigger]");
  await p.waitForSelector(".dm-panel-body", { timeout: 30000 }).catch(() => {});
  const evidenceScope = await p.textContent('[data-testid="evidence-scope"]').catch(() => "");
  const failing = async (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable" }) });
  await ctx.setOffline(true);
  await waitMask(p, "offline", 5000);
  await ctx.route("**/api/auth/session", failing);
  await ctx.setOffline(false);
  const m5 = await waitMask(p, "unconfirmed", 10000);
  const failed = await exposure(p);
  check("DM-04A.M5 recheck answered 503: the mask stays (\"couldn't be confirmed\"); nothing revealed",
    ok(m5 && covered(failed) && /couldn't be confirmed/.test(failed.text) && failed.inDom.evidence), summary(failed), "NEW");
  await shots(p, "mask-unconfirmed");
  await ctx.unroute("**/api/auth/session", failing);
  await p.click('[data-testid="privacy-mask-retry"]');
  const r5 = await waitMask(p, null);
  const kept = await exposure(p);
  const keptScope = await p.textContent('[data-testid="evidence-scope"]').catch(() => "");
  check("DM-04A.M6 Check again succeeds with access unchanged: revealed with the same evidence still open (valid state preserved)",
    ok(r5 && kept.visible.evidence && TAMPINES.test(keptScope) && keptScope === evidenceScope && !kept.visible.mask), { revealed: r5, evidence_open: kept.visible.evidence, same_scope: keptScope === evidenceScope }, "NEW");
  await shots(p, "mask-retry-preserved");

  // 6. About to be hidden, frozen or cached: masked synchronously, before the event returns.
  const sync = await p.evaluate(() => {
    const out = {};
    const coveredNow = () => {
      const root = document.querySelector('[data-testid="today-root"]');
      const panel = document.querySelector('[data-testid="evidence-panel"]');
      const hidden = (el) => !el || getComputedStyle(el).display === "none" || el.closest("body > *") && getComputedStyle(el.closest("body > *")).display === "none";
      return { masked: document.documentElement.getAttribute("data-dm-masked"), today_hidden: hidden(root), evidence_hidden: hidden(panel), text: document.body.innerText.length };
    };
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    out.hidden = coveredNow();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    out.pagehide = coveredNow();
    document.dispatchEvent(new Event("freeze"));
    out.freeze = coveredNow();
    return out;
  });
  const syncOk = ["hidden", "pagehide", "freeze"].every((k) => sync[k].masked && sync[k].today_hidden && sync[k].evidence_hidden);
  check("DM-04A.M7 (synthetic events) visibilitychange to hidden, pagehide and freeze each cover Today and the open evidence before the handler returns",
    ok(syncOk && sync.freeze.masked === "suspended"), { hidden: sync.hidden.masked, pagehide: sync.pagehide.masked, freeze: sync.freeze.masked, all_covered_synchronously: syncOk }, "SYNTHETIC");

  // 7. A transfer while hidden: Tampines to Jurong East. A check while hidden cannot reveal.
  const moved2 = await move("tampines", "jurong-east", "outlet_transfer");
  t("transfer committed while the page is hidden: Tampines revoked, Jurong East granted", moved2);
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await sleep(1500);
  const whileHidden = await exposure(p);
  check("DM-04A.M8 a session check answered while still hidden keeps the mask (the transfer is already applied underneath)",
    ok(moved2.status === 200 && moved2.changed && covered(whileHidden)), { transfer: moved2, ...summary(whileHidden) }, "SYNTHETIC");
  await p.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const r8 = await waitMask(p, null);
  const after8 = await todayText(p);
  const evidence8 = await p.$('[data-testid="evidence-panel"]');
  check("DM-04A.M9 visible again: revealed with Jurong East only; Tampines and its open evidence cleared",
    ok(r8 && JURONG.test(after8) && !TAMPINES.test(after8) && !evidence8), { revealed: r8, evidence_open: Boolean(evidence8) }, "SYNTHETIC");

  // 8. History restoration: a page shown from the back/forward cache starts masked and is rebuilt.
  const restored = await p.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return document.documentElement.getAttribute("data-dm-masked");
  });
  const r9 = await waitMask(p, null);
  const after9 = await todayText(p);
  check("DM-04A.M10 (synthetic) pageshow from the back/forward cache: masked at once ('restored'), revealed after a fresh check, Jurong East only",
    ok(restored === "restored" && r9 && JURONG.test(after9) && !TAMPINES.test(after9)), { masked_on_restore: restored, revealed: r9 }, "SYNTHETIC");

  // 9. The browser's own freeze and resume (Chromium page lifecycle, via the DevTools protocol).
  await p.evaluate(() => {
    window.__dmMaskLog = [];
    window.__dmLifecycle = [];
    for (const name of ["freeze", "resume"]) document.addEventListener(name, () => window.__dmLifecycle.push(name));
    new MutationObserver(() => window.__dmMaskLog.push(document.documentElement.getAttribute("data-dm-masked")))
      .observe(document.documentElement, { attributes: true, attributeFilter: ["data-dm-masked"] });
  });
  const lifecycle = { frozen: false, log: [] };
  let cdp = null;
  try {
    cdp = await ctx.newCDPSession(p);
    await cdp.send("Page.enable");
    await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
    lifecycle.frozen = true;
    await sleep(500);
    await cdp.send("Page.setWebLifecycleState", { state: "active" });
    lifecycle.frozen_ms = 500;
    lifecycle.revealed = await waitMask(p, null);
    lifecycle.log = await p.evaluate(() => window.__dmMaskLog);
    lifecycle.events = await p.evaluate(() => window.__dmLifecycle);
  } catch (error) {
    lifecycle.error = sanitise(String(error?.message ?? error)).slice(0, 200);
  } finally {
    if (cdp) {
      await cdp.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
      await cdp.detach().catch(() => {});
    }
  }
  if (lifecycle.frozen && (lifecycle.events ?? []).includes("freeze")) {
    check("DM-04A.M11 the browser's real freeze and resume: masked as suspended, revealed after the check that resume starts",
      ok(lifecycle.log[0] === "suspended" && lifecycle.log.at(-1) === null && lifecycle.revealed), lifecycle, "NEW");
  } else if (lifecycle.frozen) {
    // The locked headless shell accepts the lifecycle command but fires neither event: nothing
    // real to observe. The handler itself is proven by M7 (synthetic). Not counted as real.
    check("DM-04A.M11 the browser's real freeze and resume: this headless shell fires neither event, so there is nothing real to observe; the page was left unmasked and usable",
      ok(lifecycle.revealed === true && (lifecycle.log ?? []).length === 0), lifecycle, "N/A");
  } else {
    check("DM-04A.M11 the browser's real freeze and resume", "BLOCKED", lifecycle, "NEW");
  }

  results.timelines.privacy_mask = timeline;
  results.browser_limitations = [
    "The locked headless shell keeps every page visible (minimised, or with another tab in front), and accepts the DevTools lifecycle command without firing freeze or resume; so hidden, freeze, pagehide and back/forward-cache restoration are driven with synthetic events (labelled SYNTHETIC), and the real freeze check is N/A in this browser.",
    "An operating-system task switcher may take its snapshot at a moment the page cannot observe; the mask is applied synchronously on visibilitychange and pagehide, which is the latest point a page is told.",
    "Browsers do not fire freeze or pagehide on a crash or a forced kill; a page that is killed shows nothing on restart, because nothing is kept outside memory.",
    "While masked, the protected views stay in the DOM (display:none) so valid state survives; they are not in the layout or the accessibility tree, but a script or a devtools inspector in the same tab can still read them.",
  ];
}

async function contactSheet() {
  const files = results.screenshots.filter((f) => existsSync(join(OUT, f)));
  const card = (f) => `<figure style="margin:0;background:#fff;border:1px solid #ddd;border-radius:6px;padding:6px;width:${f.includes("-390-") ? 120 : 330}px">
<img src="data:image/png;base64,${readFileSync(join(OUT, f)).toString("base64")}" style="width:100%;display:block;border:1px solid #eee">
<figcaption style="margin-top:4px;font-size:10px">${f.replace(".png", "")}</figcaption></figure>`;
  const html = `<body style="margin:0;background:#f4f4f6;font:12px system-ui;color:#1a1a1a"><div id="s" style="padding:16px;width:1880px">
<h1 style="font-size:16px;margin:0 0 4px">Datamatic DM-04 identity journey: company sign-in (local Keycloak, TOTP) and the signed-in Today. Synthetic people and records only.</h1>
<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start">${files.map(card).join("")}</div></div></body>`;
  const page = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
  await page.route("**/*", (r) => r.abort());
  await page.setContent(html);
  await page.locator("#s").screenshot({ path: join(OUT, "contact-sheet.png") });
  await page.close();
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
    ports.web = await freePort(taken);
    taken.add(ports.web);
    ports.next = await freePort(taken);
    taken.add(ports.next);
    WEB = `https://localhost:${ports.web}`;
    const up = stack(["up", "--identity", "--web-origin", WEB, "--short-sessions"]);
    if (up.exit !== 0 || !up.value?.run) {
      check("stack up --identity: run-owned PostgreSQL, API and local issuer", "BLOCKED", { error: up.error });
      throw new Error("stack up failed");
    }
    RUN = up.value.run;
    ports.api = up.value.ports.api;
    ports.idp = up.value.ports.idp;
    IDP = `https://localhost:${ports.idp}`;
    PEOPLE = up.value.steps?.seed?.output?.people ?? {};
    results.run = { id: RUN, images: up.value.images, steps: Object.fromEntries(Object.entries(up.value.steps ?? {}).map(([k, v]) => [k, typeof v === "object" ? { exit: v.exit, seconds: v.seconds } : v])), seconds: Math.round(up.ms / 1000), issuer: up.value.identity?.issuer ? "https://localhost:<idp>/realms/datamatic" : null };
    check("stack up --identity: fresh run, migration 0002, local issuer (Keycloak, HTTPS, run-owned CA) ready, synthetic employees seeded",
      ok(Boolean(ports.idp) && Object.keys(PEOPLE).length >= 4), { run: RUN, seconds: Math.round(up.ms / 1000), issuer_ready_s: up.value.steps?.issuer_ready_s, people: Object.keys(PEOPLE) });
    const secrets = join(dirname(BWS), "dm02-runs", RUN, "secrets");
    USERS = Object.fromEntries(JSON.parse(readFileSync(join(secrets, "idp_users.json"), "utf8")).map((u) => [u.username, u]));
    for (const u of Object.values(USERS)) mark(u.password, u.totp_seed);
    mark(readFileSync(join(secrets, "oidc_client_secret"), "utf8").trim(), readFileSync(join(secrets, "identity_key"), "utf8").trim());
    const cert = readFileSync(join(secrets, "idp_tls_cert"));
    const key = readFileSync(join(secrets, "idp_tls_key"));
    CA = readFileSync(join(secrets, "idp_ca"));
    const leaf = new X509Certificate(cert);
    const spki = createHash("sha256").update(leaf.publicKey.export({ type: "spki", format: "der" })).digest("base64");
    results.tls = { leaf_subject_alt_names: leaf.subjectAltName, spki_pin_sha256: spki, trust: "run-owned CA; the browser trusts exactly this leaf by SPKI pin" };

    const w = await startWeb(ports.api);
    results.timings.web_start_ms = w.ms;
    front = await startFront(cert, key);
    owned.add(-1);
    results.front = { listening: "127.0.0.1 (https)", log: "method, path, status, duration only" };

    const pw = resolvePlaywright(WS).load();
    browser = await pw.chromium.launch({
      executablePath: expectedExe,
      args: ["--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps",
        `--ignore-certificate-errors-spki-list=${spki}`, "--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    results.browser.actual_version = browser.version();
    check("browser: the locked headless shell, fresh profile, trusting only the run's leaf certificate", ok(browser.version() === expected.browserVersion), { version: browser.version() });

    const A = await signInChecks();
    await failedSignIns();
    const ADM = await admin();
    await transfer(A, ADM);
    const audit = stack(["audit"]);
    const grantEvents = (audit.value?.records ?? []).filter((r) => r.action === "access.grant.revoke" || r.action === "access.grant.add");
    results.audit = (audit.value?.records ?? []).slice(-40);
    check("04-F.3 the transfer's audit record: actor, scope, action, reason, result, UTC time and correlation ID (metadata only)",
      ok(["access.grant.revoke", "access.grant.add"].every((name) => grantEvents.some((r) => r.action === name)) && grantEvents.some((r) => r.result === "changed" && r.reason === "outlet_transfer" && r.has_actor && r.correlation_id && r.occurred_at)),
      grantEvents.slice(-2));
    const fresh = await freshAndPool();
    await rotation(fresh.ctx, fresh.p);
    const B = await outletSwitch();
    const bIdleSince = Date.now();
    await poolCheck(fresh.aCookie, B.bCookie);
    await privacyMask(ADM, fresh);
    await removalAndDisable(ADM, fresh, A);
    const audit2 = stack(["audit"]);
    results.audit = (audit2.value?.records ?? []).slice(-60);
    check("audit: sign-in refusals, grant changes and the disablement recorded with result and reason; no names, contacts or credentials in the record",
      ok((audit2.value?.records ?? []).some((r) => r.action === "auth.sign_in" && r.result === "denied" && r.reason === "mfa_required")
        && (audit2.value?.records ?? []).some((r) => r.action === "access.employee.status" && r.result === "changed" && r.reason === "left_company")),
      { records: audit2.value?.count, actions: [...new Set((audit2.value?.records ?? []).map((r) => `${r.action}:${r.result}`))] });
    await logout(ADM);
    await idleExpiry(B, bIdleSince);
    await outages(CA);
    await redaction();
    await contactSheet();
    check("browser: pages requested nothing beyond the web origin and the local issuer", ok(traffic.blocked.length === 0), { destinations: traffic.destinations, blocked: traffic.blocked });
  } catch (error) {
    check("runner completed", "FAIL", { error: sanitise(error?.message ?? String(error)).slice(0, 2000) });
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (front) { front.closeAllConnections?.(); await new Promise((r) => front.close(() => r())); front = null; }
    owned.delete(-1);
    for (const pid of owned) if (pid > 0) killTree(pid);
    owned.clear();
    if (RUN) {
      const down = stack(["down"]);
      results.teardown = { left: down.value?.left, credentials: down.value?.credentials ? "removed" : down.value?.credentials };
      const left = down.value?.left ?? {};
      check("cleanup: this run's containers, networks, volumes and generated credentials removed", ok(down.exit === 0 && left.container === 0 && left.network === 0 && left.volume === 0), { left });
    }
    await sleep(1000);
    const released = await Promise.all(Object.values(ports).map((p) => portIsFree(p)));
    check("cleanup: the web server and HTTPS front stopped; every test-owned port released", ok(released.every(Boolean)), ports);
    const attempts = readAttempts(join(OUT, "web-attempts.jsonl"));
    const kinds = {};
    for (const e of attempts) if (e.kind !== "loaded") kinds[`${e.kind}:${e.target}:${e.port === ports.api ? "api-port" : e.port}:${e.verdict}`] = (kinds[`${e.kind}:${e.target}:${e.port === ports.api ? "api-port" : e.port}:${e.verdict}`] || 0) + 1;
    check("traffic: the web server connected only to the run's API port", ok(attempts.some((e) => e.kind === "loaded") && Object.keys(kinds).every((k) => k === "connect:loopback:api-port:allowed")), kinds);
    results.stack_commands = stackLog;
    results.elapsed_ms = Date.now() - T0;
    for (const f of readdirSync(OUT).filter((n) => /\.(log|jsonl)$/.test(n))) writeFileSync(join(OUT, f), sanitise(readFileSync(join(OUT, f), "utf8")));
    results.finished = new Date().toISOString();
    check("runner: no stray asynchronous error (route handlers, listeners)", ok(stray.length === 0), stray.map((m) => sanitise(m)));
    check("browser: no uncaught exception in any web-app page", ok(pageErrors.length === 0), [...new Set(pageErrors)].slice(0, 10));
    // DM-05: N/A, skipped and blocked checks are listed but never counted as passed.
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
