import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

// DM-01: the layout no longer uses next/font (system fonts), so nothing needs mocking for it.
vi.mock("next/navigation", () => ({
  usePathname: () => "/today",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

import { BRAND, STORAGE_KEYS, storageKey } from "@/lib/brand";
import { BrandLockup, BrandMark } from "@/components/brand/brand-mark";

const LEGACY = /atlas|unity\s?works|datmatic/i;

describe("product identity", () => {
  it("names the product Datamatic", () => {
    expect(BRAND.name).toBe("Datamatic");
    expect(BRAND.slug).toBe("datamatic");
  });

  it("keeps every user-facing brand string free of legacy names", () => {
    for (const value of Object.values(BRAND)) expect(value).not.toMatch(LEGACY);
  });

  it("puts every persisted browser key in the datamatic namespace", () => {
    expect(storageKey("x")).toBe("datamatic-x");
    expect(STORAGE_KEYS).toEqual({
      theme: "datamatic-theme",
      uiPrefs: "datamatic-ui-prefs",
      uploadConfirm: "datamatic-upload-confirm",
      workspace: "datamatic-workspace",
    });
  });
});

describe("root layout metadata", () => {
  // Compile the layout and shell once, outside any test's 5 s budget (see sign-in tests).
  beforeAll(async () => {
    await import("@/app/layout");
    await import("@/components/today/shell");
  }, 60_000);

  it("titles every page with Datamatic", async () => {
    const { metadata } = await import("@/app/layout");
    expect(metadata.title).toEqual({ default: "Datamatic", template: "%s · Datamatic" });
    expect(metadata.applicationName).toBe("Datamatic");
    expect(String(metadata.description)).not.toMatch(LEGACY);
  });

  it("reads the saved theme from the Datamatic key before first paint", async () => {
    const { default: RootLayout } = await import("@/app/layout");
    const html = renderToStaticMarkup(<RootLayout>{null}</RootLayout>);
    expect(html).toContain('localStorage.getItem("datamatic-theme")');
    expect(html).not.toMatch(LEGACY);
  });
});

describe("rendered brand surfaces", () => {
  it("shows the Datamatic name in the sign-in lockup", () => {
    const html = renderToStaticMarkup(<BrandLockup subtitle="Internal workspace" />);
    expect(html).toContain(">Datamatic<");
    expect(html).toContain("Internal workspace");
    expect(html).not.toMatch(LEGACY);
  });

  it("keeps the mark decorative so the visible name is what assistive tech reads", () => {
    const html = renderToStaticMarkup(<BrandMark size={28} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("width:28px");
  });

  // DM-04: the signed-in frame is Today's rail (DM-01's header shell is gone).
  it("shows Datamatic in the signed-in navigation", async () => {
    const { Rail } = await import("@/components/today/shell");
    const html = renderToStaticMarkup(<Rail viewer={null} signOut={{ onSignOut: () => {}, signingOut: false }} />);
    expect(html).toContain("Datamatic");
    expect(html).toContain(">Sign out<");
    expect(html).not.toMatch(LEGACY);
  });

  it("describes Datamatic without claiming an unshipped feature", () => {
    expect(BRAND.description).toBe("Datamatic is the company’s internal operations assistant.");
  });

  it("loads no web font from a third party", () => {
    const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    expect(layout).not.toContain("next/font/google");
    expect(css).not.toMatch(/fonts\.googleapis|fonts\.gstatic|@import\s+url\(\s*["']?https?:/);
  });

  it("ships a Datamatic favicon", () => {
    const svg = readFileSync(new URL("../app/icon.svg", import.meta.url), "utf8");
    expect(svg).toContain("<title>Datamatic</title>");
    expect(svg).not.toMatch(LEGACY);
  });
});
