#!/usr/bin/env node
// The real Datamatic app, by hand, on this machine: the production build, the API, PostgreSQL
// and the local OpenID Connect issuer (Keycloak, HTTPS, TOTP), all run-owned and on loopback,
// kept running until stopped. Nothing here is a test and nothing is captured.
//
//   node scripts/datamatic.mjs app --backend-root ..\datamatic-backend [--open]
//   node scripts/datamatic.mjs app --stop          stop this machine's running app and remove its run
//   node scripts/datamatic.mjs app --designate     designate the first administrator again (60 min)
//   node scripts/datamatic.mjs app --fixtures samples|today
//                                                  synthetic source lines (after the claim) or
//                                                  Today records (after Setup created the outlets)
//
// `stack up --identity --onboarding --interactive` starts an empty installation: people without
// grants, the synthetic credential store, and an issuer where each person has a one-time password
// and enrols their own authenticator on the issuer's pages. This launcher never reads, prints or
// stores a password, code or QR seed: it prints where the run's private sign-in sheet is, for the
// person at the keyboard to open. One app at a time; its state is in ../datamatic-build/app-runs.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { request as httpRequest } from "node:http";
import { dirname, join, relative, resolve } from "node:path";
import { freePort, isWindows, killTree, sleep, waitFor } from "./smoke/processes.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) { out[a.slice(2)] = next; i++; } else out[a.slice(2)] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const FE = resolve(args["frontend-root"]);
const WS = resolve(args.workspace);
const BE = resolve(args["backend-root"]);
const BWS = resolve(typeof args["backend-workspace"] === "string" ? args["backend-workspace"] : join(BE, "..", "datamatic-build", "backend"));
const PY = join(BWS, ".venv", isWindows ? "Scripts" : "bin", isWindows ? "python.exe" : "python");
const APP_RUNS = join(dirname(BWS), "app-runs");
const CURRENT = join(APP_RUNS, "current.json");

const baseEnv = () => {
  const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA",
    "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "PATH", "PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
};

/** One backend `stack` command; its JSON answer (never printed whole: it names files, not values). */
function stack(run, command, ...rest) {
  const full = [command, ...(run ? ["--run", run] : []), ...rest];
  const r = spawnSync(PY, ["-I", join(BE, "scripts", "datamatic.py"), "--workspace", BWS, "stack", ...full], {
    cwd: BE, env: baseEnv(), encoding: "utf8", timeout: 900000, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  const out = r.stdout ?? "";
  const start = out.search(/^\{\s*$/m);
  let value = null;
  try { value = start >= 0 ? JSON.parse(out.slice(start)) : null; } catch { value = null; }
  const tail = (r.stderr || out).trim().split("\n").slice(-3).join(" ").slice(0, 400);
  return { exit: r.status, value, error: r.status === 0 ? null : tail };
}

const readCurrent = () => (existsSync(CURRENT) ? JSON.parse(readFileSync(CURRENT, "utf8")) : null);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const shown = (path) => relative(FE, path) || ".";

function stopRun(current, reason) {
  console.log(`stopping the local app (${reason}): run ${current.run}`);
  for (const pid of [current.pids?.web, current.pids?.launcher]) if (pid && pid !== process.pid && alive(pid)) killTree(pid);
  const down = stack(current.run, "down");
  const left = down.value?.left ?? {};
  console.log(down.exit === 0
    ? `removed run ${current.run}: ${left.container ?? 0} containers, ${left.network ?? 0} networks, ${left.volume ?? 0} volumes left; its credentials and sign-in sheet are deleted`
    : `stack down did not finish (${down.error}); run: node scripts/datamatic.mjs app --stop`);
  if (down.exit === 0) rmSync(CURRENT, { force: true });
  return down.exit === 0 ? 0 : 1;
}

async function startApp() {
  const current = readCurrent();
  if (current) {
    if (alive(current.pids?.launcher)) {
      console.error(`the local app is already running at ${current.web} (run ${current.run}). Stop it first: node scripts/datamatic.mjs app --stop`);
      return 2;
    }
    console.log("a previous local app did not stop cleanly; removing its run first");
    if (stopRun(current, "left over") !== 0) return 1;
  }
  mkdirSync(APP_RUNS, { recursive: true });
  const pre = stack(null, "preflight");
  if (pre.exit !== 0 || (pre.value?.images_missing ?? []).length) {
    console.error("Docker is not ready, or a pinned image is missing (setup: the backend's `stack pull`, and `stack image --offline`).");
    return 3;
  }
  const taken = new Set();
  const ports = { web: await freePort(taken) };
  taken.add(ports.web);
  ports.next = await freePort(taken);
  const WEB = `https://localhost:${ports.web}`;
  console.log("starting PostgreSQL, the API and the local sign-in service (first start takes about a minute)…");
  const up = stack(null, "up", "--identity", "--onboarding", "--interactive", "--web-origin", WEB);
  if (up.exit !== 0 || !up.value?.run) { console.error(`stack up failed: ${up.error}`); return 1; }
  const run = up.value.run;
  ports.api = up.value.ports.api;
  ports.idp = up.value.ports.idp;
  const state = { run, web: WEB, idp: `https://localhost:${ports.idp}`, ports, pids: { launcher: process.pid }, started: new Date().toISOString() };
  writeFileSync(CURRENT, JSON.stringify(state, null, 1));

  const servers = [];
  let stopping = false;
  const shutdown = async (reason) => {
    if (stopping) return;
    stopping = true;
    for (const s of servers) s.close();
    process.exitCode = stopRun({ ...state, pids: { web: state.pids.web } }, reason);
    setTimeout(() => process.exit(), 200);
  };
  process.on("SIGINT", () => void shutdown("Ctrl+C"));
  process.on("SIGTERM", () => void shutdown("stop requested"));

  try {
    const designated = stack(run, "designate-admin", "--ttl-minutes", "60");
    if (designated.exit !== 0) throw new Error(`the operator designation failed: ${designated.error}`);
    const runDir = join(dirname(BWS), "dm02-runs", run);
    const secrets = join(runDir, "secrets");
    const cert = readFileSync(join(secrets, "idp_tls_cert"));
    const key = readFileSync(join(secrets, "idp_tls_key"));

    // The production build, on loopback, with the run's API as its only upstream.
    const log = join(runDir, "web.log");
    const guard = join(runDir, "web-attempts.jsonl");
    writeFileSync(guard, "");
    const fd = openSync(log, "w");
    const web = spawn(process.execPath, [join(FE, "scripts", "datamatic.mjs"), "--workspace", WS, "start", "--port", String(ports.next)], {
      cwd: FE,
      env: { ...baseEnv(), DATAMATIC_BACKEND_URL: `http://127.0.0.1:${ports.api}`, DATAMATIC_HEALTH_CHECK: "ready", DATAMATIC_GUARD_LOG: guard, DATAMATIC_WEB_ORIGIN: WEB },
      stdio: ["ignore", fd, fd], windowsHide: true, detached: !isWindows,
    });
    state.pids.web = web.pid;
    writeFileSync(CURRENT, JSON.stringify(state, null, 1));
    await waitFor(() => /Ready in/.test(readFileSync(log, "utf8")), 120000, "the web app");
    web.on("exit", () => void shutdown("the web app stopped"));

    // The HTTPS front: the browser's only address for the app (secure cookies need HTTPS).
    const frontLog = join(runDir, "front.log");
    const front = createHttpsServer({ cert, key, minVersion: "TLSv1.2" }, (req, res) => {
      const upstream = httpRequest({ host: "127.0.0.1", port: ports.next, method: req.method, path: req.url, headers: { ...req.headers, "x-forwarded-proto": "https" } }, (up2) => {
        res.writeHead(up2.statusCode ?? 502, up2.headers);
        up2.pipe(res);
        up2.on("end", () => appendFileSync(frontLog, `${new Date().toISOString()} ${req.method} ${req.url.split("?")[0]} ${up2.statusCode}\n`));
      });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(upstream);
    });
    await new Promise((r) => front.listen({ port: ports.web, host: "127.0.0.1" }, r));
    servers.push(front);

    const sheet = join(secrets, "sign_in_sheet.txt");
    console.log([
      "",
      "Datamatic is running (the real app: production build, API, PostgreSQL, local sign-in with TOTP).",
      `  App:          ${WEB}`,
      `  Sign-in page: ${state.idp}  (opens by itself when you choose Sign in)`,
      "",
      "Your browser warns once for each address: this run uses its own certificate. Choose",
      "Advanced, then Continue to localhost.",
      "",
      "Sign-in sheet (open it yourself; it lists one-time passwords for the synthetic people):",
      `  ${shown(sheet)}`,
      "Start as dm-first-admin. The sign-in page asks for a new password, then shows a QR code",
      "for your authenticator app. The first administrator is designated for 60 minutes; if that",
      "runs out before you claim, run: node scripts/datamatic.mjs app --designate",
      "",
      "Stop: Ctrl+C here, or from another terminal: node scripts/datamatic.mjs app --stop",
      "",
    ].join("\n"));
    if (args.open) {
      if (isWindows) spawn("cmd.exe", ["/d", "/c", "start", '""', WEB], { stdio: "ignore", windowsHide: true, detached: true }).unref();
      else spawn(process.platform === "darwin" ? "open" : "xdg-open", [WEB], { stdio: "ignore", detached: true }).unref();
    }
    for (;;) await sleep(60000);
  } catch (error) {
    console.error(String(error?.message ?? error));
    await shutdown("start failed");
    return 1;
  }
}

async function main() {
  if (!existsSync(PY)) { console.error("no backend workspace Python: run the backend's `install` first"); return 2; }
  if (args.stop) {
    const current = readCurrent();
    if (!current) { console.log("no local app is running"); return 0; }
    return stopRun(current, "--stop");
  }
  if (args.designate || typeof args.fixtures === "string") {
    const current = readCurrent();
    if (!current || !alive(current.pids?.launcher)) { console.error("no local app is running: start it with `app` first"); return 2; }
    if (args.designate) {
      const r = stack(current.run, "designate-admin", "--ttl-minutes", "60");
      console.log(r.exit === 0 ? "dm-first-admin is designated again for 60 minutes" : `designation refused: ${r.error}`);
      return r.exit === 0 ? 0 : 1;
    }
    if (!["samples", "today"].includes(args.fixtures)) { console.error("--fixtures takes samples or today"); return 2; }
    const r = stack(current.run, "fixtures", args.fixtures);
    console.log(r.exit === 0 ? `synthetic ${args.fixtures} loaded` : `fixtures refused: ${r.error}`);
    return r.exit === 0 ? 0 : 1;
  }
  return startApp();
}

process.exitCode = await main();
