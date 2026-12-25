"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/app/providers";

type Resolved = "light" | "dark";

function readResolved(): Resolved {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

/** Switches between the light and dark themes; the choice is kept with the app's other settings. */
export function ThemeToggle() {
  const { setTheme } = useTheme();
  const [resolved, setResolved] = useState<Resolved | null>(null);

  useEffect(() => {
    setResolved(readResolved());
    const observer = new MutationObserver(() => setResolved(readResolved()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  const next: Resolved = resolved === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="dm-icon-btn"
      onClick={() => setTheme(next)}
      aria-label={resolved === null ? "Switch theme" : `Use ${next} theme`}
      title={resolved === null ? "Switch theme" : `Use ${next} theme`}
      data-testid="theme-toggle"
    >
      {resolved === "dark" ? <Sun className="size-5" aria-hidden="true" /> : <Moon className="size-5" aria-hidden="true" />}
    </button>
  );
}
