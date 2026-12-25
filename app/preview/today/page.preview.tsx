/**
 * DM-03 preview page: /preview/today. Routed only in the preview build (see next.config.ts):
 * the normal build ignores files named page.preview.tsx, so it has no such page.
 *
 * Every figure comes from the backend's local preview harness through the same-origin
 * preview proxy. This file holds no data, no identity and no switch: the harness's fixed
 * synthetic scope decides what the sample viewer may see.
 */

import type { Metadata } from "next";
import { Suspense } from "react";
import { PreviewToday } from "./preview-client.preview";

export const metadata: Metadata = {
  title: "Today (sample preview)",
  robots: { index: false, follow: false },
};

export default function PreviewTodayPage() {
  return (
    <Suspense fallback={null}>
      <PreviewToday />
    </Suspense>
  );
}
