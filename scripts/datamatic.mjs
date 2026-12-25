#!/usr/bin/env node
// Datamatic frontend: build workspace, locked install, contract, checks, build and start.
//
//   node scripts/datamatic.mjs <command> [--workspace DIR] [options]
//
//   workspace            Mirror the allowlisted source into the build workspace and verify it.
//   install [--cold]     workspace + `pnpm install --frozen-lockfile` there. --cold empties
//            [--offline] node_modules first; --offline uses only the local pnpm store.
//   contract             Verify the pinned OpenAPI contract's checksum and that the generated
//                        types match it.
//   contract --sync FILE Copy the backend's pinned contract (checked against its own .sha256)
//                        into contracts/ and regenerate lib/api/generated in this copy.
//   contract --against DIR  Paired check: the pinned copy is byte-identical to the backend
//                        checkout's contract, and the generated types match it.
//   check [--standalone] Offline, guarded: contract, tsc --noEmit, ESLint, Vitest. Cross-copy
//                        tests use ../datamatic-backend when present; --standalone never does.
//   build                Offline, guarded production build with no dotenv file, then ESLint again.
//   start [--port N]     Serve the production build on 127.0.0.1. DATAMATIC_BACKEND_URL,
//                        DATAMATIC_HEALTH_CHECK (live|ready; DM-02 data mode) and
//                        DATAMATIC_WEB_ORIGIN (DM-04: the loopback HTTPS origin browsers use,
//                        https://localhost:N) are the only settings passed through.
//   browser [--check]    Setup only: install the headless shell revision the locked Playwright
//            [--browsers DIR]  expects into a project-local directory (default
//                        ../datamatic-build/playwright-browsers). --check only reports.
//   smoke --backend-root DIR  Paired smoke test against the real API and this production
//            [--backend-workspace DIR] [--browsers DIR] [--out DIR] [--browser-executable EXE]
//                        build; see scripts/smoke/paired-smoke.mjs. Evidence goes outside source.
//   preview-build        DM-03: the preview build (DATAMATIC_PREVIEW_BUILD=1) into .next-preview.
//                        Only it routes the *.preview.tsx / *.preview.ts files; `build` never does.
//   preview --backend-root DIR [--open] [--port N] [--api-port N]
//                        DM-03: the working Today preview. Starts the backend's synthetic preview
//                        harness and the preview build on fresh, test-owned loopback ports, prints
//                        the address (and opens it with --open), and stops both on Ctrl+C.
//   preview-journey --backend-root DIR [--browsers DIR] [--out DIR]
//                        DM-03: the automated browser journey, screenshots, accessibility and
//                        timing checks; see scripts/smoke/preview-journey.mjs.
//   identity-journey --backend-root DIR [--browsers DIR] [--out DIR]
//                        DM-04: company sign-in with a real local issuer (Keycloak, TOTP), the
//                        signed-in Today, transfers, expiry, outages and redaction, through a
//                        run-owned HTTPS front; see scripts/smoke/identity-journey.mjs.
//   onboarding-journey --backend-root DIR [--browsers DIR] [--out DIR]
//                        DM-05 (05-F): the onboarding journey on the production build, the API,
//                        PostgreSQL and the local issuer; see scripts/smoke/onboarding-journey.mjs.
//   workflow-journey --backend-root DIR [--browsers DIR] [--out DIR]
//                        DM-05A: the one n8n integration run, from source: both builds, two clean
//                        installs, the three real workflows, failures and recovery, replay and the
//                        Workflow health page; a simulated provider, no outside traffic; see
//                        scripts/smoke/workflow-journey.mjs.
//   app --backend-root DIR [--open] | app --stop | app --designate | app --fixtures samples|today
//                        The real app by hand: the production build, the API, PostgreSQL and the
//                        local issuer (each person enrols their own authenticator), kept running
//                        until Ctrl+C or `app --stop`; see scripts/local-app.mjs.
//   data-smoke --backend-root DIR  DM-02: the production build in readiness mode against a
//            [--backend-workspace DIR] [--browsers DIR] [--out DIR]  run-owned Compose stack
//                        (API, PostgreSQL 18 + pgvector, Prometheus, Grafana) on the local
//                        Docker engine; see scripts/smoke/data-smoke.mjs.
//
// The workspace defaults to ../datamatic-build/frontend next to this copy. Installs,
// builds, tests and the server run there, never in the copy, so the copy's inherited
// dotenv files, node_modules and build output are never read. Only `install` may use
// the network, and only the npm registry for the packages pnpm-lock.yaml declares.
// Standard library only.

import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * A path in its on-disk spelling. On Windows the same folder can arrive with drive "C:" or "c:"
 * (from the shell's working directory); webpack then bundles a module once per spelling, and
 * the duplicated Next.js router contexts fail in the browser ("expected layout router to be
 * mounted"). Builds therefore always run from the canonical spelling.
 */
export function canonicalPath(p) {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(canonicalPath(parent), basename(abs));
  }
}
const ROOT = canonicalPath(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const DEFAULT_WORKSPACE = resolve(ROOT, "..", "datamatic-build", "frontend");
const MANIFEST = ".datamatic-workspace.json";
const PNPM_VERSION = "11.9.0";
const REGISTRY = "https://registry.npmjs.org/";
/**
 * Pinned contracts and the types generated from each. `api` is the production API;
 * `preview` (DM-03) is the backend's local preview harness, used only by the preview build.
 */
export const CONTRACTS = {
  api: { contract: "contracts/datamatic-api.json", generated: "lib/api/generated/datamatic-api.ts", file: "datamatic-api.json", sync: "sync" },
  preview: { contract: "contracts/datamatic-preview-api.json", generated: "lib/api/generated/datamatic-preview-api.ts", file: "datamatic-preview-api.json", sync: "sync-preview" },
};
/** Where the preview build goes (DM-03). The normal build's .next never holds preview routes. */
export const PREVIEW_DIST = ".next-preview";

/** What the build needs, relative to the copy. Nothing else is mirrored. */
const ALLOWLIST = [
  "app", "components", "lib", "types", "tests", "public", "legacy", "contracts", "scripts",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "next.config.ts", "next-env.d.ts", "tsconfig.json",
  "postcss.config.mjs", "eslint.config.mjs", "vitest.config.ts", ".gitignore", "README.md",
];
const SKIP_DIRS = new Set(["node_modules", ".next", ".next-preview", ".dm-private", ".git", "coverage", "test-results", "playwright-report"]);
const PRIVATE_SUFFIXES = [".pem", ".key", ".p12", ".pfx", ".db", ".sqlite", ".log", ".tsbuildinfo"];

export function isPrivate(rel) {
  const name = rel.split("/").pop().toLowerCase();
  if (name.startsWith(".env") && name !== ".env.example") return true;
  if (name.includes("service-account") || name === ".npmrc") return true;
  return PRIVATE_SUFFIXES.some((s) => name.endsWith(s));
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const toPosix = (p) => p.split(sep).join("/");

function isLink(path) {
  return lstatSync(path).isSymbolicLink();
}

/** Allowlisted, non-private source files and their hashes. Any link stops the build. */
export function collect(root = ROOT) {
  const files = {};
  const visit = (abs) => {
    const rel = toPosix(relative(root, abs));
    if (isLink(abs)) {
      let where = "inside the copy";
      try {
        const target = realpathSync(abs);
        if (!target.startsWith(root + sep) && target !== root) where = "escapes the copy";
      } catch {
        where = "escapes the copy";
      }
      throw new Error(`refusing link (${where}): ${rel}`);
    }
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        if (!SKIP_DIRS.has(name)) visit(join(abs, name));
      }
    } else if (!isPrivate(rel)) {
      files[rel] = sha256(readFileSync(abs));
    }
  };
  for (const entry of ALLOWLIST) {
    const abs = join(root, entry);
    if (existsSync(abs)) visit(abs);
  }
  return files;
}

export function fingerprint(files) {
  const h = createHash("sha256");
  for (const rel of Object.keys(files).sort()) h.update(`${rel}\0${files[rel]}\n`);
  return h.digest("hex");
}

export function syncWorkspace(ws, root = ROOT) {
  const files = collect(root);
  mkdirSync(ws, { recursive: true });
  const manifestPath = join(ws, MANIFEST);
  const current = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "";
  const previous = current ? JSON.parse(current).files ?? {} : {};
  for (const rel of Object.keys(previous)) {
    if (!(rel in files) && existsSync(join(ws, rel))) unlinkSync(join(ws, rel));
  }
  for (const [rel, digest] of Object.entries(files)) {
    const target = join(ws, rel);
    if (existsSync(target) && sha256(readFileSync(target)) === digest) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, rel), target);
  }
  // Commands overlap: an unchanged manifest is left alone and a changed one is swapped in whole, so
  // no other command ever reads it half written (the backend's launcher follows the same rule).
  const text = JSON.stringify({ profile: "allowlisted source", source: root.split(sep).pop(), files, fingerprint: fingerprint(files) }, null, 1) + "\n";
  if (text !== current) {
    const partial = `${manifestPath}.${process.pid}.tmp`;
    writeFileSync(partial, text);
    renameSync(partial, manifestPath);
  }
  return verifyWorkspace(ws, root);
}

export function verifyWorkspace(ws, root = ROOT) {
  const source = collect(root);
  const recorded = JSON.parse(readFileSync(join(ws, MANIFEST), "utf8")).files;
  const missing = Object.keys(source).filter((r) => !existsSync(join(ws, r)));
  const changed = Object.keys(source).filter((r) => existsSync(join(ws, r)) && sha256(readFileSync(join(ws, r))) !== source[r]);
  const extra = Object.keys(recorded).filter((r) => !(r in source));
  if (missing.length || changed.length || extra.length) {
    throw new Error(`workspace differs from the copy: ${missing.length} missing, ${changed.length} changed, ${extra.length} extra`);
  }
  return { files: Object.keys(source).length, fingerprint: fingerprint(source), verified: true };
}

/** Only what the tools need. Inherited service and proxy settings never pass. */
export function scrubbedEnv(ws, { guard = true, allowPorts = [] } = {}) {
  const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA",
    "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  const pnpmDir = which("pnpm");
  const system = process.platform === "win32" ? [join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32")] : ["/usr/bin", "/bin"];
  env.PATH = [join(ws, "node_modules", ".bin"), dirname(process.execPath), ...(pnpmDir ? [dirname(pnpmDir)] : []), ...system].join(process.platform === "win32" ? ";" : ":");
  writeFileSync(join(ws, ".npmrc-isolated"), "");
  Object.assign(env, {
    NEXT_TELEMETRY_DISABLED: "1",
    DO_NOT_TRACK: "1",
    CI: "1",
    npm_config_userconfig: join(ws, ".npmrc-isolated"),
    npm_config_registry: REGISTRY,
  });
  if (guard) {
    env.NODE_OPTIONS = `--require=${join(ws, "scripts", "egress-guard.cjs")}`;
    env.DATAMATIC_ALLOW_PORTS = allowPorts.join(",");
    if (process.env.DATAMATIC_GUARD_LOG) env.DATAMATIC_GUARD_LOG = process.env.DATAMATIC_GUARD_LOG;
  }
  return env;
}

function which(name) {
  const dirs = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":");
  const exts = process.platform === "win32" ? [".cmd", ".exe", ""] : [""];
  for (const d of dirs) for (const e of exts) if (d && existsSync(join(d, name + e))) return join(d, name + e);
  return null;
}

function run(label, cmd, args, { cwd, env }) {
  console.log(`\n== ${label}`);
  const shell = process.platform === "win32" && /\.cmd$/i.test(cmd);
  const result = spawnSync(shell ? `"${cmd}"` : cmd, args, { cwd, env, stdio: "inherit", shell });
  const code = result.status ?? 1;
  console.log(`== ${label}: exit ${code}`);
  return code;
}

const pnpm = () => {
  const p = which("pnpm");
  if (!p) throw new Error(`pnpm ${PNPM_VERSION} is required; see README "Builds".`);
  return p;
};
const bin = (ws, name) => join(ws, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);

function contractCheckOne(ws, kind) {
  const { contract, generated: pinnedTypes, file, sync } = CONTRACTS[kind];
  const problems = [];
  const data = readFileSync(join(ws, contract));
  const recorded = readFileSync(join(ws, `${contract}.sha256`), "utf8").split(/\s+/)[0];
  if (recorded !== sha256(data)) problems.push(`${contract} does not match its .sha256`);
  const generated = join(ws, "dist-contract", file.replace(/\.json$/, ".ts"));
  mkdirSync(dirname(generated), { recursive: true });
  const code = run(`openapi-typescript (regenerate ${kind})`, bin(ws, "openapi-typescript"), [contract, "--output", generated], { cwd: ws, env: scrubbedEnv(ws) });
  if (code !== 0) problems.push(`${kind} type generation failed`);
  else if (sha256(readFileSync(generated)) !== sha256(readFileSync(join(ws, pinnedTypes)))) {
    problems.push(`${pinnedTypes} is stale: run \`node scripts/datamatic.mjs contract --${sync} <backend contract>\``);
  }
  console.log(problems.length ? problems.join("\n") : `${kind} contract ${recorded} and generated types are current`);
  return problems.length ? 1 : 0;
}

function contractCheck(ws) {
  return Math.max(...Object.keys(CONTRACTS).map((kind) => contractCheckOne(ws, kind)));
}

function contractSync(ws, from, kind) {
  const { contract, generated, file } = CONTRACTS[kind];
  const source = resolve(from);
  const data = readFileSync(source);
  const recorded = readFileSync(`${source}.sha256`, "utf8").split(/\s+/)[0];
  if (recorded !== sha256(data)) throw new Error("the backend contract does not match its own .sha256; refusing to pin it");
  const info = JSON.parse(data.toString("utf8")).info ?? {};
  if (kind === "preview" && !/preview/i.test(info.title ?? "")) throw new Error("that file is not the preview harness contract");
  if (kind === "api" && /preview/i.test(info.title ?? "")) throw new Error("that file is the preview harness contract: use --sync-preview");
  mkdirSync(join(ROOT, "contracts"), { recursive: true });
  writeFileSync(join(ROOT, contract), data);
  writeFileSync(join(ROOT, `${contract}.sha256`), `${recorded}  ${file}\n`);
  syncWorkspace(ws);
  mkdirSync(dirname(join(ws, generated)), { recursive: true });
  const code = run("openapi-typescript", bin(ws, "openapi-typescript"), [contract, "--output", generated], { cwd: ws, env: scrubbedEnv(ws) });
  if (code === 0) {
    mkdirSync(dirname(join(ROOT, generated)), { recursive: true });
    copyFileSync(join(ws, generated), join(ROOT, generated));
    syncWorkspace(ws);
    console.log(`pinned ${kind} contract ${recorded} and regenerated ${generated}`);
  }
  return code;
}

function contractAgainst(ws, backendRoot) {
  const problems = [];
  for (const [kind, { contract, file, sync }] of Object.entries(CONTRACTS)) {
    const backendContract = resolve(backendRoot, "contracts", "openapi", file);
    if (!existsSync(backendContract)) {
      console.error(`no backend contract at <backend-root>/contracts/openapi/${file}`);
      return 2;
    }
    const backend = readFileSync(backendContract);
    const backendRecorded = readFileSync(`${backendContract}.sha256`, "utf8").split(/\s+/)[0];
    const pinned = readFileSync(join(ws, contract));
    const before = problems.length;
    if (sha256(backend) !== backendRecorded) problems.push(`the backend ${kind} contract does not match its own .sha256`);
    if (sha256(backend) !== sha256(pinned)) problems.push(`the pinned ${kind} copy differs from the backend's: run \`contract --${sync}\``);
    if (problems.length === before) console.log(`paired: the pinned ${kind} copy is the backend's contract ${backendRecorded}`);
  }
  if (problems.length) console.log(problems.join("\n"));
  return contractCheck(ws) || (problems.length ? 1 : 0);
}

/**
 * Setup only (network): the headless shell revision the locked Playwright expects, into a
 * project-local directory. Never substitutes another build; --check only reports.
 */
function browserSetup(ws, args) {
  const helpers = join(ws, "scripts", "smoke", "browser.mjs");
  const browsers = typeof args.browsers === "string" ? resolve(args.browsers) : join(dirname(ws), "playwright-browsers");
  const probe = `import(${JSON.stringify(pathToFileURL(helpers).href)}).then((m) => { const e = m.expectedBrowser(${JSON.stringify(ws)}); `
    + `console.log(JSON.stringify({ ...e, installed: m.installedRevisions(${JSON.stringify(browsers)}), present: require("node:fs").existsSync(m.shellExecutable(${JSON.stringify(browsers)}, e.revision)) })); })`;
  const env = { ...scrubbedEnv(ws, { guard: false }), PLAYWRIGHT_BROWSERS_PATH: browsers };
  delete env.NODE_OPTIONS;
  const report = () => {
    const r = spawnSync(process.execPath, ["-e", probe], { cwd: ws, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`could not read the locked Playwright: ${r.stderr.trim().split("\n").pop()}`);
    return JSON.parse(r.stdout.trim());
  };
  let state = report();
  console.log(JSON.stringify({ ...state, browsers_dir: "project-local (beside the workspace)" }, null, 1));
  if (args.check || state.present) return state.present ? 0 : 3;
  const code = run(`playwright install ${state.name} (r${state.revision})`, bin(ws, "playwright"), ["install", state.name], { cwd: ws, env });
  state = report();
  console.log(state.present ? `installed ${state.name} r${state.revision} (Chrome ${state.browserVersion})` : `${state.name} r${state.revision} is still missing`);
  return code || (state.present ? 0 : 3);
}

/** The production build in the workspace was made from exactly the copy's current source. */
function currentBuild(ws, state, dist = ".next") {
  const command = dist === PREVIEW_DIST ? "preview-build" : "build";
  if (!existsSync(join(ws, dist, "BUILD_ID"))) throw new Error(`no ${dist === PREVIEW_DIST ? "preview" : "production"} build: run \`${command}\` first`);
  const sourceRecord = join(ws, dist, "datamatic-source.json");
  const built = existsSync(sourceRecord) ? JSON.parse(readFileSync(sourceRecord, "utf8")) : {};
  if (built.source_fingerprint !== state.fingerprint) throw new Error(`the build is out of date with the copy: run \`${command}\` again`);
  return built;
}

/** Fresh loopback ports and owned processes for `preview` (the smoke helpers, loaded from the workspace). */
async function smokeHelpers(ws) {
  return import(pathToFileURL(join(ws, "scripts", "smoke", "processes.mjs")).href);
}

/** The backend checkout's preview harness, on loopback, through its own launcher. */
export function harnessCommand(backendRoot, backendWorkspace, port) {
  const py = join(backendWorkspace, ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
  return { cmd: py, args: ["-I", join(backendRoot, "scripts", "datamatic.py"), "--workspace", backendWorkspace, "preview-serve", "--port", String(port)] };
}

/** `next start` for the preview build: loopback only, the harness as its only upstream. */
export function previewServerEnv(ws, harnessPort) {
  return {
    ...scrubbedEnv(ws, { allowPorts: [harnessPort] }),
    NODE_ENV: "production",
    DATAMATIC_PREVIEW_BUILD: "1",
    DATAMATIC_BACKEND_URL: `http://127.0.0.1:${harnessPort}`,
  };
}

/**
 * DM-03: run the working preview until interrupted. Both processes are this run's own, on
 * fresh loopback ports checked free by binding; a taken port that was asked for explicitly
 * stops the run instead of reaching someone else's service.
 */
async function previewServe(ws, built, args) {
  const { freePort, portIsFree, killTree, waitFor } = await smokeHelpers(ws);
  const backendRoot = resolve(args["backend-root"]);
  const backendWorkspace = resolve(typeof args["backend-workspace"] === "string" ? args["backend-workspace"] : join(backendRoot, "..", "datamatic-build", "backend"));
  const taken = new Set();
  const pick = async (requested) => {
    if (requested === undefined) return freePort(taken);
    // A bare flag is a mistake, not a request for a fresh port: say so before anything starts.
    if (requested === true) throw new Error("--port and --api-port need a number (1024-65535); omit them for fresh ports");
    const port = Number(requested);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("ports must be 1024-65535");
    if (!(await portIsFree(port))) throw new Error(`port ${port} is in use; choose another or omit it for a fresh one`);
    taken.add(port);
    return port;
  };
  const apiPort = await pick(args["api-port"]);
  const webPort = await pick(args.port);
  const owned = [];
  const stop = () => { for (const pid of owned.splice(0)) killTree(pid); };
  process.on("SIGINT", () => { stop(); process.exit(0); });
  process.on("SIGTERM", () => { stop(); process.exit(0); });
  try {
    const harness = harnessCommand(backendRoot, backendWorkspace, apiPort);
    if (!existsSync(harness.cmd)) throw new Error("no backend workspace Python: run the backend's `install` first");
    const keep = ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "PATH"];
    const harnessEnv = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
    const api = spawn(harness.cmd, harness.args, { cwd: backendRoot, env: harnessEnv, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    owned.push(api.pid);
    await waitFor(async () => (await fetch(`http://127.0.0.1:${apiPort}/health/live`).then((r) => r.ok).catch(() => false)), 120000, "the preview harness");
    // A .cmd shim needs a shell on Windows; quote its path as run() does. The other arguments are fixed.
    const winShell = process.platform === "win32";
    const web = spawn(winShell ? `"${bin(ws, "next")}"` : bin(ws, "next"), ["start", "-H", "127.0.0.1", "-p", String(webPort)], {
      cwd: ws, env: previewServerEnv(ws, apiPort), stdio: ["ignore", "inherit", "inherit"], windowsHide: true, shell: winShell,
    });
    owned.push(web.pid);
    const url = `http://127.0.0.1:${webPort}/preview/today`;
    await waitFor(async () => (await fetch(url).then((r) => r.ok).catch(() => false)), 120000, "the preview web server");
    console.log(`\nDatamatic Today preview (Sample data, build ${built.build_id})\n  ${url}\nPress Ctrl+C to stop both servers.\n`);
    if (args.open) {
      if (process.platform === "win32") spawn("cmd.exe", ["/d", "/c", "start", '""', url], { stdio: "ignore", windowsHide: true, detached: true }).unref();
      else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
    }
    await new Promise((resolveExit) => { api.on("exit", resolveExit); web.on("exit", resolveExit); });
    console.error("a preview server stopped; stopping the other");
    return 1;
  } finally {
    stop();
  }
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) { args[key] = next; i++; } else args[key] = true;
    } else args._.push(a);
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const command = args._[0];
  const ws = canonicalPath(args.workspace ?? DEFAULT_WORKSPACE);
  if (ws === ROOT || ws.startsWith(ROOT + sep)) throw new Error("the build workspace must be outside the copy");
  const ready = () => {
    if (!existsSync(join(ws, "node_modules"))) throw new Error("no workspace dependencies: run `install` first");
    return syncWorkspace(ws);
  };

  switch (command) {
    case "workspace":
      console.log(JSON.stringify(syncWorkspace(ws), null, 1));
      return 0;
    case "install": {
      console.log(JSON.stringify(syncWorkspace(ws), null, 1));
      if (args.cold && existsSync(join(ws, "node_modules"))) {
        rmSync(join(ws, "node_modules"), { recursive: true, force: true });
        console.log("removed the workspace node_modules for a cold install");
      }
      const flags = ["install", "--frozen-lockfile", "--config.manage-package-manager-versions=false"];
      if (args.offline) flags.push("--offline");
      const code = run("pnpm install --frozen-lockfile", pnpm(), flags, { cwd: ws, env: scrubbedEnv(ws, { guard: false }) });
      if (code === 0) {
        const lock = sha256(readFileSync(join(ws, "pnpm-lock.yaml")));
        const modules = readFileSync(join(ws, "node_modules", ".modules.yaml"), "utf8");
        console.log(JSON.stringify({ pnpm_lock_sha256: lock, modules_yaml_sha256: sha256(modules) }, null, 1));
      }
      return code;
    }
    case "contract":
      ready();
      if (args.against) return contractAgainst(ws, args.against);
      if (args.sync) return contractSync(ws, args.sync, "api");
      if (args["sync-preview"]) return contractSync(ws, args["sync-preview"], "preview");
      return contractCheck(ws);
    case "check": {
      ready();
      const env = scrubbedEnv(ws);
      // The cross-copy contract tests read the backend copy's settings and launcher. The
      // workspace has no sibling, so name the copy explicitly and say whether they ran.
      const backend = resolve(ROOT, "..", "datamatic-backend");
      const crossCopy = !args.standalone && existsSync(join(backend, "app", "config.py")) && existsSync(join(backend, "scripts", "datamatic.py"));
      if (crossCopy) env.DATAMATIC_BACKEND_ROOT = backend;
      console.log(`cross-copy contract tests: ${crossCopy ? "will run against the backend copy" : "SKIPPED (no backend copy beside this one)"}`);
      const results = {
        contract: contractCheck(ws),
        tsc: run("tsc --noEmit", bin(ws, "tsc"), ["--noEmit", "--incremental", "false"], { cwd: ws, env }),
        eslint: run("eslint", bin(ws, "eslint"), ["."], { cwd: ws, env }),
        vitest: run("vitest", bin(ws, "vitest"), ["run"], { cwd: ws, env }),
      };
      console.log(JSON.stringify({ results, cross_copy_contract: crossCopy ? "ran" : "skipped", passed: Object.values(results).every((c) => c === 0) }, null, 1));
      return Object.values(results).every((c) => c === 0) ? 0 : 1;
    }
    case "build": {
      const state = ready();
      for (const name of readdirSync(ws)) {
        if (name.startsWith(".env")) throw new Error("refusing to build: a dotenv file is in the workspace");
      }
      const env = scrubbedEnv(ws);
      rmSync(join(ws, ".next"), { recursive: true, force: true });
      const code = run("next build", bin(ws, "next"), ["build"], { cwd: ws, env });
      const eslint = run("eslint (after build)", bin(ws, "eslint"), ["."], { cwd: ws, env });
      if (code === 0) {
        const buildId = readFileSync(join(ws, ".next", "BUILD_ID"), "utf8").trim();
        // The build is of the allowlisted source only, and says so: it never claims the whole tree.
        const record = { scope: "allowlisted source", allowlist: ALLOWLIST, files: state.files, source_fingerprint: state.fingerprint, build_id: buildId };
        writeFileSync(join(ws, ".next", "datamatic-source.json"), JSON.stringify(record, null, 1));
        console.log(JSON.stringify({ build_id: buildId, scope: record.scope, files: state.files, source_fingerprint: state.fingerprint }, null, 1));
      }
      return code || eslint;
    }
    case "preview-build": {
      const state = ready();
      for (const name of readdirSync(ws)) {
        if (name.startsWith(".env")) throw new Error("refusing to build: a dotenv file is in the workspace");
      }
      const env = { ...scrubbedEnv(ws), DATAMATIC_PREVIEW_BUILD: "1" };
      rmSync(join(ws, PREVIEW_DIST), { recursive: true, force: true });
      const code = run("next build (preview)", bin(ws, "next"), ["build"], { cwd: ws, env });
      // Next.js points next-env.d.ts at the build directory it just used. Put the copy's
      // file back so the workspace still matches the source exactly.
      copyFileSync(join(ROOT, "next-env.d.ts"), join(ws, "next-env.d.ts"));
      verifyWorkspace(ws);
      if (code === 0) {
        const buildId = readFileSync(join(ws, PREVIEW_DIST, "BUILD_ID"), "utf8").trim();
        const record = { scope: "allowlisted source", build: "preview", allowlist: ALLOWLIST, files: state.files, source_fingerprint: state.fingerprint, build_id: buildId };
        writeFileSync(join(ws, PREVIEW_DIST, "datamatic-source.json"), JSON.stringify(record, null, 1));
        console.log(JSON.stringify({ build: "preview", dist: PREVIEW_DIST, build_id: buildId, files: state.files, source_fingerprint: state.fingerprint }, null, 1));
      }
      return code;
    }
    case "preview": {
      const state = ready();
      const built = currentBuild(ws, state, PREVIEW_DIST);
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("preview needs --backend-root <datamatic-backend checkout>");
      return previewServe(ws, built, args);
    }
    case "preview-journey": {
      const state = ready();
      currentBuild(ws, state, PREVIEW_DIST);
      currentBuild(ws, state);
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("preview-journey needs --backend-root <datamatic-backend checkout>");
      const runner = join(ws, "scripts", "smoke", "preview-journey.mjs");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"])];
      for (const k of ["backend-workspace", "browsers", "out"]) if (typeof args[k] === "string") pass.push(`--${k}`, resolve(args[k]));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      const result = spawnSync(process.execPath, [runner, ...pass], { cwd: ws, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    case "start": {
      const state = ready();
      // Refuse to serve a build made from different source than the copy holds now.
      const built = currentBuild(ws, state);
      console.log(`serving build ${built.build_id} of ${built.files} allowlisted files (source ${state.fingerprint.slice(0, 16)})`);
      const port = Number(args.port ?? 3100);
      const backend = process.env.DATAMATIC_BACKEND_URL;
      const backendPort = backend ? Number(new URL(backend).port || 80) : 8100;
      const env = { ...scrubbedEnv(ws, { allowPorts: [backendPort] }), NODE_ENV: "production" };
      if (backend) env.DATAMATIC_BACKEND_URL = backend;
      const origin = process.env.DATAMATIC_WEB_ORIGIN?.trim();
      if (origin) {
        if (!/^https:\/\/localhost:[0-9]{4,5}$/.test(origin)) throw new Error("DATAMATIC_WEB_ORIGIN must be https://localhost:<port>");
        env.DATAMATIC_WEB_ORIGIN = origin;
      }
      const healthCheck = process.env.DATAMATIC_HEALTH_CHECK?.trim().toLowerCase();
      if (healthCheck) {
        if (healthCheck !== "live" && healthCheck !== "ready") throw new Error("DATAMATIC_HEALTH_CHECK must be live or ready");
        env.DATAMATIC_HEALTH_CHECK = healthCheck;
      }
      console.log(`connection check: ${healthCheck === "ready" ? "readiness (data mode)" : "liveness (standalone)"}`);
      console.log(`starting the Datamatic web app on 127.0.0.1:${port} from the build workspace`);
      return run("next start", bin(ws, "next"), ["start", "-H", "127.0.0.1", "-p", String(port)], { cwd: ws, env });
    }
    case "browser": {
      ready();
      return browserSetup(ws, args);
    }
    case "smoke": {
      const state = ready();
      currentBuild(ws, state);
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("smoke needs --backend-root <datamatic-backend checkout>");
      // Run the runner from the workspace: proves the workspace carries it and its helpers.
      const runner = join(ws, "scripts", "smoke", "paired-smoke.mjs");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"])];
      for (const k of ["backend-workspace", "browsers", "out", "browser-executable"]) if (typeof args[k] === "string") pass.push(`--${k}`, resolve(args[k]));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      const result = spawnSync(process.execPath, [runner, ...pass], { cwd: ws, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    case "identity-journey": {
      // DM-04: like data-smoke, a run-owned stack (with the local issuer) driven by the
      // backend's `stack` commands; the browser is the locked headless shell, never a profile.
      const state = ready();
      currentBuild(ws, state);
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("identity-journey needs --backend-root <datamatic-backend checkout>");
      const runner = join(ws, "scripts", "smoke", "identity-journey.mjs");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"])];
      for (const k of ["backend-workspace", "browsers", "out"]) if (typeof args[k] === "string") pass.push(`--${k}`, resolve(args[k]));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      const docker = which("docker");
      if (!docker) throw new Error("identity-journey needs the local Docker CLI on PATH");
      env.PATH = [dirname(docker), env.PATH].join(process.platform === "win32" ? ";" : ":");
      for (const k of ["PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"]) if (process.env[k] !== undefined) env[k] = process.env[k];
      const result = spawnSync(process.execPath, [runner, ...pass], { cwd: ws, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    case "onboarding-journey": {
      // DM-05: the identity stack with --onboarding (empty installation, test credential
      // adapter), driven like identity-journey; see scripts/smoke/onboarding-journey.mjs.
      const state = ready();
      currentBuild(ws, state);
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("onboarding-journey needs --backend-root <datamatic-backend checkout>");
      const runner = join(ws, "scripts", "smoke", "onboarding-journey.mjs");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"])];
      for (const k of ["backend-workspace", "browsers", "out"]) if (typeof args[k] === "string") pass.push(`--${k}`, resolve(args[k]));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      const docker = which("docker");
      if (!docker) throw new Error("onboarding-journey needs the local Docker CLI on PATH");
      env.PATH = [dirname(docker), env.PATH].join(process.platform === "win32" ? ";" : ":");
      for (const k of ["PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"]) if (process.env[k] !== undefined) env[k] = process.env[k];
      const result = spawnSync(process.execPath, [runner, ...pass], { cwd: ws, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    case "workflow-journey": {
      // DM-05A: the identity stack with --workflow (a private n8n, the workflow services and a
      // simulated provider), driven like identity-journey; see scripts/smoke/workflow-journey.mjs.
      // One command from source: this build, then the backend's mirror and offline images.
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("workflow-journey needs --backend-root <datamatic-backend checkout>");
      const built = spawnSync(process.execPath, [join(ROOT, "scripts", "datamatic.mjs"), "--workspace", ws, "build"], { cwd: ROOT, stdio: "inherit" });
      if (built.status !== 0) return built.status ?? 1;
      const state = ready();
      currentBuild(ws, state);
      const runner = join(ws, "scripts", "smoke", "workflow-journey.mjs");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"]), "--frontend-fingerprint", String(state.fingerprint ?? "")];
      for (const k of ["backend-workspace", "browsers", "out"]) if (typeof args[k] === "string") pass.push(`--${k}`, resolve(args[k]));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      const docker = which("docker");
      if (!docker) throw new Error("workflow-journey needs the local Docker CLI on PATH");
      env.PATH = [dirname(docker), env.PATH].join(process.platform === "win32" ? ";" : ":");
      for (const k of ["PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"]) if (process.env[k] !== undefined) env[k] = process.env[k];
      const result = spawnSync(process.execPath, [runner, ...pass], { cwd: ws, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    case "app": {
      // The real app, by hand. Starting needs the current production build; --stop,
      // --designate and --fixtures act on the running app and need no build check.
      const acting = args.stop || args.designate || args.fixtures;
      if (!acting) {
        const state = ready();
        currentBuild(ws, state);
      }
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("app needs --backend-root <datamatic-backend checkout>");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"])];
      if (typeof args["backend-workspace"] === "string") pass.push("--backend-workspace", resolve(args["backend-workspace"]));
      for (const k of ["open", "stop", "designate"]) if (args[k]) pass.push(`--${k}`);
      if (args.fixtures) pass.push("--fixtures", String(args.fixtures));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      const docker = which("docker");
      if (!docker) throw new Error("app needs the local Docker CLI on PATH");
      env.PATH = [dirname(docker), env.PATH].join(process.platform === "win32" ? ";" : ":");
      for (const k of ["PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"]) if (process.env[k] !== undefined) env[k] = process.env[k];
      // Ctrl+C reaches the launcher too, which stops its own run; this process waits for it.
      process.on("SIGINT", () => {});
      const result = spawnSync(process.execPath, [join(ROOT, "scripts", "local-app.mjs"), ...pass], { cwd: ROOT, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    case "data-smoke": {
      // DM-02: the production build in readiness mode against a run-owned data stack
      // (containerised API, PostgreSQL, Prometheus, Grafana) driven by the backend's
      // `stack` commands. Needs the local Docker engine; see README "Data-mode smoke test".
      const state = ready();
      currentBuild(ws, state);
      if (!args["backend-root"] || args["backend-root"] === true) throw new Error("data-smoke needs --backend-root <datamatic-backend checkout>");
      const runner = join(ws, "scripts", "smoke", "data-smoke.mjs");
      const pass = ["--frontend-root", ROOT, "--workspace", ws, "--backend-root", resolve(args["backend-root"])];
      for (const k of ["backend-workspace", "browsers", "out"]) if (typeof args[k] === "string") pass.push(`--${k}`, resolve(args[k]));
      const env = scrubbedEnv(ws, { guard: false });
      delete env.NODE_OPTIONS;
      // The stack commands call the local Docker CLI: its directory, and where it finds its plugins.
      const docker = which("docker");
      if (!docker) throw new Error("data-smoke needs the local Docker CLI on PATH");
      env.PATH = [dirname(docker), env.PATH].join(process.platform === "win32" ? ";" : ":");
      for (const k of ["PROGRAMDATA", "PROGRAMFILES", "ProgramW6432"]) if (process.env[k] !== undefined) env[k] = process.env[k];
      const result = spawnSync(process.execPath, [runner, ...pass], { cwd: ws, env, stdio: "inherit" });
      return result.status ?? 1;
    }
    default:
      console.error("usage: node scripts/datamatic.mjs <workspace|install|contract|check|build|preview-build|start|preview|preview-journey|browser|smoke|data-smoke|identity-journey|onboarding-journey|workflow-journey> [--workspace DIR]");
      return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const code = main();
    if (code instanceof Promise) {
      code.then((c) => { process.exitCode = c; }, (error) => { console.error(String(error instanceof Error ? error.message : error)); process.exitCode = 1; });
    } else process.exitCode = code;
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exitCode = 1;
  }
}
