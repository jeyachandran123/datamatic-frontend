#!/usr/bin/env node
// DM-02 data-mode smoke test: the real production build of this web app (readiness mode)
// in front of the real containerised API, PostgreSQL 18 + pgvector, Prometheus and Grafana,
// started as one run-owned Compose project by the backend's `stack` commands. Nothing is
// mocked. Run it through `node scripts/datamatic.mjs data-smoke --backend-root DIR`.
//
// Drills: healthy -> database stopped -> database restarted (same API process, new request
// ID, no page reload) at 1440 and 390 px in fresh browsers; Prometheus and Grafana stopped
// and restarted (API and browser unaffected, fresh samples after); the API stopped (the
// original safe outage state). Evidence goes outside source. Exit: 0 PASS, 1 FAIL,
// 3 BLOCKED, 2 setup error.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { expectedBrowser, installedRevisions, resolvePlaywright, shellExecutable, defaultBrowsersDir } from "./browser.mjs";
import { freePort, isWindows, killTree, portIsFree, sanitise, sleep, waitFor } from "./processes.mjs";

const REACHABLE = "Datamatic's service is reachable.";
const UNREACHABLE = "Datamatic's service can't be reached right now.";
const RECOVERED = "Datamatic's service is reachable again.";
const ID = /^[0-9a-f]{32}$/;
const INTERNAL = /postgres|database|schema|vector|pool|sqlalchemy|psycopg|timeout|prometheus|grafana|metrics|9464|172\.\d+|10\.\d+\.\d+/i;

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
const OUT = resolve(opts.out ?? join(dirname(WS), "evidence", `data-smoke-${new Date().toISOString().replace(/[:.]/g, "-")}`));
const PY = join(BWS, ".venv", isWindows ? "Scripts" : "bin", isWindows ? "python.exe" : "python");

const results = {
  runner: "scripts/smoke/data-smoke.mjs", started: new Date().toISOString(), node: process.version,
  platform: `${process.platform}-${process.arch}`, checks: [], widths: {}, timelines: {}, queries: {}, grafana: {}, timings: {},
};
const T0 = Date.now();
const check = (id, status, detail, label = "REAL") => {
  results.checks.push({ id, label, status, ...(detail === undefined ? {} : { detail }) });
  console.log(`${status.padEnd(7)} [${label}] ${id}${detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 300)}`);
};

// ---------- the backend's stack commands ----------
const baseEnv = () => {
  const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA",
    "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "PATH", "PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
};
let RUN = null;
const stackLog = [];
function stack(args, { json = true, timeout = 600000 } = {}) {
  const t = Date.now();
  const full = [...args.slice(0, 1), ...(RUN && !["up", "preflight", "image", "inspect-image"].includes(args[0]) ? ["--run", RUN] : []), ...args.slice(1)];
  const r = spawnSync(PY, ["-I", join(BE, "scripts", "datamatic.py"), "--workspace", BWS, "stack", ...full], {
    cwd: BE, env: baseEnv(), encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  const ms = Date.now() - t;
  stackLog.push({ at_ms: t - T0, command: `stack ${full.map((a) => (a.length > 60 ? a.slice(0, 57) + "..." : a)).join(" ")}`, exit: r.status, ms });
  if (!json) return { exit: r.status, text: r.stdout ?? "", ms };
  const out = r.stdout ?? "";
  // The stack prints one pretty-printed JSON object last; it starts on a line of its own.
  const start = out.search(/^\{\s*$/m);
  let value = null;
  try { value = start >= 0 ? JSON.parse(out.slice(start)) : null; } catch { value = null; }
  return { exit: r.status, value, ms, error: r.status === 0 ? null : sanitise((r.stderr || out).slice(-600)) };
}
const prom = (expr) => {
  const r = stack(["prom-query", expr]);
  results.queries[expr] = results.queries[expr] ?? [];
  const value = r.value?.data?.result ?? null;
  results.queries[expr].push({ at_ms: Date.now() - T0, status: r.value?.status ?? "no_answer", result: value });
  return value;
};
const scalar = (expr) => {
  const v = prom(expr);
  return v && v.length ? Number(v[0].value[1]) : null;
};
const apiStatus = () => stack(["status"]).value?.services?.api ?? null;
const apiLogLines = () => stack(["logs", "api"], { json: false }).text.split(/\r?\n/).filter((l) => l.startsWith("{"))
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// ---------- the web app (production build, readiness mode) ----------
const owned = new Set();
const ports = {};
async function startWeb(apiPort) {
  const log = join(OUT, "web-run.log");
  const guard = join(OUT, "web-attempts.jsonl");
  writeFileSync(guard, "");
  const fd = openSync(log, "w");
  const t0 = Date.now();
  const child = spawn(process.execPath, [join(FE, "scripts", "datamatic.mjs"), "--workspace", WS, "start", "--port", String(ports.web)], {
    cwd: FE,
    env: { ...baseEnv(), DATAMATIC_BACKEND_URL: `http://127.0.0.1:${apiPort}`, DATAMATIC_HEALTH_CHECK: "ready", DATAMATIC_GUARD_LOG: guard },
    stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows,
  });
  owned.add(child.pid);
  await waitFor(() => /Ready in/.test(readFileSync(log, "utf8")), 120000, "web startup");
  return { pid: child.pid, ms: Date.now() - t0, guard, log };
}
async function get(url, init = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { cache: "no-store", ...init, signal: AbortSignal.timeout(8000) });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch { body = "(not json)"; }
    return { status: r.status, body, text, id: r.headers.get("x-request-id"), ms: Date.now() - t0 };
  } catch (error) {
    return { status: null, body: null, text: "", id: null, ms: Date.now() - t0, error: error?.name ?? "error" };
  }
}
const web = (path) => get(`http://127.0.0.1:${ports.web}${path}`);
const api = (path, init) => get(`http://127.0.0.1:${ports.api}${path}`, init);

// ---------- browser ----------
const VIEWPORTS = {
  1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const browserTraffic = { destinations: {}, blocked: [] };
async function newContext(browser, vp, origin, traffic = browserTraffic) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], colorScheme: "dark", serviceWorkers: "block" });
  await ctx.addInitScript(() => {
    window.__dmStatus = [];
    new MutationObserver(() => {
      const el = document.getElementById("connection-status");
      const t = el && el.textContent.trim();
      if (t && window.__dmStatus[window.__dmStatus.length - 1] !== t) window.__dmStatus.push(t);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await ctx.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const key = `${url.origin === origin ? "origin" : "other"}${url.pathname.startsWith("/_next/") || url.pathname.startsWith("/public/") ? "/static/*" : url.pathname}`;
    traffic.destinations[key] = (traffic.destinations[key] || 0) + 1;
    if (url.origin !== origin) { traffic.blocked.push(url.host.replace(/\d+$/, "<port>")); return route.abort("blockedbyclient"); }
    return route.continue();
  });
  return ctx;
}
const focusState = (p) => p.evaluate(() => {
  const el = document.activeElement; const cs = getComputedStyle(el);
  return { name: el.tagName === "BODY" ? "(page body)" : el.textContent.trim().slice(0, 40), outline: `${cs.outlineStyle} ${cs.outlineWidth}` };
});
const visibleFocus = (f) => /solid|auto/.test(f.outline) && !/ 0px$/.test(f.outline);

async function checkConnection(p, how) {
  await p.evaluate(() => { window.__dmStatus = []; });
  const t0 = Date.now();
  const response = p.waitForResponse((r) => new URL(r.url()).pathname === "/api/health/ready", { timeout: 20000 });
  let focusBefore = null;
  if (how === "click") await p.getByRole("button", { name: "Check connection" }).click();
  else if (how === "triple") {
    // Three activations in one task: the first starts a check, the repeats must be ignored.
    await p.evaluate(() => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Check connection");
      b.click(); b.click(); b.click();
    });
  } else {
    await p.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
    for (let i = 0; i < 30; i++) {
      if ((await focusState(p)).name === "Check connection") break;
      await p.keyboard.press("Tab");
    }
    focusBefore = await focusState(p);
    await p.keyboard.press(how === "enter" ? "Enter" : "Space");
  }
  const r = await response;
  await p.waitForFunction(() => { const t = document.getElementById("connection-status")?.textContent ?? ""; return t && !/Checking/.test(t); }, null, { timeout: 20000 });
  const ms = Date.now() - t0;
  let body = null; try { body = await r.json(); } catch { body = "(not json)"; }
  return {
    how, ms, status: r.status(), body, id: r.headers()["x-request-id"] ?? null,
    text: (await p.textContent("#connection-status")).trim(),
    state: await p.getAttribute("#connection-status", "data-state"),
    role: await p.getAttribute("#connection-status", "role"), live: await p.getAttribute("#connection-status", "aria-live"),
    seen: await p.evaluate(() => window.__dmStatus),
    focus: focusBefore ? { before: focusBefore, after: await focusState(p) } : null,
  };
}

async function waitUntil(label, probe, timeoutMs, intervalMs = 500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await probe()) return Date.now() - t0;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ---------- Grafana ----------
let grafanaPassword = null;
const grafanaOrigin = () => `http://127.0.0.1:${ports.grafana}`;
const basic = () => `Basic ${Buffer.from(`dm-admin:${grafanaPassword}`).toString("base64")}`;
async function grafanaShot(browser, name) {
  const traffic = { destinations: {}, blocked: [] };
  const ctx = await newContext(browser, 1440, grafanaOrigin(), traffic);
  // Tall enough for every panel: Grafana renders charts only for panels in view.
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1440, height: 1100 });
  try {
    const login = await ctx.request.post(`${grafanaOrigin()}/login`, { data: { user: "dm-admin", password: grafanaPassword } });
    await p.goto(`${grafanaOrigin()}/d/datamatic-api-overview/?orgId=1&from=now-10m&to=now&refresh=5s&kiosk`, { waitUntil: "networkidle", timeout: 60000 });
    // Charts draw lazily (several seconds in a headless browser): wait for all four.
    const charts = await p.waitForFunction(() => document.querySelectorAll(".uplot canvas").length >= 4, null, { timeout: 45000 })
      .then(() => p.evaluate(() => document.querySelectorAll(".uplot canvas").length)).catch(() => 0);
    await sleep(1500);
    await p.screenshot({ path: join(OUT, `grafana-${name}.png`) });
    const text = await p.evaluate(() => document.body.innerText);
    return { login: login.status(), text, charts, blocked: [...new Set(traffic.blocked)] };
  } finally {
    await ctx.close();
  }
}
async function grafanaQuery(expr) {
  const r = await fetch(`${grafanaOrigin()}/api/ds/query`, {
    method: "POST", headers: { Authorization: basic(), "Content-Type": "application/json" },
    body: JSON.stringify({ from: "now-5m", to: "now", queries: [{ refId: "A", datasource: { uid: "datamatic-prometheus" }, expr, instant: true }] }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await r.json().catch(() => null);
  const frame = body?.results?.A?.frames?.[0];
  const values = frame?.data?.values;
  return { status: r.status, value: values && values.length > 1 ? values[1][0] : null };
}

// ---------- one width: healthy -> database stopped -> database restarted ----------
async function widthCycle(browser, vp, keys) {
  const origin = `http://127.0.0.1:${ports.web}`;
  const ctx = await newContext(browser, vp, origin);
  const p = await ctx.newPage();
  let documentLoads = 0;
  p.on("request", (r) => { if (r.resourceType() === "document" && r.frame() === p.mainFrame()) documentLoads += 1; });
  const readyRequests = [];
  p.on("request", (r) => { if (new URL(r.url()).pathname === "/api/health/ready") readyRequests.push(Date.now()); });
  const row = { width: vp };
  const timeline = [];
  const mark = (event, detail) => timeline.push({ t_ms: Date.now() - drill0, event, ...(detail ? { detail } : {}) });
  let drill0 = Date.now();
  try {
    const res = await p.goto(`${origin}/login`, { waitUntil: "networkidle" });
    await p.screenshot({ path: join(OUT, `signin-${vp}.png`) });
    const marker = await p.evaluate(() => (window.__dm02 = Math.random().toString(36).slice(2)));
    check(`${vp}px: sign-in page from the production build (fresh browser context)`, res.status() === 200 ? "PASS" : "FAIL", res.status());

    const before = apiStatus();
    const healthy = await checkConnection(p, keys[0]);
    await p.screenshot({ path: join(OUT, `healthy-${vp}.png`) });
    check(`${vp}px: healthy: ready 200 through the same-origin route`,
      healthy.status === 200 && healthy.text === REACHABLE && healthy.body?.status === "ready" && ID.test(healthy.id ?? "") ? "PASS" : "FAIL",
      { status: healthy.status, ms: healthy.ms, text: healthy.text, id: healthy.id });
    await sleep(500);
    check(`${vp}px: three activations while checking send one request (duplicate protection)`, readyRequests.length === 1 ? "PASS" : "FAIL", { ready_requests: readyRequests.length });

    // ---- stop only the test database ----
    drill0 = Date.now();
    mark("database stop issued");
    const stopped = stack(["stop", "postgres"]);
    mark("database stopped", { exit: stopped.exit, ms: stopped.ms });
    const live = await web("/api/health/live");
    mark("live via web", { status: live.status, ms: live.ms });
    const readyDown = await web("/api/health/ready");
    mark("ready via web", { status: readyDown.status, code: readyDown.body?.code, ms: readyDown.ms });
    const down = await checkConnection(p, "click");
    mark("browser shows unavailable", { status: down.status, text: down.text, ms: down.ms });
    await p.screenshot({ path: join(OUT, `db-down-${vp}.png`) });
    check(`${vp}px: database stopped: live 200, ready 503 (typed, bounded, no internal detail)`,
      live.status === 200 && readyDown.status === 503 && readyDown.body?.code === "not_ready" && readyDown.ms < 4500
        && !INTERNAL.test(readyDown.text) && ID.test(readyDown.id ?? "") ? "PASS" : "FAIL",
      { live: live.status, ready: readyDown.status, code: readyDown.body?.code, ready_ms: readyDown.ms });
    check(`${vp}px: database stopped: the browser says only that the service can't be reached, accessibly`,
      down.status === 503 && down.text === UNREACHABLE && down.state === "unreachable" && down.role === "status" && down.live === "polite"
        && !down.seen.includes(REACHABLE) && !INTERNAL.test(down.seen.join(" ")) ? "PASS" : "FAIL",
      { status: down.status, text: down.text, seen: down.seen, ms: down.ms });
    let promMs = null;
    try {
      promMs = await waitUntil("Prometheus to see the database as not ready",
        () => scalar("datamatic_database_ready") === 0 && scalar("datamatic_database_readiness_state{state='not_ready'}") === 1, 40000, 1500);
      mark("Prometheus: datamatic_database_ready == 0");
    } catch { promMs = null; }
    const upDuring = scalar("up{job='datamatic-api'}");
    check(`${vp}px: monitoring shows the outage (database not ready while the API target stays up)`,
      promMs !== null && upDuring === 1 ? "PASS" : "FAIL", { seen_after_ms: promMs, api_target_up: upDuring });
    if (vp === 1440) {
      const g = await grafanaShot(browser, "db-down");
      results.grafana.db_down = { login: g.login, shows_not_ready: /Not ready/.test(g.text), charts: g.charts, blocked: g.blocked };
      check("1440px: Grafana shows the database as Not ready during the outage (four charts drawn)", g.login === 200 && /Not ready/.test(g.text) && g.charts >= 4 ? "PASS" : "FAIL", results.grafana.db_down);
      mark("Grafana dashboard captured during the outage");
    }

    // ---- restart the database ----
    mark("database start issued");
    const started = stack(["start", "postgres"]);
    mark("database started (container)", { exit: started.exit, ms: started.ms });
    const readyMs = await waitUntil("ready 200 again", async () => (await api("/health/ready")).status === 200, 60000, 500);
    mark("ready 200 again (direct)", { waited_ms: readyMs });
    const back = await checkConnection(p, keys[1]);
    mark("browser shows recovered", { status: back.status, text: back.text, ms: back.ms });
    await p.screenshot({ path: join(OUT, `recovered-${vp}.png`) });
    const after = apiStatus();
    const same = (await p.evaluate(() => window.__dm02)) === marker;
    check(`${vp}px: recovered: ready 200, same API process, fresh request ID, no reload`,
      back.status === 200 && back.text === RECOVERED && back.state === "recovered" && ID.test(back.id ?? "") && back.id !== healthy.id && back.id !== down.id
        && before && after && before.id === after.id && before.pid === after.pid && before.started_at === after.started_at && after.restart_count === 0
        && same && documentLoads === 1 ? "PASS" : "FAIL",
      { id: back.id, previous: [healthy.id, down.id], api_container: after?.id, api_pid_same: before?.pid === after?.pid,
        api_started_at_same: before?.started_at === after?.started_at, document_loads: documentLoads, same_document: same });
    const f = back.focus;
    check(`${vp}px: keyboard (${keys[1]}) activates it, focus visible before and kept after`,
      f && f.before.name === "Check connection" && visibleFocus(f.before) && f.after.name === "Check connection" ? "PASS" : "FAIL", f);
    const lines = apiLogLines();
    const logged = (id) => lines.find((l) => l.event === "request" && l.request_id === id);
    check(`${vp}px: every browser request ID is in the API's access log with its trace`,
      [healthy, down, back].every((c) => logged(c.id)?.route === "/health/ready" && /^[0-9a-f]{32}$/.test(logged(c.id)?.trace_id ?? "")) ? "PASS" : "FAIL",
      [healthy, down, back].map((c) => ({ id: c.id, status: logged(c.id)?.status ?? null })));
    Object.assign(row, {
      healthy_ms: healthy.ms, db_down_ms: down.ms, recovered_ms: back.ms, ready_wait_after_restart_ms: readyMs,
      ids: [healthy.id, down.id, back.id], api_same_process: before?.pid === after?.pid, document_loads: documentLoads,
      focus_kept: Boolean(f && f.after.name === "Check connection"),
    });
  } finally {
    results.widths[vp] = row;
    results.timelines[`database-${vp}`] = timeline;
    await ctx.close();
  }
}

// ---------- monitoring stopped and restarted; then the API stopped ----------
async function monitoringAndApiDrills(browser) {
  const origin = `http://127.0.0.1:${ports.web}`;
  const ctx = await newContext(browser, 1440, origin);
  const p = await ctx.newPage();
  const timeline = [];
  const drill0 = Date.now();
  const mark = (event, detail) => timeline.push({ t_ms: Date.now() - drill0, event, ...(detail ? { detail } : {}) });
  try {
    await p.goto(`${origin}/login`, { waitUntil: "networkidle" });
    mark("monitoring stop issued");
    const s = stack(["stop", "prometheus", "grafana"]);
    mark("prometheus and grafana stopped", { exit: s.exit, ms: s.ms });
    const live = await web("/api/health/live");
    const ready = await web("/api/health/ready");
    const c = await checkConnection(p, "click");
    await p.screenshot({ path: join(OUT, "monitoring-off-1440.png") });
    mark("API and browser checked with monitoring off", { live: live.status, ready: ready.status, browser: c.status });
    const g = await get(`${grafanaOrigin()}/api/health`);
    check("monitoring stopped: API liveness, readiness and the browser still succeed",
      s.exit === 0 && live.status === 200 && ready.status === 200 && c.status === 200 && c.text === REACHABLE && g.status === null ? "PASS" : "FAIL",
      { live: live.status, ready: ready.status, browser: c.text, grafana_reachable: g.status !== null });

    const restartAt = Date.now() / 1000;
    mark("monitoring start issued");
    const st = stack(["start", "prometheus", "grafana"]);
    mark("prometheus and grafana started", { exit: st.exit, ms: st.ms });
    for (let i = 0; i < 10; i++) await api("/health/live");
    const fresh = await waitUntil("a fresh scrape after the restart", () => {
      const t = scalar("timestamp(up{job='datamatic-api'})");
      return t !== null && t > restartAt && scalar("up{job='datamatic-api'}") === 1;
    }, 60000, 2000);
    mark("Prometheus: fresh sample of up == 1", { waited_ms: fresh });
    const grafanaUp = await waitUntil("Grafana health", async () => (await get(`${grafanaOrigin()}/api/health`)).status === 200, 90000, 1000);
    mark("Grafana healthy again", { waited_ms: grafanaUp });
    check("monitoring restarted: fresh samples and Grafana healthy", st.exit === 0 ? "PASS" : "FAIL", { fresh_sample_after_ms: fresh, grafana_after_ms: grafanaUp });

    // The API stopped: the original safe outage state.
    mark("API stop issued");
    const a = stack(["stop", "api"]);
    mark("API stopped", { exit: a.exit, ms: a.ms });
    const down = await checkConnection(p, "enter");
    await p.screenshot({ path: join(OUT, "api-down-1440.png") });
    mark("browser shows the outage", { status: down.status, code: down.body?.code });
    check("API stopped: the original safe outage state (503 upstream_unavailable, no request ID)",
      down.status === 503 && down.body?.code === "upstream_unavailable" && down.id === null && down.text === UNREACHABLE
        && !down.seen.includes(REACHABLE) && down.ms < 5000 && down.focus?.after?.name === "Check connection" ? "PASS" : "FAIL",
      { status: down.status, code: down.body?.code, ms: down.ms, text: down.text });
    let targetDown = null;
    try {
      targetDown = await waitUntil("Prometheus to see the API target down", () => scalar("up{job='datamatic-api'}") === 0, 40000, 2000);
      mark("Prometheus: up == 0 for the API target");
    } catch { targetDown = null; }
    check("monitoring shows the API target down (missing telemetry, not a healthy zero)", targetDown !== null ? "PASS" : "FAIL", { seen_after_ms: targetDown });
    const as = stack(["start", "api"]);
    const backMs = await waitUntil("the API ready again", async () => (await api("/health/ready")).status === 200, 60000, 500);
    const back = await checkConnection(p, "click");
    mark("API restarted; browser recovered", { ms: backMs, text: back.text });
    check("API restarted: the same page recovers without a reload", as.exit === 0 && back.status === 200 && back.text === RECOVERED ? "PASS" : "FAIL", { ready_after_ms: backMs });
  } finally {
    results.timelines.monitoring_and_api = timeline;
    await ctx.close();
  }
}

// ---------- traffic, metrics boundary, markers ----------
async function trafficAndBoundaries() {
  const t0 = Date.now();
  let n = 0;
  for (let i = 0; i < 40; i++) {
    for (const path of ["/health/live", "/health/ready", "/api/v1/admin/health", `/not-a-route/${i}`]) { await api(path); n += 1; }
    await web("/api/health/ready"); n += 1;
  }
  results.timings.traffic = { requests: n, ms: Date.now() - t0 };
  const boundary = {
    api_metrics: (await api("/metrics")).status,
    web_metrics: (await web("/metrics")).status,
    web_proxy_metrics: (await web("/api/backend/metrics")).status,
    web_proxy_up_metrics: (await web("/api/backend/..%2F..%2Fmetrics")).status,
  };
  check("metrics are not served by the API's public port, the web app or its proxy", Object.values(boundary).every((s) => s === 404) ? "PASS" : "FAIL", boundary);

  // Synthetic markers in paths, queries, headers and bodies.
  const marker = `dm02mark${randomBytes(6).toString("hex")}`;
  const credential = `dm02cred${randomBytes(6).toString("hex")}`;
  await api(`/not-a-route/${marker}`);
  await api(`/health/live?token=${marker}`);
  await api("/health/ready", { headers: { "x-request-id": marker, Authorization: `Bearer ${credential}`, Cookie: `session=${credential}` } });
  await api("/api/v1/admin/health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ marker, password: credential }) });
  await web(`/api/health/ready?${marker}`);
  await web(`/api/backend/${marker}`);
  await sleep(7000);
  const logs = stack(["logs", "api"], { json: false }).text;
  const series = JSON.stringify(prom("group by (__name__, method, route, status_class, state, outcome) ({job='datamatic-api'})"));
  const webLog = readFileSync(join(OUT, "web-run.log"), "utf8");
  const found = { api_log: [marker, credential].filter((m) => logs.includes(m)), metric_labels: [marker, credential].filter((m) => series.includes(m)), web_log: [marker, credential].filter((m) => webLog.includes(m)) };
  check("synthetic markers in paths, queries, headers and bodies reach no log or metric label", Object.values(found).every((v) => v.length === 0) ? "PASS" : "FAIL", found);
  const routes = prom("count by (route) (datamatic_http_requests_total)")?.map((r) => r.metric.route).sort() ?? [];
  check("request metrics use only route templates and the fixed unmatched label", JSON.stringify(routes) === JSON.stringify(["/api/v1/admin/health", "/health/live", "/health/ready", "unmatched"]) ? "PASS" : "FAIL", routes);
  const keys = [...new Set(logs.split(/\r?\n/).filter((l) => l.startsWith("{")).flatMap((l) => { try { return Object.keys(JSON.parse(l)); } catch { return []; } }))].sort();
  const allowed = ["duration_ms", "event", "level", "logger", "message", "method", "outcome", "request_id", "route", "source", "span_id", "status", "trace_id"];
  check("API logs carry only sanitised structured fields", keys.every((k) => allowed.includes(k)) ? "PASS" : "FAIL", keys);
}

async function prometheusAndGrafana(browser) {
  for (let i = 0; i < 30; i++) for (const path of ["/health/live", "/health/ready", "/api/v1/admin/health"]) await api(path);
  await sleep(12000); // two scrapes
  const q = {
    target_up: scalar("up{job='datamatic-api'}"),
    request_rate: scalar("sum(rate(datamatic_http_requests_total[1m]))"),
    p95_seconds: scalar("histogram_quantile(0.95, sum by (le) (rate(datamatic_http_request_duration_seconds_bucket[1m])))"),
    rate_5xx: scalar("sum(rate(datamatic_http_requests_total{status_class='5xx'}[1m])) or vector(0)"),
    in_flight: scalar("datamatic_http_requests_in_flight"),
    database_ready: scalar("datamatic_database_ready"),
    readiness_age_seconds: scalar("datamatic_database_readiness_age_seconds"),
    scrape_counted_as_requests: scalar("sum(datamatic_http_requests_total{route=~'/metrics.*'}) or vector(0)"),
  };
  results.prometheus_snapshot = q;
  check("Prometheus: target up, traffic, p95, 5xx, in-flight and readiness all answer",
    q.target_up === 1 && q.request_rate > 0 && q.p95_seconds > 0 && q.rate_5xx !== null && q.in_flight !== null && q.database_ready === 1
      && q.readiness_age_seconds !== null && q.readiness_age_seconds < 30 && q.scrape_counted_as_requests === 0 ? "PASS" : "FAIL", q);

  const health = await get(`${grafanaOrigin()}/api/health`);
  const anon = await get(`${grafanaOrigin()}/api/dashboards/uid/datamatic-api-overview`);
  const anonSearch = await get(`${grafanaOrigin()}/api/search`);
  const authed = await get(`${grafanaOrigin()}/api/dashboards/uid/datamatic-api-overview`, { headers: { Authorization: basic() } });
  const ds = await get(`${grafanaOrigin()}/api/datasources/uid/datamatic-prometheus/health`, { headers: { Authorization: basic() } });
  const wrong = await get(`${grafanaOrigin()}/api/dashboards/uid/datamatic-api-overview`, { headers: { Authorization: `Basic ${Buffer.from("dm-admin:wrong-password").toString("base64")}` } });
  const titles = authed.body?.dashboard?.panels?.map((p) => p.title) ?? [];
  results.grafana.api = { health: health.status, anonymous_dashboard: anon.status, anonymous_search: anonSearch.status, wrong_password: wrong.status, dashboard: authed.status, provisioned: authed.body?.meta?.provisioned ?? null, panels: titles, datasource_health: ds.body?.status ?? ds.status };
  check("Grafana requires a login (anonymous and wrong-password requests refused)", anon.status === 401 && anonSearch.status === 401 && wrong.status === 401 ? "PASS" : "FAIL", { anonymous: anon.status, search: anonSearch.status, wrong_password: wrong.status });
  check("Grafana: provisioned dashboard and a healthy Prometheus data source", authed.status === 200 && authed.body?.meta?.provisioned === true && ds.body?.status === "OK" ? "PASS" : "FAIL", results.grafana.api);
  const gq = {};
  for (const [k, expr] of Object.entries({ target_up: "up{job=\"datamatic-api\"}", database_ready: "datamatic_database_ready", in_flight: "datamatic_http_requests_in_flight" })) gq[k] = await grafanaQuery(expr);
  results.grafana.queries = gq;
  check("Grafana answers queries through its data source", gq.target_up.value === 1 && gq.database_ready.value === 1 ? "PASS" : "FAIL", gq);
  const shot = await grafanaShot(browser, "healthy");
  results.grafana.healthy = { login: shot.login, charts: shot.charts, blocked: shot.blocked, has_panels: ["API target", "Request rate", "p95 latency", "5xx rate", "In-flight requests", "Database readiness"].map((t) => [t, shot.text.includes(t)]) };
  check("Grafana dashboard rendered after login: six stat panels and four drawn charts (screenshot)", shot.login === 200 && shot.charts >= 4 && /Ready/.test(shot.text) && results.grafana.healthy.has_panels.every(([, v]) => v) ? "PASS" : "FAIL", results.grafana.healthy);
}

function readAttempts(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

async function contactSheet(browser) {
  const shots = [
    ...[1440, 390].flatMap((w) => ["signin", "healthy", "db-down", "recovered"].map((s) => ({ file: `${s}-${w}.png`, w, s }))),
    { file: "monitoring-off-1440.png", w: 1440, s: "monitoring stopped" }, { file: "api-down-1440.png", w: 1440, s: "API stopped" },
    { file: "grafana-healthy.png", w: 1440, s: "Grafana · healthy" }, { file: "grafana-db-down.png", w: 1440, s: "Grafana · database stopped" },
  ].filter((x) => existsSync(join(OUT, x.file)));
  const card = (x) => `<figure style="margin:0;background:#fff;border:1px solid #ddd;border-radius:6px;padding:8px;width:${x.w === 390 ? 170 : 470}px">
<img src="data:image/png;base64,${readFileSync(join(OUT, x.file)).toString("base64")}" style="width:100%;display:block;border:1px solid #eee">
<figcaption style="margin-top:6px"><span style="background:#1f8f4e;color:#fff;border-radius:3px;padding:1px 5px;font-weight:600;font-size:11px">REAL</span> ${x.w} px · ${x.s}</figcaption></figure>`;
  const html = `<body style="margin:0;background:#f4f4f6;font:13px system-ui;color:#1a1a1a"><div id="s" style="padding:20px;width:1560px">
<h1 style="font-size:18px;margin:0 0 4px">Datamatic data-mode smoke test · production build → same-origin readiness route → containerised API → PostgreSQL 18 + pgvector</h1>
<p style="margin:0 0 16px;color:#555">Everything real and run-owned (loopback only). Database stopped and restarted with the same API process and no page reload; monitoring stopped and restarted; API stopped. Browser: ${results.browser.name} r${results.browser.revision}, Chrome ${results.browser.actual_version}.</p>
<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start">${shots.map(card).join("")}</div></div></body>`;
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.route("**/*", (r) => r.abort());
  await page.setContent(html);
  await page.locator("#s").screenshot({ path: join(OUT, "contact-sheet.png") });
  await page.close();
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const [what, path] of [["backend launcher", join(BE, "scripts", "datamatic.py")], ["backend workspace Python", PY], ["production build", join(WS, ".next", "BUILD_ID")]]) {
    if (!existsSync(path)) { console.error(`missing ${what}`); return 2; }
  }
  results.roots = { frontend: sanitise(FE), workspace: sanitise(WS), backend: sanitise(BE), backend_workspace: sanitise(BWS), out: sanitise(OUT) };
  const expected = expectedBrowser(WS);
  const expectedExe = shellExecutable(BROWSERS, expected.revision);
  results.browser = { ...expected, browsers_dir: sanitise(BROWSERS), installed_revisions: installedRevisions(BROWSERS) };
  if (!existsSync(expectedExe)) {
    check("browser: the locked revision in the project-local cache", "BLOCKED", { setup: "node scripts/datamatic.mjs browser" });
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    return 3;
  }
  const pre = stack(["preflight"]);
  const local = ["local npipe", "local unix socket"].includes(pre.value?.endpoint);
  check("Docker: verified local engine, pinned images present", pre.exit === 0 && local && pre.value?.images_missing?.length === 0 ? "PASS" : (pre.exit === 0 ? "FAIL" : "BLOCKED"), pre.value ?? pre.error);
  if (pre.exit !== 0) {
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    return 3;
  }

  let browser = null;
  try {
    const up = stack(["up", "--observability"]);
    if (up.exit !== 0 || !up.value?.run) throw new Error(`stack up failed: ${up.error ?? "no run"}`);
    RUN = up.value.run;
    results.run = { id: RUN, images: up.value.images, steps: up.value.steps, ms: up.ms };
    ports.api = up.value.ports.api;
    ports.grafana = up.value.ports.grafana;
    check("stack up: fresh run-owned project, bootstrap and migration, API live and ready, first scrape", "PASS", { run: RUN, seconds: Math.round(up.ms / 1000) });
    grafanaPassword = readFileSync(join(dirname(BWS), "dm02-runs", RUN, "secrets", "grafana_admin_password"), "utf8").trim();
    ports.web = await freePort(new Set([ports.api, ports.grafana]));
    const w = await startWeb(ports.api);
    results.timings.web_start_ms = w.ms;
    const node = { live: await web("/api/health/live"), ready: await web("/api/health/ready") };
    check("node client: readiness mode serves live 200 and ready 200 with API request IDs",
      node.live.status === 200 && node.ready.status === 200 && node.ready.body?.status === "ready" && ID.test(node.ready.id ?? "") ? "PASS" : "FAIL",
      { live: node.live.status, ready: node.ready.status, ready_ms: node.ready.ms });

    await trafficAndBoundaries();
    const pw = resolvePlaywright(WS).load();
    browser = await pw.chromium.launch({
      executablePath: expectedExe,
      args: ["--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    results.browser.actual_version = browser.version();
    check("browser: the launched build is the expected version", browser.version() === expected.browserVersion ? "PASS" : "FAIL", { expected: expected.browserVersion, actual: browser.version() });
    await widthCycle(browser, 1440, ["triple", "enter"]);
    await widthCycle(browser, 390, ["triple", "space"]);
    await monitoringAndApiDrills(browser);
    // Last, so the charts carry the whole run: both database outages, the monitoring gap
    // and the API stop, then fresh traffic.
    await prometheusAndGrafana(browser);
    const iso = stack(["isolation", "--samples", "3", "--interval", "1"]);
    results.isolation = iso.value;
    check("isolation: internal networks, loopback-only published ports, no unexpected peers, no socket mount or host networking",
      iso.exit === 0 && iso.value?.unexpected_total === 0 ? "PASS" : "FAIL", { unexpected_total: iso.value?.unexpected_total });
    const published = Object.fromEntries(Object.entries(iso.value?.containers ?? {}).map(([k, v]) => [k, v.published]));
    check("only the API (8000) and Grafana (3000) are published, on 127.0.0.1; PostgreSQL, metrics and Prometheus are not",
      JSON.stringify(published) === JSON.stringify({ api: { "8000/tcp": ["127.0.0.1"] }, grafana: { "3000/tcp": ["127.0.0.1"] }, postgres: {}, prometheus: {} }) ? "PASS" : "FAIL", published);
    check("browser: the web app's pages requested nothing beyond their own origin", browserTraffic.blocked.length === 0 ? "PASS" : "FAIL", { blocked: browserTraffic.blocked });
    await contactSheet(browser);
  } catch (error) {
    check("runner completed", "FAIL", { error: sanitise(error?.message ?? String(error)).slice(0, 400) });
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const pid of owned) killTree(pid);
    owned.clear();
    if (RUN) {
      writeFileSync(join(OUT, "api-container.log"), sanitise(stack(["logs", "api"], { json: false }).text));
      const down = stack(["down"]);
      results.teardown = down.value;
      const left = down.value?.left ?? {};
      check("cleanup: this run's containers, networks and volumes removed (by ID, after label checks)", down.exit === 0 && left.container === 0 && left.network === 0 && left.volume === 0 ? "PASS" : "FAIL", { left, ms: down.ms });
    }
    await sleep(1000);
    const released = await Promise.all(Object.values(ports).map((p) => portIsFree(p)));
    check("cleanup: the web server stopped and every test-owned port released", released.every(Boolean) ? "PASS" : "FAIL", ports);
    const attempts = readAttempts(join(OUT, "web-attempts.jsonl"));
    const kinds = {};
    for (const e of attempts) if (e.kind !== "loaded") kinds[`${e.kind}:${e.target}:${e.port === ports.api ? "api-port" : e.port}:${e.verdict}`] = (kinds[`${e.kind}:${e.target}:${e.port === ports.api ? "api-port" : e.port}:${e.verdict}`] || 0) + 1;
    results.traffic = { web: kinds, browser: browserTraffic, grafana_blocked: [...new Set([...(results.grafana.healthy?.blocked ?? []), ...(results.grafana.db_down?.blocked ?? [])])] };
    check("traffic: the web server connected only to the run's API port", attempts.some((e) => e.kind === "loaded") && Object.keys(kinds).every((k) => k === "connect:loopback:api-port:allowed") ? "PASS" : "FAIL", kinds);
    results.stack_commands = stackLog;
    results.elapsed_ms = Date.now() - T0;
    for (const f of readdirSync(OUT).filter((n) => /\.(log|jsonl)$/.test(n))) writeFileSync(join(OUT, f), sanitise(readFileSync(join(OUT, f), "utf8")));
    results.finished = new Date().toISOString();
    const statuses = results.checks.map((c) => c.status);
    results.result = statuses.includes("FAIL") ? "FAIL" : statuses.includes("BLOCKED") ? "BLOCKED" : "PASS";
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    console.log(`\nRESULT ${results.result}  (${statuses.filter((s) => s === "PASS").length}/${statuses.length} PASS)  elapsed ${Math.round(results.elapsed_ms / 1000)} s  evidence: ${sanitise(OUT)}`);
  }
  return results.result === "PASS" ? 0 : results.result === "BLOCKED" ? 3 : 1;
}

process.exitCode = await main();
