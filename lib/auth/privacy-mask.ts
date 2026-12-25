/**
 * DM-04A: when the signed-in app may no longer show private figures.
 *
 * The screen is masked as soon as this browser loses its connection, or the page is about to be
 * hidden, frozen or put into the back/forward cache, because what happens to access in the
 * meantime is not known here. It is revealed again only by a session check that *started after*
 * the most recent mask, answered "signed in", while the page is visible and online. A check that
 * was already on its way when the mask went up cannot reveal it, so a late answer to an old
 * question never uncovers the screen.
 *
 * Pure rules only; the boundary applies them to the page.
 */

export type MaskReason = "offline" | "unreachable" | "hidden" | "suspended" | "restored" | "unconfirmed";

/** Set on <html> while masked; the stylesheet then hides everything in <body> except the mask. */
export const MASK_ATTRIBUTE = "data-dm-masked";
/** Marks the mask itself, the one element that stays visible while masked. */
export const MASK_ELEMENT_ATTRIBUTE = "data-dm-privacy-mask";

/** True while the page is masked. For components that must not act on input meant for the mask. */
export function pageMasked(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute(MASK_ATTRIBUTE);
}

export interface MaskState {
  reason: MaskReason | null;
  /** Bumped by every mask. A check carries the epoch it started in. */
  epoch: number;
}

export const UNMASKED: MaskState = { reason: null, epoch: 0 };

export function masked(state: MaskState, reason: MaskReason): MaskState {
  return { reason, epoch: state.epoch + 1 };
}

/** What one session check came back with, as the mask sees it. */
export type CheckResult = "ok" | "network" | "server";

export interface PageConditions {
  visible: boolean;
  online: boolean;
}

export type MaskDecision =
  | { kind: "stay"; state: MaskState; recheck: boolean }
  | { kind: "reveal"; state: MaskState };

/**
 * Applies one finished check. "signed_out" never reaches here: the boundary leaves the page.
 *
 * - Not masked: a network failure means this browser is cut off, so mask; anything else leaves
 *   the screen as it is (a server outage is reported by the views themselves, as in DM-04).
 * - Masked: reveal only for "ok", started in the current epoch, visible and online. Otherwise
 *   stay masked, and say why. A good answer that is merely stale asks for one more check.
 */
export function afterCheck(state: MaskState, startedEpoch: number, result: CheckResult, page: PageConditions): MaskDecision {
  if (state.reason === null) {
    if (result === "network") return { kind: "stay", state: masked(state, page.online ? "unreachable" : "offline"), recheck: false };
    return { kind: "stay", state, recheck: false };
  }
  if (!page.online) return { kind: "stay", state: { ...state, reason: "offline" }, recheck: false };
  if (result === "network") return { kind: "stay", state: { ...state, reason: "unreachable" }, recheck: false };
  if (result === "server") return { kind: "stay", state: { ...state, reason: "unconfirmed" }, recheck: false };
  if (!page.visible) return { kind: "stay", state: { ...state, reason: "hidden" }, recheck: false };
  if (startedEpoch !== state.epoch) return { kind: "stay", state, recheck: true };
  return { kind: "reveal", state: { reason: null, epoch: state.epoch } };
}

/** The words on the mask. Fixed text only: nothing about the account, the outlet or a figure. */
export const MASK_TEXT: Record<MaskReason, { title: string; body: string }> = {
  offline: {
    title: "You're offline",
    body: "Datamatic is hidden until your connection returns and your access is confirmed again.",
  },
  unreachable: {
    title: "Datamatic can't be reached",
    body: "Datamatic is hidden until it can confirm your access again.",
  },
  hidden: {
    title: "Datamatic is hidden",
    body: "Your access is confirmed again before anything is shown.",
  },
  suspended: {
    title: "Datamatic is hidden",
    body: "This page was paused. Your access is confirmed again before anything is shown.",
  },
  restored: {
    title: "Checking your access",
    body: "This page was restored from history. Your access is confirmed again before anything is shown.",
  },
  unconfirmed: {
    title: "Your access couldn't be confirmed",
    body: "Datamatic stays hidden until it can confirm your access. Try again shortly.",
  },
};
