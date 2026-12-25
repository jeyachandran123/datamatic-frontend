import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { expectedBrowser, installedRevisions, shellExecutable } from "../scripts/smoke/browser.mjs";
import { classifyOutbound, parseNetstat, portIsFree, sanitise } from "../scripts/smoke/processes.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("the browser the locked Playwright expects", () => {
  it("is resolved from the installed packages, which match pnpm-lock.yaml", () => {
    const expected = expectedBrowser(ROOT);
    const locked = /\n {2}'@playwright\/test@([\d.]+)':/.exec(read("pnpm-lock.yaml"))?.[1];
    expect(expected.playwrightTest).toBe(locked);
    expect(expected.playwrightCore).toBe(locked);
    expect(expected.name).toBe("chromium-headless-shell");
    expect(expected.revision).toMatch(/^\d+$/);
    expect(expected.browserVersion).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });

  it("lives at Playwright's own layout under a project-local directory, and only that revision counts", () => {
    expect(shellExecutable("B", "1228", "win32").split(/[\\/]/)).toEqual(["B", "chromium_headless_shell-1228", "chrome-headless-shell-win64", "chrome-headless-shell.exe"]);
    expect(shellExecutable("B", "1228", "linux").split(/[\\/]/).slice(1)).toEqual(["chromium_headless_shell-1228", "chrome-headless-shell-linux64", "chrome-headless-shell"]);
    const dir = mkdtempSync(join(tmpdir(), "dm01a-browsers-"));
    try {
      for (const d of ["chromium_headless_shell-1255", "chromium-1228", "ffmpeg-1011"]) mkdirSync(join(dir, d));
      expect(installedRevisions(dir)).toEqual(["1255"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is never replaced silently: the runner reads no DM_CHROME and only uses an explicit, labelled fallback", () => {
    const runner = read("scripts/smoke/paired-smoke.mjs");
    expect(runner).not.toMatch(/process\.env\.DM_CHROME\s*(\?\?|\|\||&&)|executablePath:\s*process\.env/);
    // DM-01A: locked mode launches the lock's revision from the project-local cache by path,
    // so Playwright never resolves a browser from a per-user cache.
    expect(runner).toMatch(/const expectedExe = shellExecutable\(BROWSERS, expected\.revision\)/);
    expect(runner).toMatch(/executablePath: mode === "fallback" \? FALLBACK : expectedExe/);
    expect(runner).toMatch(/"FALLBACK"/);
    expect(runner).toMatch(/BLOCKED/);
  });
});

describe("traffic and evidence helpers", () => {
  const rows = parseNetstat([
    "  TCP    127.0.0.1:30000        0.0.0.0:0              LISTENING       10",
    "  TCP    127.0.0.1:30000        127.0.0.1:51000        ESTABLISHED     10",
    "  TCP    127.0.0.1:60083        127.0.0.1:60084        ESTABLISHED     10",
    "  TCP    127.0.0.1:60084        127.0.0.1:60083        ESTABLISHED     10",
    "  TCP    127.0.0.1:52000        127.0.0.1:31000        ESTABLISHED     10",
    "  TCP    192.168.1.5:52001      203.0.113.7:443        SYN_SENT        10",
    "  TCP    127.0.0.1:52002        127.0.0.1:31000        ESTABLISHED     99",
  ].join("\r\n"));

  it("separates inbound, in-process pairs and real outbound connections of the listening process", () => {
    const { outbound, inProcess } = classifyOutbound(rows, 30000);
    expect(inProcess.sort()).toEqual(["127.0.0.1:60083", "127.0.0.1:60084"]);
    expect(outbound).toEqual(["loopback:31000", "EXTERNAL"]);
  });

  it("finds a port in use by binding, never by connecting", async () => {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    expect(await portIsFree(port)).toBe(false);
    await new Promise<void>((r) => server.close(() => r()));
    expect(await portIsFree(port)).toBe(true);
  });

  it("removes the home directory and user name from evidence", () => {
    const home = "C:\\Users\\Synthetic.Person";
    const text = `cwd ${home}\\Projects and ${home.replace(/\\/g, "/")}/x and ${home.replace(/\\/g, "\\\\")}\\\\y, user Synthetic.Person`;
    const clean = sanitise(text, home, "Synthetic.Person");
    expect(clean).not.toMatch(/Synthetic/);
    expect(clean).toContain("<home>");
  });
});

describe("the runner is part of the source and the build workspace", () => {
  it("is mirrored into the workspace with its helpers, and is not treated as private", async () => {
    const { collect, isPrivate } = (await import("../scripts/datamatic.mjs")) as typeof import("../scripts/datamatic.mjs");
    const root = mkdtempSync(join(tmpdir(), "dm01a-copy-"));
    try {
      mkdirSync(join(root, "scripts", "smoke"), { recursive: true });
      for (const f of ["paired-smoke.mjs", "browser.mjs", "processes.mjs"]) writeFileSync(join(root, "scripts", "smoke", f), "// x\n");
      writeFileSync(join(root, "package.json"), "{}\n");
      const files = Object.keys(collect(root));
      expect(files).toEqual(expect.arrayContaining(["scripts/smoke/paired-smoke.mjs", "scripts/smoke/browser.mjs", "scripts/smoke/processes.mjs"]));
      expect(files.some((f) => isPrivate(f))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes evidence outside the source tree by default", () => {
    const runner = read("scripts/smoke/paired-smoke.mjs");
    expect(runner).toMatch(/join\(dirname\(WS\), "evidence"/);
    expect(read(".gitignore")).toMatch(/\.dm-private\//);
  });
});

describe("the runner builds from one spelling of each path (DM-04)", () => {
  it("canonicalises the drive letter and folder case, also for a folder not made yet", async () => {
    const { canonicalPath } = (await import("../scripts/datamatic.mjs")) as typeof import("../scripts/datamatic.mjs");
    const real = realpathSync.native(tmpdir());
    const flipped = real.replace(/^([A-Za-z]):/, (_, d: string) => (d === d.toUpperCase() ? d.toLowerCase() : d.toUpperCase()) + ":");
    expect(canonicalPath(flipped)).toBe(real);
    expect(canonicalPath(join(flipped, "dm04-not-made-yet"))).toBe(join(real, "dm04-not-made-yet"));
  });
});
