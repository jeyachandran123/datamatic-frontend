// DM-03: the preview exists only in the preview build. The normal build routes no preview
// page or proxy, no normal route imports preview code, the frontend source holds no fixture
// data, and the preview proxy forwards only the three contract calls.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { previewTarget } from "@/lib/server/preview-proxy-policy";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else out.push(relative(ROOT, full).split("\\").join("/"));
  }
  return out;
}

async function loadConfig(preview: boolean) {
  vi.resetModules();
  vi.stubEnv("DATAMATIC_PREVIEW_BUILD", preview ? "1" : "");
  const mod = await import("../next.config");
  vi.unstubAllEnvs();
  return mod;
}

describe("build switch", () => {
  it("the normal build routes no preview file and writes to .next", async () => {
    const { default: config } = await loadConfig(false);
    expect(config.pageExtensions).toEqual(["tsx", "ts", "jsx", "js"]);
    expect(config.distDir).toBe(".next");
    // A file named page.preview.tsx has the basename "page.preview" here: not a route.
    expect(config.pageExtensions?.some((e) => e.includes("preview"))).toBe(false);
  });

  it("only the preview build adds the preview suffixes, in its own directory", async () => {
    const { default: config } = await loadConfig(true);
    expect(config.pageExtensions?.slice(0, 2)).toEqual(["preview.tsx", "preview.ts"]);
    expect(config.distDir).toBe(".next-preview");
  });

  it("only exactly '1' switches it on", async () => {
    for (const value of ["true", "yes", "0", " 1"]) {
      vi.resetModules();
      vi.stubEnv("DATAMATIC_PREVIEW_BUILD", value);
      const { default: config } = await import("../next.config");
      vi.unstubAllEnvs();
      expect(config.distDir).toBe(".next");
    }
  });
});

describe("preview files", () => {
  const app = files(join(ROOT, "app"));

  it("are named *.preview.* and live only under app/preview and app/api/v1/preview", () => {
    const preview = app.filter((f) => /\.preview\.tsx?$/.test(f)).sort();
    expect(preview).toEqual([
      "app/api/v1/preview/[...path]/route.preview.ts",
      "app/preview/today/page.preview.tsx",
      "app/preview/today/preview-client.preview.tsx",
    ]);
    for (const f of app.filter((f) => f.startsWith("app/preview/") || f.startsWith("app/api/v1/"))) {
      expect(f, `${f} would be routed by the normal build`).toMatch(/\.preview\.tsx?$/);
    }
  });

  it("are imported by nothing outside the preview", () => {
    const sources = [...files(join(ROOT, "app")), ...files(join(ROOT, "components")), ...files(join(ROOT, "lib"))]
      .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.preview\.tsx?$/.test(f));
    for (const f of sources) {
      const text = readFileSync(join(ROOT, f), "utf8");
      expect(text, f).not.toMatch(/from\s+["'][^"']*\.preview["']/);
      expect(text, f).not.toMatch(/from\s+["']@\/app\/preview/);
    }
  });

  // DM-04: the normal /today renders Today for the signed-in employee, through the production
  // source only. The page holds no data and never reaches the preview source or proxy.
  it("the normal /today page renders the signed-in source, never the preview", () => {
    const page = readFileSync(join(ROOT, "app/(app)/today/page.tsx"), "utf8");
    expect(page).not.toMatch(/createPreviewSource|api\/v1\/preview/);
    const signedIn = readFileSync(join(ROOT, "components/today/signed-in-today.tsx"), "utf8");
    expect(signedIn).toContain("createSignedInSource");
    expect(signedIn).not.toMatch(/createPreviewSource|api\/v1\/preview|preview\./);
    const source = readFileSync(join(ROOT, "lib/today/signed-in-source.ts"), "utf8");
    expect(source).toContain("@/lib/api/generated/datamatic-api");
    expect(source).not.toMatch(/datamatic-preview-api|api\/v1\/preview/);
  });
});

describe("no fixture data in the web app's source", () => {
  it("holds none of the synthetic sample's records, figures or identity", () => {
    const markers = ["TP-0118", "PO-1182", "GR-2207", "MSG-3041", "CHK-014", "STK-042", "Tampines", "Jurong", "Woodlands", "Sample manager", "12480", "12,480", "dm03-synthetic"];
    const sources = [...files(join(ROOT, "app")), ...files(join(ROOT, "components")), ...files(join(ROOT, "lib")), ...files(join(ROOT, "public"))];
    for (const f of sources) {
      const text = readFileSync(join(ROOT, f), "utf8");
      for (const m of markers) expect(text.includes(m), `${m} in ${f}`).toBe(false);
    }
  });
});

describe("preview proxy allowlist", () => {
  const q = (s: string) => new URLSearchParams(s);
  it("forwards the three contract calls with their own query keys", () => {
    expect(previewTarget("GET", ["outlets"], q(""))).toBe("/api/v1/preview/outlets");
    expect(previewTarget("GET", ["today"], q("outlet_id=outlet-a"))).toBe("/api/v1/preview/today?outlet_id=outlet-a");
    expect(previewTarget("GET", ["today", "evidence"], q("outlet_id=a&trading_date=2027-01-18&snapshot_id=snap-a-r1&subject=metric:net_sales")))
      .toBe("/api/v1/preview/today/evidence?outlet_id=a&trading_date=2027-01-18&snapshot_id=snap-a-r1&subject=metric%3Anet_sales");
  });
  it("refuses everything else", () => {
    expect(previewTarget("POST", ["today"], q("outlet_id=a"))).toBeNull();
    expect(previewTarget("GET", ["scenario"], q(""))).toBeNull();
    expect(previewTarget("GET", ["..", "..", "harness", "v1", "requests"], q(""))).toBeNull();
    expect(previewTarget("GET", ["harness", "v1", "reset"], q(""))).toBeNull();
    expect(previewTarget("GET", ["constructor"], q(""))).toBeNull();
    expect(previewTarget("GET", ["today"], q("outlet_id=a&debug=1"))).toBeNull();
    expect(previewTarget("GET", ["today"], q("outlet_id=a&outlet_id=b"))).toBeNull();
    expect(previewTarget("GET", ["today"], q("outlet_id=a%20b"))).toBeNull();
    expect(previewTarget("GET", ["today"], q(`outlet_id=${"a".repeat(101)}`))).toBeNull();
    expect(previewTarget("GET", ["outlets"], q("x=1"))).toBeNull();
  });
});
