import { BRAND } from "@/lib/brand";

/**
 * Provisional Datamatic monogram (DM-00). The same D as app/icon.svg: one solid
 * letterform with an open counter, drawn on a 64-unit grid with 8-unit strokes
 * so it stays legible down to 16 px. Replace both together when an approved
 * mark exists.
 */
const D_PATH =
  "M16 14H30C41.6 14 50 22.06 50 32C50 41.94 41.6 50 30 50H16Z" +
  "M24 22H29.5C36.4 22 42 26.5 42 32C42 37.5 36.4 42 29.5 42H24Z";

/** The bare white letterform, for placing on an existing accent tile. Decorative. */
export function DatamaticGlyph({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="8 6 48 52" fill="none" aria-hidden className={className}>
      <path d={D_PATH} fill="white" fillRule="evenodd" />
    </svg>
  );
}

/** The mark on its accent tile, as used in navigation. Decorative: pair it with visible text. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-lg"
      style={{
        width: size,
        height: size,
        background: "var(--accent-gradient)",
        boxShadow: "0 2px 8px rgba(99,102,241,0.35), inset 0 1px 0 rgba(255,255,255,0.15)",
      }}
    >
      <DatamaticGlyph size={Math.round(size * 0.5)} />
    </span>
  );
}

/** Mark, name and an optional second line, for the sign-in frame. */
export function BrandLockup({ subtitle }: { subtitle?: string }) {
  return (
    <div className="flex items-center gap-3">
      <span
        className="relative flex size-10 shrink-0 items-center justify-center rounded-[12px]"
        style={{
          background: "linear-gradient(145deg, var(--accent) 0%, #6d28d9 100%)",
          boxShadow:
            "0 0 0 1px rgba(99,102,241,0.30), 0 4px 16px rgba(99,102,241,0.25), inset 0 1px 0 rgba(255,255,255,0.15)",
        }}
      >
        <DatamaticGlyph size={20} />
      </span>
      <div>
        <p className="text-[18px] font-semibold" style={{ color: "var(--text-primary)", letterSpacing: "-0.03em" }}>
          {BRAND.name}
        </p>
        {subtitle && (
          <p className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
            {subtitle}
          </p>
        )}
      </div>
    </div>
  );
}
