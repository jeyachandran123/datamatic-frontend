"use client";

import { useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CalendarDays, ChevronDown, ClipboardList, Loader2, LogOut, Menu, Waypoints, X } from "lucide-react";
import { DatamaticGlyph } from "@/components/brand/brand-mark";
import { ThemeToggle } from "@/components/today/theme-toggle";
import type { OutletsView } from "@/lib/today/source";
import { BRAND } from "@/lib/brand";

export const SECTIONS = [
  { id: "performance", label: "Performance" },
  { id: "attention", label: "Needs attention" },
] as const;

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
}

/** Moves to an in-page section and gives it focus, so keyboard and screen reader users land there too. */
export function goToSection(id: string): void {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  target.focus({ preventScroll: true });
  const url = new URL(window.location.href);
  url.hash = id;
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/** DM-04: present only for a signed-in employee; the preview has no session to end. */
export interface SignOutControl {
  onSignOut: () => void;
  signingOut: boolean;
}

type Viewer = OutletsView["viewer"];

/** DM-05A: the page the navigation is drawn on, with its own sections. Today unless given. */
export interface NavPage {
  id: "today" | "workflows";
  sections: readonly { id: string; label: string }[];
}
const TODAY_PAGE: NavPage = { id: "today", sections: SECTIONS };

interface NavProps {
  viewer: Viewer | null;
  signOut?: SignOutControl;
  setup?: boolean;
  /** DM-05A: offered to people who may observe workflows; the server decides. */
  workflows?: boolean;
  page?: NavPage;
}

function NavBody({ viewer, onSection, signOut, setup, workflows, page = TODAY_PAGE }: NavProps & { onSection: (id: string) => void }) {
  const toTop = (e: { preventDefault: () => void }) => { e.preventDefault(); onSection("main"); };
  return (
    <div className="dm-nav-body">
      <div className="dm-brand">
        <span className="dm-brand-tile"><DatamaticGlyph size={16} /></span>
        {BRAND.name}
      </div>
      <nav aria-label="Workspace" className="dm-nav-section">
        <p className="dm-nav-heading">Workspace</p>
        {page.id === "today" ? (
          <a className="dm-nav-link" href="#main" aria-current="page" onClick={toTop}>
            <CalendarDays className="size-4" aria-hidden="true" /> Today
          </a>
        ) : (
          <a className="dm-nav-link" href="/today">
            <CalendarDays className="size-4" aria-hidden="true" /> Today
          </a>
        )}
        {/* DM-05: only for people whose access includes part of setup; the server decides. */}
        {setup && (
          <a className="dm-nav-link" href="/setup" data-testid="nav-setup">
            <ClipboardList className="size-4" aria-hidden="true" /> Setup
          </a>
        )}
        {workflows && (
          <a className="dm-nav-link" href={page.id === "workflows" ? "#main" : "/connections/workflow-health"} aria-current={page.id === "workflows" ? "page" : undefined}
            onClick={page.id === "workflows" ? toTop : undefined} data-testid="nav-workflows">
            <Waypoints className="size-4" aria-hidden="true" /> Workflow health
          </a>
        )}
      </nav>
      <nav aria-label="On this page" className="dm-nav-section">
        <p className="dm-nav-heading">On this page</p>
        {page.sections.map((s) => (
          <a key={s.id} className="dm-nav-link dm-nav-sub" href={`#${s.id}`} onClick={(e) => { e.preventDefault(); onSection(s.id); }}>
            {s.label}
          </a>
        ))}
      </nav>
      {viewer && (
        <div className="dm-viewer">
          <span className="dm-avatar" aria-hidden="true">{initials(viewer.display_name)}</span>
          <span className="min-w-0">
            <span className="dm-viewer-name block">{viewer.display_name}</span>
            <span className="dm-viewer-role block">{viewer.role}</span>
          </span>
        </div>
      )}
      {signOut && (
        <button type="button" className="dm-nav-link dm-signout" onClick={signOut.onSignOut} aria-disabled={signOut.signingOut} data-testid="sign-out">
          {signOut.signingOut ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <LogOut className="size-4" aria-hidden="true" />}
          {signOut.signingOut ? "Signing out…" : "Sign out"}
        </button>
      )}
    </div>
  );
}

export function Rail(props: NavProps) {
  return (
    <aside className="dm-rail" aria-label="Datamatic">
      <NavBody {...props} onSection={goToSection} />
    </aside>
  );
}

/** Phones and tablets: the same navigation in a sheet. */
export function NavSheet(props: NavProps) {
  const [open, setOpen] = useState(false);
  const pending = useRef<string | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="dm-icon-btn dm-menu-btn" aria-label="Open navigation">
          <Menu className="size-5" aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dm-overlay" />
        <Dialog.Content
          className="dm-navsheet dm-root"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            const id = pending.current;
            pending.current = null;
            if (id) { e.preventDefault(); goToSection(id); }
          }}
        >
          <div className="mb-2 flex items-center justify-between">
            <Dialog.Title className="sr-only">Navigation</Dialog.Title>
            <span />
            <Dialog.Close asChild>
              <button type="button" className="dm-icon-btn" aria-label="Close navigation"><X className="size-5" aria-hidden="true" /></button>
            </Dialog.Close>
          </div>
          <NavBody {...props} onSection={(id) => { pending.current = id; setOpen(false); }} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function OutletSelect({
  outlets, value, onChange, disabled,
}: {
  outlets: OutletsView["outlets"];
  value: string | null;
  onChange: (outletId: string) => void;
  disabled?: boolean;
}) {
  const known = outlets.some((o) => o.outlet_id === value);
  return (
    <span className="dm-select-wrap">
      <label htmlFor="outlet-select" className="sr-only">Outlet</label>
      <select
        id="outlet-select"
        className="dm-select"
        value={known ? value ?? "" : ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {!known && <option value="" disabled>Choose an outlet</option>}
        {outlets.map((o) => (
          <option key={o.outlet_id} value={o.outlet_id}>{o.name}</option>
        ))}
      </select>
      <ChevronDown className="dm-select-chevron size-4" aria-hidden="true" />
    </span>
  );
}

export function TopBar({
  market, select, sample, viewer, signOut, setup, workflows,
}: {
  market: string | null;
  select: ReactNode;
  sample: boolean;
  viewer: Viewer | null;
  signOut?: SignOutControl;
  setup?: boolean;
  workflows?: boolean;
}) {
  return (
    <header className="dm-topbar">
      <NavSheet viewer={viewer} signOut={signOut} setup={setup} workflows={workflows} />
      <div className="dm-topbar-scope">
        {market && (
          <span className="dm-crumb" aria-hidden="true">
            {market} <span className="dm-crumb-sep">/</span>
          </span>
        )}
        {select}
      </div>
      <div className="dm-topbar-tools">
        {sample && (
          <span className="dm-pill dm-pill-sample" title="Synthetic figures for preview. No real business data.">
            Sample data
          </span>
        )}
        <ThemeToggle />
      </div>
    </header>
  );
}
