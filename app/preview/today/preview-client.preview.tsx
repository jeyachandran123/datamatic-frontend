"use client";

import { useState } from "react";
import { TodayView } from "@/components/today/today-view";
import { createPreviewSource } from "@/lib/today/source";

/** Preview build only: Today over the same-origin preview proxy (/api/v1/preview/*). */
export function PreviewToday() {
  const [source] = useState(() => createPreviewSource());
  return <TodayView source={source} />;
}
