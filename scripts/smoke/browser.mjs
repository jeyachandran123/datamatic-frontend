// Which browser the locked Playwright expects, and where a project-local install keeps it.
// Node standard library only. Nothing here downloads anything.

import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SHELL = "chromium-headless-shell";

/** The Playwright packages the workspace's lockfile installed, resolved the way Node would. */
export function resolvePlaywright(ws) {
  const fromWorkspace = createRequire(join(ws, "package.json"));
  const testPackage = fromWorkspace.resolve("@playwright/test/package.json");
  const playwrightPackage = createRequire(testPackage).resolve("playwright/package.json");
  const corePackage = createRequire(playwrightPackage).resolve("playwright-core/package.json");
  const version = (p) => JSON.parse(readFileSync(p, "utf8")).version;
  return {
    test: version(testPackage),
    playwright: version(playwrightPackage),
    core: version(corePackage),
    coreDir: dirname(corePackage),
    load: () => fromWorkspace("@playwright/test"),
  };
}

/** The headless shell revision and browser version this Playwright was built against. */
export function expectedBrowser(ws) {
  const pw = resolvePlaywright(ws);
  const { browsers } = JSON.parse(readFileSync(join(pw.coreDir, "browsers.json"), "utf8"));
  const entry = browsers.find((b) => b.name === SHELL);
  if (!entry) throw new Error(`playwright-core ${pw.core} lists no ${SHELL}`);
  return { playwrightTest: pw.test, playwrightCore: pw.core, name: SHELL, revision: String(entry.revision), browserVersion: entry.browserVersion };
}

/** Where `playwright install` puts that revision under a given browsers directory. */
export function shellExecutable(browsersDir, revision, platform = process.platform, arch = process.arch) {
  const parts =
    platform === "win32" ? ["chrome-headless-shell-win64", "chrome-headless-shell.exe"]
      : platform === "darwin" ? [arch === "arm64" ? "chrome-headless-shell-mac-arm64" : "chrome-headless-shell-mac-x64", "chrome-headless-shell"]
        : ["chrome-headless-shell-linux64", "chrome-headless-shell"];
  return join(browsersDir, `chromium_headless_shell-${revision}`, ...parts);
}

/** Headless shell revisions present under a browsers directory. */
export function installedRevisions(browsersDir) {
  if (!existsSync(browsersDir)) return [];
  return readdirSync(browsersDir)
    .map((d) => /^chromium_headless_shell-(\d+)$/.exec(d)?.[1])
    .filter(Boolean)
    .sort();
}

/** The project-local browsers directory for a build workspace: beside it, never in source. */
export const defaultBrowsersDir = (ws) => join(dirname(ws), "playwright-browsers");
