// DM-01: the active route set and module graph, the protected shell, the password toggle,
// the build workspace and the egress guard. Server rendering and fixtures only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/today",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

afterEach(() => {
  vi.unstubAllGlobals();
});

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else out.push(relative(ROOT, full).split("\\").join("/"));
  }
  return out;
}

describe("the active route set", () => {
  it("serves exactly Datamatic's pages and route handlers", () => {
    const routes = files(join(ROOT, "app"))
      .filter((f) => /\/(page|route|layout)\.tsx?$/.test(f))
      .sort();
    expect(routes).toEqual([
      "app/(app)/connections/workflow-health/page.tsx", // DM-05A
      "app/(app)/layout.tsx",
      "app/(app)/setup/page.tsx",
      "app/(app)/today/page.tsx",
      "app/(auth)/layout.tsx",
      "app/(auth)/login/page.tsx",
      // DM-04: company sign-in through the web server (code flow, host-only session cookie).
      // DM-01's refresh route is gone; the session route now reports the signed-in employee.
      "app/api/auth/callback/route.ts",
      "app/api/auth/login/route.ts",
      "app/api/auth/logout/route.ts",
      "app/api/auth/session/route.ts",
      "app/api/backend/[...path]/route.ts",
      "app/api/health/live/route.ts",
      // DM-02: data-mode readiness (404 unless DATAMATIC_HEALTH_CHECK=ready).
      "app/api/health/ready/route.ts",
      "app/layout.tsx",
      "app/page.tsx",
    ]);
  });

  /** Every first-party module the active routes can load, following "@/..." and relative imports. */
  function activeGraph(): Set<string> {
    const seen = new Set<string>();
    const queue = files(join(ROOT, "app")).filter((f) => /\.tsx?$/.test(f));
    const resolveImport = (from: string, spec: string): string | null => {
      const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") ? resolve(ROOT, dirname(from), spec) : null;
      if (!base) return null;
      for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
        if (existsSync(c) && statSync(c).isFile()) return relative(ROOT, c).split("\\").join("/");
      }
      return null;
    };
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)) {
        const target = resolveImport(file, m[1]!);
        if (target && !seen.has(target)) queue.push(target);
      }
    }
    return seen;
  }

  it("imports nothing from the inherited assistant", () => {
    const graph = [...activeGraph()];
    const assistant = graph.filter((f) =>
      /^(legacy\/|components\/(chat|knowledge|layout|plugins|repo|skills|workspace|command|citations)\/|lib\/voice\/|lib\/api\/(chat|repos|plugins|skills|voice|search|knowledge|library|workspace|git|files|viewer)\.ts|lib\/hooks\/use-(chat|repos|plugins|skills|voice-input|search|library|workspace|chat-image)\.ts|lib\/stores\/(chat|voice|workspace|operations|viewer|upload-confirm)-store\.ts)/.test(f),
    );
    expect(assistant).toEqual([]);
    expect(graph).toContain("lib/api/generated/datamatic-api.ts");
  });

  it("names no assistant capability in the active pages' text", () => {
    const text = [...activeGraph()]
      .filter((f) => f.startsWith("app/") || f.startsWith("components/shell/") || f.startsWith("components/auth/"))
      // Source comments that explain what was removed are not page text; strip them.
      .map((f) => readFileSync(join(ROOT, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""))
      .join("\n");
    expect(text).not.toMatch(/coding assistant|repositor(y|ies)|plugin|api key|voice|Create an account|\/register\b|\/chat\b/i);
  });
});

describe("the Check connection action", () => {
  it("is a named button tied to a polite status region, and never uses `disabled` (which drops focus)", async () => {
    const { ConnectionCheck } = await import("@/components/auth/connection-check");
    const html = renderToStaticMarkup(<ConnectionCheck />);
    expect(html).toMatch(/<button type="button" aria-disabled="false" aria-describedby="connection-status"[^>]*>Check connection<\/button>/);
    expect(html).toContain('id="connection-status" role="status" aria-live="polite"');
    expect(html).not.toMatch(/<button[^>]*\sdisabled[=\s>]/);
    const source = readFileSync(join(ROOT, "components", "auth", "connection-check.tsx"), "utf8");
    expect(source).not.toMatch(/\sdisabled=\{/);
  });
});

describe("the protected shell", () => {
  // Compile the layout's module graph once, outside any test's 5 s budget (see sign-in tests).
  beforeAll(async () => {
    await import("@/app/(app)/layout");
    await import("@/app/(app)/today/page");
  }, 60_000);

  it("renders nothing protected until the session is confirmed", async () => {
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { default: ProtectedLayout } = await import("@/app/(app)/layout");
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ProtectedLayout>
          <p>synthetic-protected-marker</p>
        </ProtectedLayout>
      </QueryClientProvider>,
    );
    expect(html).not.toContain("synthetic-protected-marker");
    expect(html).toContain("Checking your session");
  });

  // DM-04: the signed-in frame is Today's own (rail, top bar, outlet selector), with sign-out
  // in the navigation. DM-01's separate header shell is gone.
  it("offers sign-out in Datamatic's own navigation once signed in (isolated fixture)", async () => {
    const { Rail } = await import("@/components/today/shell");
    const html = renderToStaticMarkup(
      <Rail viewer={{ display_name: "Synthetic Viewer", role: "Outlet manager" }} signOut={{ onSignOut: () => {}, signingOut: false }} />,
    );
    expect(html).toContain("Datamatic");
    expect(html).toMatch(/<button type="button" class="dm-nav-link dm-signout"[^>]*>.*Sign out<\/button>/);
    expect(html).toContain('aria-label="Workspace"');
    expect(html).not.toMatch(/chat|repositor|plugin|voice|api key|search|library|skills/i);
  });

  it("lands a signed-in visit on /today, which renders the signed-in Today", async () => {
    const page = readFileSync(join(ROOT, "app/page.tsx"), "utf8");
    expect(page).toContain('redirect("/today")');
    const today = readFileSync(join(ROOT, "app/(app)/today/page.tsx"), "utf8");
    expect(today).toContain("<SignedInToday />");
  });
});

/** WCAG relative luminance contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("the show-password toggle", () => {
  it("is a named, stateful button with its own focus ring", async () => {
    const { PasswordInput } = await import("@/components/auth/password-input");
    const html = renderToStaticMarkup(<PasswordInput id="pw" />);
    expect(html).toContain('aria-label="Show password"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('type="button"');
    expect(html).toContain("password-toggle");
    expect(html).toContain("color:var(--text-secondary)");
    expect(readFileSync(join(ROOT, "app/globals.css"), "utf8")).toMatch(/\.password-toggle:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });

  it("reaches at least 3:1 against the field in both themes, resting and hovered", () => {
    const css = readFileSync(join(ROOT, "app/globals.css"), "utf8");
    const theme = (name: string) => {
      const block = new RegExp(`\\[data-theme="${name}"\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(css)![1]!;
      const token = (t: string) => new RegExp(`--${t}:\\s*(#[0-9a-fA-F]{6})`).exec(block)![1]!;
      return { icon: token("text-secondary"), field: token("surface-2"), hover: token("surface-3") };
    };
    for (const name of ["dark", "light"]) {
      const t = theme(name);
      expect(contrast(t.icon, t.field)).toBeGreaterThanOrEqual(3);
      expect(contrast(t.icon, t.hover)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("the build workspace (scripts/datamatic.mjs)", () => {
  async function load() {
    return import("../scripts/datamatic.mjs");
  }
  function fakeCopy(): string {
    const root = mkdtempSync(join(tmpdir(), "dm01-copy-"));
    const put = (rel: string, text = "x\n") => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    for (const f of ["app/page.tsx", "lib/a.ts", "package.json", "pnpm-lock.yaml", "contracts/datamatic-api.json",
      ".env", ".env.local", ".env.production", "app/.env.local", "lib/key.pem", "tsconfig.tsbuildinfo",
      "node_modules/x/index.js", ".next/BUILD_ID", ".dm-private/x.png", "docs/notes.md"]) put(f);
    return root;
  }

  it("mirrors only allowlisted, non-private source", async () => {
    const { collect } = await load();
    const root = fakeCopy();
    try {
      expect(Object.keys(collect(root)).sort()).toEqual(["app/page.tsx", "contracts/datamatic-api.json", "lib/a.ts", "package.json", "pnpm-lock.yaml"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a link that escapes the copy", async () => {
    const { collect } = await load();
    const root = fakeCopy();
    const outside = mkdtempSync(join(tmpdir(), "dm01-outside-"));
    try {
      const { symlinkSync } = await import("node:fs");
      symlinkSync(outside, join(root, "lib", "escape"), "junction");
      expect(() => collect(root)).toThrow(/escapes the copy/);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("detects a workspace that no longer matches the copy", async () => {
    const { syncWorkspace, verifyWorkspace } = await load();
    const root = fakeCopy();
    const ws = mkdtempSync(join(tmpdir(), "dm01-ws-"));
    try {
      const first = syncWorkspace(ws, root);
      writeFileSync(join(root, "lib", "a.ts"), "changed\n");
      expect(() => verifyWorkspace(ws, root)).toThrow(/1 changed/);
      expect(syncWorkspace(ws, root).fingerprint).not.toBe(first.fingerprint);
      expect(existsSync(join(ws, ".env.local"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("DM-05R-F overlapping commands: leaves an unchanged workspace manifest alone and swaps a changed one in whole", async () => {
    const { syncWorkspace } = await load();
    const root = fakeCopy();
    const ws = mkdtempSync(join(tmpdir(), "dm01-ws-"));
    try {
      syncWorkspace(ws, root);
      const manifest = join(ws, ".datamatic-workspace.json");
      const before = statSync(manifest, { bigint: true });
      syncWorkspace(ws, root);
      const same = statSync(manifest, { bigint: true });
      expect([same.ino, same.mtimeNs]).toEqual([before.ino, before.mtimeNs]);
      writeFileSync(join(root, "lib", "a.ts"), "changed\n");
      syncWorkspace(ws, root);
      // A different file took its place: nothing was rewritten under a reader.
      expect(statSync(manifest, { bigint: true }).ino).not.toBe(before.ino);
      expect(readdirSync(ws).filter((f) => f.startsWith(".datamatic-workspace"))).toEqual([".datamatic-workspace.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("the egress guard (controlled fixtures)", () => {
  it("refuses external and unlisted loopback traffic, allows a test-owned port, and records each attempt", async () => {
    const server = createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const owned = (server.address() as { port: number }).port;
    const dir = mkdtempSync(join(tmpdir(), "dm01-guard-"));
    const log = join(dir, "guard.jsonl");
    const probe = `
      const net = require("node:net"), dns = require("node:dns");
      const attempt = (opts) => new Promise((r) => { const s = net.connect(opts); s.on("connect", () => { s.destroy(); r("connected"); }); s.on("error", (e) => r(e.code)); });
      (async () => {
        const out = [];
        out.push(await attempt({ host: "203.0.113.7", port: 9 }));
        out.push(await attempt({ host: "127.0.0.1", port: ${owned + 1 === 65536 ? owned - 1 : owned + 1} }));
        out.push(await attempt({ host: "127.0.0.1", port: ${owned} }));
        out.push(await new Promise((r) => dns.lookup("datamatic-guard.invalid", (e) => r(e ? e.code : "resolved"))));
        out.push(await fetch("http://203.0.113.7:80/").then(() => "fetched", (e) => (e.cause && e.cause.code) || e.name));
        console.log(JSON.stringify(out));
      })();`;
    try {
      const result = spawnSync(process.execPath, ["--require", join(ROOT, "scripts", "egress-guard.cjs"), "-e", probe], {
        // Port 80 on TEST-NET-3, not port 9: fetch blocks port 9 itself before any socket opens.
        env: { SYSTEMROOT: process.env.SYSTEMROOT ?? "", DATAMATIC_ALLOW_PORTS: String(owned), DATAMATIC_GUARD_LOG: log } as unknown as NodeJS.ProcessEnv,
        encoding: "utf8",
      });
      expect(JSON.parse(result.stdout.trim())).toEqual(["ECONNREFUSED", "ECONNREFUSED", "connected", "ENOTFOUND", "ECONNREFUSED"]);
      const entries = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(entries.map((e) => `${e.kind}:${e.target}:${e.verdict}`)).toEqual([
        "loaded:process:guarded",
        "connect:external:refused", "connect:loopback:refused", "connect:loopback:allowed", "dns:external:refused", "connect:external:refused",
      ]);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
