import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_BACKEND_URL, SESSION_COOKIE, SIGN_IN_COOKIE, backendUrl } from "@/lib/server/session-config";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
// The check command names the backend copy; run beside it, the sibling folder is used.
const SIBLING_BACKEND = process.env.DATAMATIC_BACKEND_ROOT ?? join(ROOT, "..", "datamatic-backend");

/** Synthetic markers in the shape of the previous product's settings. They must never be read. */
const LEGACY_ENV = {
  ATLAS_BACKEND_URL: "http://legacy-backend.invalid:8000",
  NEXT_PUBLIC_API_BASE_URL: "http://legacy-api.invalid/api/v1",
  NEXT_PUBLIC_FIREBASE_API_KEY: "legacy-synthetic-key",
};

describe("session configuration", () => {
  beforeEach(() => {
    for (const [k, v] of Object.entries(LEGACY_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("DATAMATIC_BACKEND_URL", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  // DM-04: the company session replaces DM-01's refresh-token cookie. The cookie is host-only
  // (__Host-), and the only route page scripts can call about it never returns a credential.
  it("uses one Datamatic-only, host-only session cookie", () => {
    expect(SESSION_COOKIE).toBe("__Host-datamatic_session");
    expect(SIGN_IN_COOKIE).toBe("__Host-datamatic_signin");
  });

  it("falls back to the loopback Datamatic API, never to a legacy variable", () => {
    expect(backendUrl()).toBe("http://127.0.0.1:8100");
    expect(DEFAULT_BACKEND_URL).toBe("http://127.0.0.1:8100");
  });

  it("reads DATAMATIC_BACKEND_URL when it is set", () => {
    vi.stubEnv("DATAMATIC_BACKEND_URL", "http://127.0.0.1:9100/");
    expect(backendUrl()).toBe("http://127.0.0.1:9100");
  });

  it("does not accept the legacy or DM-01 cookies as a session, with zero upstream calls", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await import("@/app/api/auth/session/route");
    const req = new NextRequest("https://localhost:3100/api/auth/session", {
      headers: { cookie: "atlas_refresh_token=legacy-synthetic; datamatic_refresh_token=dm01-synthetic" },
    });
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("has no refresh route any more", () => {
    expect(existsSync(join(ROOT, "app", "api", "auth", "refresh", "route.ts"))).toBe(false);
  });

  it("proxies allowed /api/backend/* calls to the Datamatic API only", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await import("@/app/api/backend/[...path]/route");
    const req = new NextRequest("https://localhost:3100/api/backend/outlets", {
      headers: { cookie: `__Host-datamatic_session=${"s".repeat(43)}` },
    });
    await GET(req, { params: Promise.resolve({ path: ["outlets"] }) });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8100/api/v1/outlets", expect.anything());
  });

  it("never hands a session credential back to page scripts", async () => {
    const route = await import("@/app/api/auth/session/route");
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k))).toEqual(["GET"]);
    const source = readFileSync(join(ROOT, "app", "api", "auth", "session", "route.ts"), "utf8");
    expect(source).not.toMatch(/session_token|Set-Cookie.*json/i);
  });
});

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", ".dm-private", "tests"].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx|css)$/.test(name)) out.push(full);
  }
  return out;
}

describe("first-party source", () => {
  it("reads no legacy variables, cookies or storage keys", () => {
    const legacy = /ATLAS_|atlas_refresh_token|atlas-theme|atlas-ui-prefs|unityworks-(upload-confirm|workspace)|NEXT_PUBLIC_(API_BASE_URL|STREAM_BASE_URL|FIREBASE_|MICROSOFT_TENANT)/;
    const hits = ["app", "components", "lib", "types"]
      .flatMap((d) => sourceFiles(join(ROOT, d)))
      .filter((f) => legacy.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(hits).toEqual([]);
  });
});

describe.skipIf(!existsSync(join(SIBLING_BACKEND, "app", "config.py")))("contract with datamatic-backend", () => {
  const config = () => readFileSync(join(SIBLING_BACKEND, "app", "config.py"), "utf8");

  it("targets the port the backend listens on by default", () => {
    const port = /app_port: int = (\d+)/.exec(config())?.[1];
    expect(new URL(DEFAULT_BACKEND_URL).port).toBe(port);
  });

  it("is the origin the backend allows and redirects back to", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const devPort = /-p (\d+)/.exec(pkg.scripts.dev ?? "")?.[1];
    const origin = `http://localhost:${devPort}`;
    expect(/cors_origins: str = "([^"]*)"/.exec(config())?.[1]?.split(",")).toContain(origin);
    expect(/frontend_url: str = "([^"]*)"/.exec(config())?.[1]).toBe(origin);
  });

  // DM-01: the supported launcher starts the API on the same port the frontend targets.
  it("targets the port the supported backend launcher uses by default", () => {
    const launcher = readFileSync(join(SIBLING_BACKEND, "scripts", "datamatic.py"), "utf8");
    const port = /add_argument\("--port", type=int, default=(\d+)\)/.exec(launcher)?.[1];
    expect(port).toBeDefined();
    expect(new URL(DEFAULT_BACKEND_URL).port).toBe(port);
  });

  it("leaves no legacy hosts in the backend's default origins", () => {
    expect(/cors_origins: str = "([^"]*)"/.exec(config())?.[1]).not.toMatch(/atlas|vercel\.app/i);
  });
});
