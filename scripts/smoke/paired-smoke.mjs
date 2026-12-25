#!/usr/bin/env node
// Paired smoke test: the real Datamatic API (the backend's supported launcher) and the real
// production build of this web app, on fresh loopback ports, driven by the browser the locked
// Playwright expects. Run it through `node scripts/datamatic.mjs smoke`, which verifies the
// build workspace and the build first; see README "Paired smoke test".
//
// REAL checks use no mocked traffic: browser -> same-origin route -> API. FIXTURE checks
// (labelled) point a second web server at a stub this runner owns, to prove that a malformed
// or wrong health reply can never show as healthy. Exit: 0 PASS, 1 FAIL, 3 BLOCKED, 2 setup error.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expectedBrowser, installedRevisions, resolvePlaywright, shellExecutable, defaultBrowsersDir } from "./browser.mjs";
import { freePort, isWindows, killTree, portIsFree, sanitise, sleep, startSampler, waitFor } from "./processes.mjs";

const REACHABLE = "Datamatic's service is reachable.";
const UNREACHABLE = "Datamatic's service can't be reached right now.";
// DM-02: the first success after an outage is reported as recovered.
const RECOVERED = "Datamatic's service is reachable again.";
const ID = /^[0-9a-f]{32}$/;
const SETUP_BROWSER = "node scripts/datamatic.mjs browser";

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
const OUT = resolve(opts.out ?? join(dirname(WS), "evidence", `smoke-${new Date().toISOString().replace(/[:.]/g, "-")}`));
const FALLBACK = opts["browser-executable"] ? resolve(opts["browser-executable"]) : null;
const PY = join(BWS, ".venv", isWindows ? "Scripts" : "bin", isWindows ? "python.exe" : "python");

const results = { runner: "scripts/smoke/paired-smoke.mjs", started: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, checks: [], widths: {}, traffic: {} };
const check = (id, status, detail, label = "REAL") => {
  results.checks.push({ id, label, status, ...(detail === undefined ? {} : { detail }) });
  console.log(`${status.padEnd(7)} [${label}] ${id}${detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 260)}`);
};

// ---------- owned processes ----------
const owned = new Set();
const servers = [];
const baseEnv = () => {
  const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "PATH"];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
};
const ports = {};
let apiRun = 0;
let api = null;

async function startApi() {
  apiRun += 1;
  const log = join(OUT, `api-run-${apiRun}.log`);
  const fd = openSync(log, "w");
  const t0 = Date.now();
  // The backend's documented launcher, with its smoke-test network guard.
  const child = spawn(PY, ["-I", join(BE, "scripts", "datamatic.py"), "--workspace", BWS, "start", "--port", String(ports.api), "--egress-log", join(OUT, "api-attempts.jsonl")], {
    cwd: BE, env: baseEnv(), stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows,
  });
  owned.add(child.pid);
  await waitFor(() => /Application startup complete/.test(readFileSync(log, "utf8")), 120000, "API startup");
  api = { pid: child.pid, run: apiRun, log };
  return Date.now() - t0;
}
async function stopApi() {
  const t0 = Date.now();
  killTree(api.pid);
  owned.delete(api.pid);
  await waitFor(() => portIsFree(ports.api), 20000, "the API port to close");
  return Date.now() - t0;
}
const apiLines = () => [...Array(apiRun).keys()].flatMap((i) =>
  readFileSync(join(OUT, `api-run-${i + 1}.log`), "utf8").split(/\r?\n/).filter((l) => l.startsWith("{"))
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean));
const logged = (id) => apiLines().find((l) => l.request_id === id) ?? null;

async function startWeb(name, port, backendPort) {
  const log = join(OUT, `${name}-run.log`);
  const guard = join(OUT, `${name}-attempts.jsonl`);
  writeFileSync(guard, "");
  const fd = openSync(log, "w");
  const t0 = Date.now();
  // The documented start command: verifies the build matches the copy, then `next start`.
  const child = spawn(process.execPath, [join(FE, "scripts", "datamatic.mjs"), "--workspace", WS, "start", "--port", String(port)], {
    cwd: FE, env: { ...baseEnv(), DATAMATIC_BACKEND_URL: `http://127.0.0.1:${backendPort}`, DATAMATIC_GUARD_LOG: guard }, stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows,
  });
  owned.add(child.pid);
  await waitFor(() => /Ready in/.test(readFileSync(log, "utf8")), 120000, `${name} startup`);
  return { pid: child.pid, ms: Date.now() - t0, guard };
}

// ---------- node client (no browser): the same route, so these run even if the browser is BLOCKED ----------
async function nodeHealth() {
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:${ports.web}/api/health/live`, { cache: "no-store" });
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch { body = "(not json)"; }
  return { status: r.status, body, id: r.headers.get("x-request-id"), ms: Date.now() - t0 };
}

// ---------- browser ----------
const VIEWPORTS = {
  1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const browserTraffic = { destinations: {}, blocked: [] };
async function newContext(browser, vp, origin) {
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
    const key = `${url.origin === origin ? "web" : url.origin}${url.pathname.startsWith("/_next/") ? "/_next/*" : url.pathname}`;
    browserTraffic.destinations[key] = (browserTraffic.destinations[key] || 0) + 1;
    if (url.origin !== origin) { browserTraffic.blocked.push(url.origin.replace(String(ports.api), "api-port")); return route.abort("blockedbyclient"); }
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
  const response = p.waitForResponse((r) => new URL(r.url()).pathname === "/api/health/live", { timeout: 20000 });
  let focusBefore = null;
  if (how === "click") await p.getByRole("button", { name: "Check connection" }).click();
  else {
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
    role: await p.getAttribute("#connection-status", "role"), live: await p.getAttribute("#connection-status", "aria-live"),
    seen: await p.evaluate(() => window.__dmStatus),
    focus: focusBefore ? { before: focusBefore, after: await focusState(p) } : null,
  };
}

async function widthCycle(browser, vp, keys) {
  const origin = `http://127.0.0.1:${ports.web}`;
  const ctx = await newContext(browser, vp, origin);
  const p = await ctx.newPage();
  let documentLoads = 0;
  p.on("request", (r) => { if (r.resourceType() === "document" && r.frame() === p.mainFrame()) documentLoads += 1; });
  const t0 = Date.now();
  const row = { width: vp };
  try {
    const res = await p.goto(`${origin}/login`, { waitUntil: "networkidle" });
    await p.screenshot({ path: join(OUT, `signin-${vp}.png`) });
    const marker = await p.evaluate(() => (window.__dm01a = Math.random().toString(36).slice(2)));
    check(`${vp}px: sign-in page from the production build`, res.status() === 200 ? "PASS" : "FAIL", res.status());

    const healthy = await checkConnection(p, keys[0]);
    await p.screenshot({ path: join(OUT, `healthy-${vp}.png`) });
    const healthyLine = logged(healthy.id);
    check(`${vp}px: healthy through the same-origin route`, healthy.status === 200 && healthy.text === REACHABLE && healthy.body?.service === "datamatic-api" && healthy.body?.status === "live" ? "PASS" : "FAIL", { status: healthy.status, ms: healthy.ms, text: healthy.text });
    check(`${vp}px: browser x-request-id matches the API log`, ID.test(healthy.id ?? "") && healthyLine?.route === "/health/live" && healthyLine?.status === 200 ? "PASS" : "FAIL", { id: healthy.id, api_run: api.run });

    row.stop_ms = await stopApi();
    const down = await checkConnection(p, "click");
    await p.screenshot({ path: join(OUT, `unavailable-${vp}.png`) });
    check(`${vp}px: stopped API gives a bounded, accessible 503 with no stale success`,
      down.status === 503 && down.body?.code === "upstream_unavailable" && down.text === UNREACHABLE && down.id === null && down.ms < 5000
        && down.role === "status" && down.live === "polite" && !down.seen.includes(REACHABLE) ? "PASS" : "FAIL",
      { status: down.status, code: down.body?.code, ms: down.ms, shown: down.seen });

    row.restart_ms = await startApi();
    const back = await checkConnection(p, keys[1]);
    await p.screenshot({ path: join(OUT, `recovered-${vp}.png`) });
    const backLine = logged(back.id);
    const same = (await p.evaluate(() => window.__dm01a)) === marker;
    check(`${vp}px: recovered on the same page with a new correlated ID`,
      back.status === 200 && back.text === RECOVERED && ID.test(back.id ?? "") && back.id !== healthy.id && backLine?.status === 200 && same && documentLoads === 1 ? "PASS" : "FAIL",
      { id: back.id, previous: healthy.id, api_run: api.run, documentLoads, sameDocument: same, ms: back.ms });
    const f = back.focus;
    check(`${vp}px: keyboard (${keys[1]}) activates it, focus visible before and kept after`,
      f && f.before.name === "Check connection" && visibleFocus(f.before) && f.after.name === "Check connection" ? "PASS" : "FAIL", f);
    Object.assign(row, {
      healthy_ms: healthy.ms, unavailable_ms: down.ms, recovered_ms: back.ms,
      correlation: Boolean(healthyLine && backLine && back.id !== healthy.id), ids: [healthy.id, back.id],
      focus_kept: Boolean(f && f.after.name === "Check connection"), document_loads: documentLoads,
    });
  } finally {
    row.elapsed_ms = Date.now() - t0;
    results.widths[vp] = row;
    await ctx.close();
  }
}

// ---------- fixtures: a stub this runner owns, behind a second web server ----------
function startStub() {
  const state = { mode: "valid" };
  const server = createServer((req, res) => {
    if (req.url !== "/health/live") { res.writeHead(404).end(); return; }
    const headers = { "content-type": "application/json", "x-request-id": "f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1" };
    const bodies = {
      valid: JSON.stringify({ service: "datamatic-api", status: "live" }),
      "invalid-fields": JSON.stringify({ service: "datamatic-api", status: "ok" }),
      "wrong-service": JSON.stringify({ service: "another-api", status: "live" }),
      "extra-field": JSON.stringify({ service: "datamatic-api", status: "live", user: "fixture" }),
      malformed: "{\"service\": \"datamatic-api\", \"status\": ",
    };
    res.writeHead(200, headers).end(bodies[state.mode]);
  });
  servers.push(server);
  return new Promise((r) => server.listen({ port: ports.stub, host: "127.0.0.1" }, () => r(state)));
}
async function fixtures(browser) {
  const stub = await startStub();
  await startWeb("web-fixture", ports.webFixture, ports.stub);
  const origin = `http://127.0.0.1:${ports.webFixture}`;
  const ctx = await newContext(browser, 1440, origin);
  const p = await ctx.newPage();
  try {
    await p.goto(`${origin}/login`, { waitUntil: "networkidle" });
    stub.mode = "valid";
    const ok = await checkConnection(p, "click");
    check("fixture baseline: a well-formed stub reply shows as reachable", ok.text === REACHABLE ? "PASS" : "FAIL", { status: ok.status }, "FIXTURE");
    for (const mode of ["invalid-fields", "wrong-service", "extra-field", "malformed"]) {
      stub.mode = mode;
      const r = await checkConnection(p, "click");
      if (mode === "malformed") await p.screenshot({ path: join(OUT, "fixture-malformed-1440.png") });
      check(`fixture: HTTP 200 with ${mode === "malformed" ? "malformed JSON" : mode.replace("-", " ")} never shows healthy`,
        r.status === 502 && r.body?.code === "upstream_unexpected" && r.text === UNREACHABLE && !r.seen.includes(REACHABLE) ? "PASS" : "FAIL",
        { status: r.status, code: r.body?.code, shown: r.seen }, "FIXTURE");
      stub.mode = "valid";
      await checkConnection(p, "click"); // back to a success, so the next case starts from a healthy screen
    }
  } finally {
    await ctx.close();
  }
}

// ---------- traffic per process ----------
function readAttempts(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}
function summarise(entries, allowedPort) {
  const byPid = {};
  for (const e of entries) {
    const s = (byPid[e.pid] ??= { guarded: false, attempts: {} });
    if (e.kind === "loaded") { s.guarded = true; continue; }
    const key = `${e.kind}:${e.target}:${e.port === allowedPort ? "expected-port" : e.port}:${e.verdict}`;
    s.attempts[key] = (s.attempts[key] || 0) + 1;
  }
  return byPid;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const [what, path] of [["backend launcher", join(BE, "scripts", "datamatic.py")], ["backend workspace Python (run the backend `install` first)", PY], ["production build (run `build` first)", join(WS, ".next", "BUILD_ID")]]) {
    if (!existsSync(path)) { console.error(`missing ${what}`); return 2; }
  }
  results.roots = { frontend: sanitise(FE), workspace: sanitise(WS), backend: sanitise(BE), backend_workspace: sanitise(BWS), out: sanitise(OUT) };
  results.dm_chrome = process.env.DM_CHROME ? "set in the caller, NOT used" : "not set";

  // Browser: exactly the revision the locked Playwright expects, from the project-local cache.
  const expected = expectedBrowser(WS);
  const expectedExe = shellExecutable(BROWSERS, expected.revision);
  const mode = existsSync(expectedExe) ? "locked" : FALLBACK ? "fallback" : "blocked";
  results.browser = { ...expected, browsers_dir: sanitise(BROWSERS), installed_revisions: installedRevisions(BROWSERS), mode };
  check(`browser: ${expected.name} r${expected.revision} (Chrome ${expected.browserVersion}) for @playwright/test ${expected.playwrightTest}`,
    mode === "locked" ? "PASS" : "BLOCKED", mode === "locked" ? undefined : { setup: SETUP_BROWSER, expected_path: sanitise(expectedExe), fallback: Boolean(FALLBACK) });

  const taken = new Set();
  for (const k of ["api", "web", "webFixture", "stub", "deadProxy"]) ports[k] = await freePort(taken);
  check("fresh loopback ports, verified unused by binding", "PASS", ports);
  const sampler = startSampler({ api: () => ports.api, web: () => ports.web });

  let browser = null;
  try {
    results.timings = { api_start_ms: await startApi() };
    const web = await startWeb("web", ports.web, ports.api);
    results.timings.web_start_ms = web.ms;

    // Node client through the web server: runs whatever the browser state is.
    const h = await nodeHealth();
    check("node client: healthy reply with an ID the API logged", h.status === 200 && h.body?.status === "live" && ID.test(h.id ?? "") && logged(h.id)?.route === "/health/live" ? "PASS" : "FAIL", { status: h.status, ms: h.ms });
    const spoof = await fetch(`http://127.0.0.1:${ports.web}/api/health/live`, { headers: { "x-request-id": "0123456789abcdef0123456789abcdef" } });
    check("node client: a caller's request ID is never reflected", spoof.headers.get("x-request-id") !== "0123456789abcdef0123456789abcdef" && ID.test(spoof.headers.get("x-request-id") ?? "") ? "PASS" : "FAIL");
    await stopApi();
    const d = await nodeHealth();
    check("node client: stopped API gives a bounded typed 503", d.status === 503 && d.body?.code === "upstream_unavailable" && d.id === null && d.ms < 5000 ? "PASS" : "FAIL", { status: d.status, ms: d.ms });
    await startApi();
    const b = await nodeHealth();
    check("node client: recovered with a new correlated ID", b.status === 200 && b.id !== h.id && logged(b.id)?.status === 200 ? "PASS" : "FAIL", { ms: b.ms });

    if (mode !== "blocked") {
      const pw = resolvePlaywright(WS).load();
      // Locked mode launches the exact executable verified above (the lock's revision in the
      // project-local cache), so Playwright never falls back to a per-user cache. The version
      // check below still fails the run if that file is not the expected build.
      results.browser.launched = mode === "fallback" ? "explicit fallback executable" : "expected revision from the project-local cache";
      browser = await pw.chromium.launch({
        executablePath: mode === "fallback" ? FALLBACK : expectedExe,
        proxy: { server: `http://127.0.0.1:${ports.deadProxy}`, bypass: "127.0.0.1" },
        args: ["--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
      });
      results.browser.actual_version = browser.version();
      const label = mode === "fallback" ? "FALLBACK" : "REAL";
      check("browser: the launched build is the expected version", browser.version() === expected.browserVersion ? "PASS" : (mode === "fallback" ? "BLOCKED" : "FAIL"), { expected: expected.browserVersion, actual: browser.version() }, label);
      await widthCycle(browser, 1440, ["click", "enter"]);
      await widthCycle(browser, 390, ["click", "space"]);
      await fixtures(browser);
      await contactSheet(browser, label);
    } else {
      for (const vp of [1440, 390]) check(`${vp}px browser cycle`, "BLOCKED", { setup: SETUP_BROWSER });
      check("fixture checks in the browser", "BLOCKED", { setup: SETUP_BROWSER }, "FIXTURE");
    }
  } catch (error) {
    check("runner completed", "FAIL", { error: sanitise(error?.message ?? String(error)).slice(0, 400) });
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const pid of owned) killTree(pid);
    owned.clear();
    for (const s of servers) s.close();
    const seen = await sampler.stop();
    await sleep(1000);
    const released = await Promise.all(Object.values(ports).map((p) => portIsFree(p)));
    check("cleanup: every test-owned process stopped and port released", released.every(Boolean) ? "PASS" : "FAIL", ports);

    // Traffic, per process. Anything unexpected fails the run.
    const apiAttempts = summarise(readAttempts(join(OUT, "api-attempts.jsonl")), null);
    const webAttempts = summarise(readAttempts(join(OUT, "web-attempts.jsonl")), ports.api);
    const fixtureAttempts = summarise(readAttempts(join(OUT, "web-fixture-attempts.jsonl")), ports.stub);
    results.traffic = {
      api_processes: apiAttempts, web_processes: webAttempts, fixture_web_processes: fixtureAttempts,
      browser: { destinations: browserTraffic.destinations, blocked: browserTraffic.blocked },
      netstat: sampler.available ? { api_outbound: [...seen.api.outbound], api_in_process_pair_ends: seen.api.inProcess.size, web_outbound: [...seen.web.outbound].map((d) => d.replace(String(ports.api), "api-port")) } : "not available on this platform",
    };
    const apiOk = Object.keys(apiAttempts).length >= 1 && Object.values(apiAttempts).every((p) => p.guarded && Object.keys(p.attempts).length === 0);
    check("traffic: every API process was guarded and attempted no connection", apiOk ? "PASS" : "FAIL", apiAttempts);
    const webOk = Object.values(webAttempts).some((p) => p.guarded) && Object.values(webAttempts).every((p) => Object.keys(p.attempts).every((k) => k === "connect:loopback:expected-port:allowed"));
    check("traffic: the web server connected only to the API's loopback port", webOk ? "PASS" : "FAIL", webAttempts);
    if (Object.keys(fixtureAttempts).length) {
      const fxOk = Object.values(fixtureAttempts).every((p) => Object.keys(p.attempts).every((k) => k === "connect:loopback:expected-port:allowed"));
      check("traffic: the fixture web server connected only to the stub", fxOk ? "PASS" : "FAIL", fixtureAttempts, "FIXTURE");
    }
    if (browser || results.browser.actual_version) {
      check("traffic: the browser requested nothing beyond the web app's origin", browserTraffic.blocked.length === 0 ? "PASS" : "FAIL", { blocked: browserTraffic.blocked });
    }
    if (sampler.available) {
      const ok = seen.api.outbound.size === 0 && [...seen.web.outbound].every((d) => d === `loopback:${ports.api}`);
      check("traffic: netstat shows no outbound connection from the API and only API-port connections from the web server", ok ? "PASS" : "FAIL", results.traffic.netstat);
    }
    const keys = new Set(apiLines().flatMap((l) => Object.keys(l)));
    check("API access log carries only sanitised fields", [...keys].every((k) => ["duration_ms", "event", "level", "logger", "method", "request_id", "route", "status"].includes(k)) ? "PASS" : "FAIL", [...keys].sort());

    // Evidence: sanitised, outside source.
    for (const f of readdirSync(OUT).filter((n) => /\.(log|jsonl)$/.test(n))) writeFileSync(join(OUT, f), sanitise(readFileSync(join(OUT, f), "utf8")));
    results.finished = new Date().toISOString();
    const statuses = results.checks.map((c) => c.status);
    results.result = statuses.includes("FAIL") ? "FAIL" : statuses.includes("BLOCKED") ? "BLOCKED" : "PASS";
    writeFileSync(join(OUT, "results.json"), sanitise(JSON.stringify(results, null, 1)));
    printTable();
    console.log(`\nRESULT ${results.result}  (${statuses.filter((s) => s === "PASS").length}/${statuses.length} PASS)  evidence: ${sanitise(OUT)}`);
  }
  return results.result === "PASS" ? 0 : results.result === "BLOCKED" ? 3 : 1;
}

function printTable() {
  const rows = Object.values(results.widths);
  if (!rows.length) return;
  console.log("\nwidth | status | healthy / 503 / recovered ms | correlation | focus kept | document loads | browser blocked");
  for (const r of rows) {
    const status = results.checks.filter((c) => c.id.startsWith(`${r.width}px`)).every((c) => c.status === "PASS") ? "PASS" : "FAIL";
    console.log(`${r.width} | ${status} | ${r.healthy_ms} / ${r.unavailable_ms} / ${r.recovered_ms} | ${r.correlation ? "matched, new ID" : "NO"} | ${r.focus_kept ? "yes" : "NO"} | ${r.document_loads} | ${browserTraffic.blocked.length}`);
  }
}

async function contactSheet(browser, label) {
  const shots = [1440, 390].flatMap((w) => ["signin", "healthy", "unavailable", "recovered"].map((s) => ({ file: `${s}-${w}.png`, w, s })))
    .filter((x) => existsSync(join(OUT, x.file)));
  const colour = label === "REAL" ? "#1f8f4e" : "#b7791f";
  const card = (x) => `<figure style="margin:0;background:#fff;border:1px solid #ddd;border-radius:6px;padding:8px;width:${x.w === 390 ? 170 : 470}px">
<img src="data:image/png;base64,${readFileSync(join(OUT, x.file)).toString("base64")}" style="width:100%;display:block;border:1px solid #eee">
<figcaption style="margin-top:6px"><span style="background:${colour};color:#fff;border-radius:3px;padding:1px 5px;font-weight:600;font-size:11px">${label}</span> ${x.w} px · ${x.s}</figcaption></figure>`;
  const html = `<body style="margin:0;background:#f4f4f6;font:13px system-ui;color:#1a1a1a"><div id="s" style="padding:20px;width:1560px">
<h1 style="font-size:18px;margin:0 0 4px">Datamatic paired smoke test · production build → same-origin route → real API (loopback only)</h1>
<p style="margin:0 0 16px;color:#555">${label} = real build, real route handlers, real API process; nothing mocked. Unavailable = the API process stopped; recovered = restarted, same page, no reload. Browser: ${results.browser.name} r${results.browser.revision}, Chrome ${results.browser.actual_version}.</p>
<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start">${shots.map(card).join("")}</div></div></body>`;
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.route("**/*", (r) => r.abort());
  await page.setContent(html);
  await page.locator("#s").screenshot({ path: join(OUT, "contact-sheet.png") });
  await page.close();
}

process.exitCode = await main();
