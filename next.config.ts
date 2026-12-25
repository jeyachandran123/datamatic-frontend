import type { NextConfig } from "next";

/**
 * DM-03 preview build switch. Preview-only routes are named `page.preview.tsx` and
 * `route.preview.ts`; only a build made with DATAMATIC_PREVIEW_BUILD=1 (the runner's
 * `preview-build`) treats those suffixes as routes, and it writes to its own directory.
 * The normal build never routes them, so it ships no preview page and no preview proxy,
 * whatever is set at run time: the switch is read when the build is made.
 */
export const PREVIEW_BUILD = process.env.DATAMATIC_PREVIEW_BUILD === "1";

export const NORMAL_PAGE_EXTENSIONS = ["tsx", "ts", "jsx", "js"];
export const PREVIEW_PAGE_EXTENSIONS = ["preview.tsx", "preview.ts", ...NORMAL_PAGE_EXTENSIONS];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  pageExtensions: PREVIEW_BUILD ? PREVIEW_PAGE_EXTENSIONS : NORMAL_PAGE_EXTENSIONS,
  distDir: PREVIEW_BUILD ? ".next-preview" : ".next",

  experimental: {
    optimizePackageImports: ["lucide-react", "@radix-ui/react-icons"],
  },
};

export default nextConfig;
