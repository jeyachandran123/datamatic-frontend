/**
 * Datamatic product identity: the one place the visible name, the short
 * description and the browser-storage namespace are defined.
 *
 * Safe to import from server and client code alike. It holds no configuration,
 * reads no environment variables and must never import server-only modules.
 */

export const BRAND = {
  /** The product name people see. */
  name: "Datamatic",
  /** Machine form of the name, for storage keys and other identifiers. */
  slug: "datamatic",
  /** Used for <meta name="description"> and the sign-in frame. Claims no unshipped feature. */
  description: "Datamatic is the company’s internal operations assistant.",
  /** Placeholder for the main question box. */
  askPrompt: "Ask about a document or spreadsheet",
  /** Shown under every answer surface. */
  caution: "Check the source before acting on a figure.",
} as const;

/**
 * Browser storage key in the Datamatic namespace, e.g. `datamatic-theme`.
 * Every localStorage / persisted-store key goes through here so nothing is
 * read from, or written to, another product's keys on the same origin.
 */
export function storageKey(name: string): string {
  return `${BRAND.slug}-${name}`;
}

/** Every key this app persists in the browser. Readers and writers both use these. */
export const STORAGE_KEYS = {
  theme: storageKey("theme"),
  uiPrefs: storageKey("ui-prefs"),
  uploadConfirm: storageKey("upload-confirm"),
  workspace: storageKey("workspace"),
} as const;
