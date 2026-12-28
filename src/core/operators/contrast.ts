// NOTE SIS-1815 / ADR-0094:D50 (plan-0648 KTD7) — the contrast ratio of an element's text against the one
// solid color painted behind it, computed in the core from the raw colors the collector's backdrop walk
// recorded (KTD1). Every color is read with the color keys' normalizer (`toSrgbHex`, ADR-0094:D20), so a
// color is readable here exactly when `color_srgb` can read it: a `color(srgb …)` (what `color-mix()`
// computes to), an `oklch()` or an empty string is refused, never approximated. The page's choice of the
// layer it stopped at is a pre-filter on Chromium's serialization (KTD8), so the core re-checks that the
// last layer is opaque and refuses otherwise: a refusal is a reason, never a number (ADR-0094:D51).
import { toSrgbHex } from "./computed-style";

type Rgba = { readonly r: number; readonly g: number; readonly b: number; readonly a: number };

export type ContrastRead =
  | { readonly ok: true; readonly ratio: number; readonly foreground: string; readonly backdrop: string }
  | { readonly ok: false; readonly detail: string };

/** The normalizer's three output forms back to channels: `#rrggbb`, `#rrggbb/<alpha>`, `#rrggbbaa` (alpha aa/255). */
function parseNormalized(hex: string): Rgba | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?(?:\/(\d*\.?\d+))?$/.exec(hex);
  if (m === null) return undefined;
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => Number.parseInt(h, 16)) as [number, number, number];
  const a = m[4] !== undefined ? Number.parseInt(m[4], 16) / 255 : m[5] !== undefined ? Number(m[5]) : 1;
  return Number.isFinite(a) && a >= 0 && a <= 1 ? { r, g, b, a } : undefined;
}

function readColor(raw: string): Rgba | string {
  const hex = toSrgbHex(raw);
  const rgba = hex === undefined ? undefined : parseNormalized(hex);
  return rgba ?? `contrast_ratio: color "${raw}" is not an sRGB color the collector can normalize`;
}

/** Source-over of `top` onto an opaque `bottom`, per sRGB channel (the result is opaque). */
const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: top.a * top.r + (1 - top.a) * bottom.r,
  g: top.a * top.g + (1 - top.a) * bottom.g,
  b: top.a * top.b + (1 - top.a) * bottom.b,
  a: 1,
});

/** WCAG 2.2 relative luminance; 0.04045 is the sRGB threshold (identical to 0.03928 for 8-bit channels). */
function luminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/**
 * A composited (opaque) color for the observation: the lowercase hex the color keys report when every
 * channel is a whole 8-bit value, else `rgb()` with the exact channels — an operator never rounds (KTD12).
 */
const colorOf = (c: Rgba): string => {
  const channels = [c.r, c.g, c.b];
  return channels.every(Number.isInteger) ? "#" + channels.map((v) => v.toString(16).padStart(2, "0")).join("") : `rgb(${channels.join(", ")})`;
};

/**
 * The unrounded WCAG 2.2 ratio of `foreground` over `layers` — listed element first, the layer the walk
 * stopped at last — with the composited colors it was computed from.
 */
export function contrastRatio(foreground: string, layers: readonly string[]): ContrastRead {
  const fg = readColor(foreground);
  if (typeof fg === "string") return { ok: false, detail: fg };
  const parsed: Rgba[] = [];
  for (const layer of layers) {
    const c = readColor(layer);
    if (typeof c === "string") return { ok: false, detail: c };
    parsed.push(c);
  }
  const base = parsed[parsed.length - 1];
  if (base === undefined || base.a !== 1) return { ok: false, detail: `contrast_ratio: the walk stopped at "${layers[layers.length - 1] ?? ""}", which is not one opaque color` };
  // From the opaque layer upward, then the text with its own alpha.
  let backdrop = base;
  for (let i = parsed.length - 2; i >= 0; i -= 1) backdrop = over(parsed[i]!, backdrop);
  const text = over(fg, backdrop);
  const [hi, lo] = [luminance(text), luminance(backdrop)].sort((x, y) => y - x) as [number, number];
  return { ok: true, ratio: (hi + 0.05) / (lo + 0.05), foreground: colorOf(text), backdrop: colorOf(backdrop) };
}
