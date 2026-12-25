// Types for scripts/smoke/browser.mjs, so TypeScript tests can import it under `strict`.
export const SHELL: "chromium-headless-shell";
export interface ExpectedBrowser { playwrightTest: string; playwrightCore: string; name: string; revision: string; browserVersion: string }
export function resolvePlaywright(ws: string): { test: string; playwright: string; core: string; coreDir: string; load: () => unknown };
export function expectedBrowser(ws: string): ExpectedBrowser;
export function shellExecutable(browsersDir: string, revision: string, platform?: string, arch?: string): string;
export function installedRevisions(browsersDir: string): string[];
export function defaultBrowsersDir(ws: string): string;
