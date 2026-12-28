// NOTE ADR-0094 D3 — computed-style@1: a supported NORMALIZED computed value
// matches an approved role value or allowed set. The operator normalizes the raw
// getComputedStyle strings the collector recorded (px numbers, numeric weights,
// em-relative letter-spacing by the observed font size, sRGB colors to lowercase
// hex). A color it cannot parse as sRGB (color-mix, oklch, currentcolor) is
// `unavailable: capability-unsupported` — never coerced (KTD12/F4: the pager dot
// mid-drag is exactly this case). Class strings are not an input (R40).
import { CustomPropertyReadKind, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { ComputedStyle, ObservedElement, Snapshot } from "../schema/snapshot-schema";
import { maskGeometryProblem, readMaskFade, scrollPositionX } from "./mask-fade";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { angularDistance, readRotation } from "./rotation";
import { resolveSoleSubject } from "./subjects";

export enum StyleProperty {
  FontSizePx = "font_size_px",
  LineHeightPx = "line_height_px",
  FontWeight = "font_weight",
  TextTransform = "text_transform",
  LetterSpacingEm = "letter_spacing_em",
  FontFamilyFirst = "font_family_first",
  FontStyle = "font_style",
  ColorSrgb = "color_srgb",
  BackgroundColorSrgb = "background_color_srgb",
  BorderTopWidthPx = "border_top_width_px",
  BorderStyle = "border_style",
  PointerEvents = "pointer_events",
  BackgroundImage = "background_image",
  BorderTopStyle = "border_top_style",
  BorderTopColorSrgb = "border_top_color_srgb",
  BorderLeftWidthPx = "border_left_width_px",
  BorderRightColorSrgb = "border_right_color_srgb",
  BorderBottomColorSrgb = "border_bottom_color_srgb",
  BorderLeftColorSrgb = "border_left_color_srgb",
  BoxShadowKind = "box_shadow_kind",
  BoxShadowOuterSpreadPx = "box_shadow_outer_spread_px",
  Display = "display",
  Visibility = "visibility",
  RowGapPx = "row_gap_px",
  // SIS-1318 (ADR-0092 D7): the rest of the box vocabulary, so a "2px border" / "ink outline" /
  // "inset shadow" clause is a `measure` row rather than a reviewer's word.
  BorderBottomWidthPx = "border_bottom_width_px",
  BorderRightWidthPx = "border_right_width_px",
  BorderRadiusPx = "border_radius_px",
  OutlineWidthPx = "outline_width_px",
  OutlineStyle = "outline_style",
  OutlineColorSrgb = "outline_color_srgb",
  Opacity = "opacity",
  // SIS-1318 C31: a header that stays in frame while its surface scrolls is `position: sticky`.
  Position = "position",
  // SIS-1319 / ADR-0092 D7 — the box and decoration set. Each is ONE number or token so a DSB
  // clause's threshold ("2px border", "tag radius", "inset shadow", "no boxes") is a single assertion
  // the named inadequate substitute fails: a one-sided rule fails the uniform width (min of four), a
  // pill fails the bounded radius (max of four), a fill-only pressed state fails the inset shadow.
  BorderWidthPx = "border_width_px",
  BorderWidthMaxPx = "border_width_max_px",
  BorderColorSrgb = "border_color_srgb",
  BorderLeftStyle = "border_left_style",
  BorderRadiusMinPx = "border_radius_min_px",
  BoxShadowInset = "box_shadow_inset",
  BoxShadowOuter = "box_shadow_outer",
  RingSpreadPx = "ring_spread_px",
  RingColorSrgb = "ring_color_srgb",
  TextDecorationLine = "text_decoration_line",
  OverflowX = "overflow_x",
  // SIS-1769 / ADR-0094:D15–D16 — SVG paint and stroke, each reduced to one value so a token-census or
  // series-color clause is one assertion. A paint server has no single color, so it is never reduced to
  // its fallback (capability-unsupported instead).
  FillSrgb = "fill_srgb",
  StrokeSrgb = "stroke_srgb",
  StrokeWidthPx = "stroke_width_px",
  StrokeDasharrayKind = "stroke_dasharray_kind",
  // SIS-1815 / ADR-0094:D46–D47 — the style values the law form judges (ADR-0094:D41): how text is cut, how
  // a box scrolls and how tall it may grow, whether text can be selected, which animation runs, how white
  // space wraps, and the element's own rotation. Each reduces one recorded fact to one keyword or number.
  TextOverflow = "text_overflow",
  OverflowY = "overflow_y",
  MaxHeightPx = "max_height_px",
  UserSelect = "user_select",
  AnimationName = "animation_name",
  WhiteSpace = "white_space",
  RotationDeg = "rotation_deg",
  // SIS-1819 / ADR-0094:D97 (PA-30) and D100 (PA-32) — the edge fade a scroller declares, and where the scroller
  // stands, read in one rule so no fade row assumes the position (plan-0652 KTD7, KTD10).
  MaskFadeEdges = "mask_fade_edges",
  MaskFadePx = "mask_fade_px",
  ScrollPositionX = "scroll_position_x",
}

/**
 * A shadow layer paints only if its color has non-zero alpha AND its geometry is non-zero: Tailwind fills
 * unused shadow variables with `0 0 #0000`, and a contract must not read `rgba(0, 0, 0, 0) 0 1px 2px inset`
 * as a pressed shadow (cross-model round 6) — the alpha is judged on its own, never by the RGB channels.
 */
function shadowLayerPaints(layer: string): boolean | "unsupported" {
  // A colour the normalizer cannot read (`oklch()`, `color()`, `lab()`…) must not leave its digits in the
  // "geometry" and count as painting — it is unavailable, never a pass or a fail (cross-model round 7).
  if (/\b(?!rgba?\b)[a-z-]+\(/.test(layer)) return "unsupported";
  const color = /rgba?\([^)]*\)|#[0-9a-f]{3,8}\b|transparent/.exec(layer)?.[0] ?? "";
  const alphaZero =
    color === "transparent" ||
    /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/.test(color) ||
    /^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(color);
  if (alphaZero) return false;
  const geometry = layer.replace(color, "").replace(/\binset\b/, "");
  return /[1-9]/.test(geometry);
}

/** Split a computed `box-shadow` list on the commas OUTSIDE `rgb()`/`rgba()` parentheses. */
function shadowLayers(raw: string): string[] {
  const layers: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of raw) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) { layers.push(current.trim()); current = ""; continue; }
    current += ch;
  }
  if (current.trim() !== "") layers.push(current.trim());
  return layers;
}

/** Split a computed box-shadow list on the commas OUTSIDE `rgb(...)` parentheses. */
function splitShadows(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of raw) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== "") out.push(cur.trim());
  return out;
}

type Shadow = { color: string; x: number; y: number; blur: number; spread: number; inset: boolean };

/** Parse Chrome's computed `<color> <x> <y> <blur> <spread>[ inset]` shadow; a shadow with every extent at 0 paints nothing and is dropped. */
function parseShadows(raw: string): Shadow[] | undefined {
  const s = raw.trim().toLowerCase();
  if (s === "" ) return undefined;
  if (s === "none") return [];
  const shadows: Shadow[] = [];
  for (const entry of splitShadows(s)) {
    const m = /^(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+)\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px(\s+inset)?$/.exec(entry);
    if (m === null) return undefined;
    const shadow: Shadow = { color: m[1]!, x: Number(m[2]), y: Number(m[3]), blur: Number(m[4]), spread: Number(m[5]), inset: m[6] !== undefined };
    if (shadow.x === 0 && shadow.y === 0 && shadow.blur === 0 && shadow.spread === 0) continue;
    shadows.push(shadow);
  }
  return shadows;
}

/** The outer ring: a non-inset shadow with no offset and no blur — the widest one wins. */
function ringOf(shadows: readonly Shadow[]): Shadow | undefined {
  let ring: Shadow | undefined;
  for (const sh of shadows) if (!sh.inset && sh.x === 0 && sh.y === 0 && sh.blur === 0 && sh.spread > 0 && (ring === undefined || sh.spread > ring.spread)) ring = sh;
  return ring;
}

function pxList(raw: string | undefined): number[] | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const parts = raw.trim().split(/\s+/).map(px);
  return parts.every((v): v is number => v !== undefined) ? parts : undefined;
}

const SUPPORTED = new Set<string>(Object.values(StyleProperty));
/** SIS-1769 KTD7 — the one key whose value is a map; evaluated on its own path, never as a StyleProperty. */
export const CUSTOM_PROPERTY = "custom_property";

/**
 * The `custom_property` entry of a computed-style `value` bag when it is map-shaped (`undefined` when the
 * bag has none, or holds a scalar or array under it). The one place the operator, the conflict keys and
 * the read list find the map; whether the map is VALID is `customPropertyProblem`'s separate question.
 */
export function customPropertyMap(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const map = (value as Record<string, unknown>)[CUSTOM_PROPERTY];
  return typeof map === "object" && map !== null && !Array.isArray(map) ? (map as Record<string, unknown>) : undefined;
}

type Normalized = number | string;
type Bound = { readonly min?: number; readonly max?: number };
const isBound = (v: unknown): v is Bound => typeof v === "object" && v !== null && !Array.isArray(v) && ("min" in v || "max" in v);
type NormalizeResult = { ok: true; value: Normalized } | { ok: false; reason: UnverifiedReason; detail: string };

/** A computed length in CSS px (`12px`, `-0.5px`), or undefined for any other unit or keyword. */
export function px(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const m = /^(-?\d*\.?\d+)px$/.exec(raw.trim());
  if (m === null) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

export const WEIGHT_KEYWORDS: Readonly<Record<string, number>> = { normal: 400, bold: 700 };

function hex2(n: number): string {
  return n.toString(16).padStart(2, "0");
}

/**
 * Parse an sRGB color (`rgb()`, `rgba()`, `#rgb`, `#rrggbb`, `#rrggbbaa`) to lowercase `#rrggbb`. An
 * `rgba()` whose alpha is not 1 keeps its alpha after a slash (`#rrggbb/0.2`, ADR-0094:D20); an
 * eight-digit hex is returned as written (not converted to the slash form). Exported unchanged for the
 * contrast ratio (SIS-1815 KTD7): ADR-0094:D50 reads every color with the color keys' normalizer, so a
 * color is readable for contrast exactly when `color_srgb` can read it.
 */
export function toSrgbHex(raw: string): string | undefined {
  const s = raw.trim().toLowerCase();
  // `transparent` (a contract may say "no fill") is the fully transparent black the browser reports as rgba(0, 0, 0, 0).
  if (s === "transparent") return "#000000/0";
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex !== null) {
    const h = hex[1]!;
    if (h.length === 3) return "#" + h.split("").map((c) => c + c).join("");
    if (h.length === 8 && h.endsWith("ff")) return "#" + h.slice(0, 6);
    return "#" + h;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/.exec(s);
  if (rgb === null) return undefined;
  const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  if ([r, g, b].some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return undefined;
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
  const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  if (alpha === 1) return base;
  // NOTE alpha is kept as a distinct suffix so translucent ink never equals the role's opaque hex.
  return `${base}/${alpha}`;
}

// NOTE SIS-1769 / ADR-0094:D16 — a paint value reduces to one sRGB color or `none`. A paint-server
// reference (`url(…)`, with or without a fallback) and `context-fill` / `context-stroke` (another
// element's paint) have no single color of their own, and an unreadable color is not coerced: each is
// capability-unsupported, never its fallback color.
function normalizePaint(prop: StyleProperty, raw: string | undefined): NormalizeResult {
  if (raw === undefined || raw.trim() === "") return { ok: false, reason: UnverifiedReason.SubjectMissing, detail: `${prop} was not recorded` };
  const s = raw.trim().toLowerCase();
  if (s === "none") return { ok: true, value: "none" };
  if (s.startsWith("url(") || s === "context-fill" || s === "context-stroke") return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop} "${raw}" is a paint server or another element's paint, not one sRGB color` };
  const hex = toSrgbHex(s);
  return hex === undefined ? { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop} "${raw}" is not an sRGB color the collector can normalize` } : { ok: true, value: hex };
}

// NOTE SIS-1769 / ADR-0094:D16 — a dash pattern reduces to `none` or `dashed`: a list whose entries sum
// to zero draws a solid stroke. Each entry must be a non-negative length, percentage or number (the
// forms Chromium serializes: `4px, 2px`, `10%, 5%`); anything else is unreadable, never guessed.
function normalizeDasharray(raw: string | undefined): NormalizeResult {
  if (raw === undefined || raw.trim() === "") return { ok: false, reason: UnverifiedReason.SubjectMissing, detail: "stroke-dasharray was not recorded" };
  const s = raw.trim().toLowerCase();
  if (s === "none") return { ok: true, value: "none" };
  const entries = s.split(/[\s,]+/).filter((t) => t !== "");
  const values = entries.map((t) => /^(\d*\.?\d+)(?:px|%)?$/.exec(t)).map((m) => (m === null ? undefined : Number(m[1])));
  if (entries.length === 0 || values.some((v) => v === undefined || !Number.isFinite(v))) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `stroke-dasharray "${raw}" is not a list of non-negative lengths, percentages or numbers` };
  const sum = values.reduce<number>((a, v) => a + (v ?? 0), 0);
  return { ok: true, value: sum > 0 ? "dashed" : "none" };
}

// NOTE SIS-1815 / ADR-0094:D45 — the new keys' disposition, which differs from the existing keys' on
// purpose: an absent raw string is a snapshot an older collector wrote (`subject-missing`), while a
// recorded value outside the key's bound — the empty string included — is a value the collector read and
// the normalizer cannot, so it is `capability-unsupported` with the value quoted, never a fallback. The
// existing keys keep reading "" as not recorded (ADR-0094:D15, D27). Each bound is what Chromium 145
// serializes for the consumers' CSS (plan-0648 KTD5), never the CSS grammar.
const unreadable = (prop: StyleProperty, raw: string, why: string): NormalizeResult => ({ ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop} "${raw}" ${why}` });
const notRecorded = (prop: StyleProperty, what: string): NormalizeResult => ({ ok: false, reason: UnverifiedReason.SubjectMissing, detail: `${what} was not recorded (${prop})` });

// Expected CSS keywords are shared by both authoring and observation. The
// two shorthand facts can have other observations (mixed borders or images).
const overflow = ["visible", "hidden", "clip", "scroll", "auto"];
export const styleKeywords: ReadonlyMap<StyleProperty, readonly string[]> = new Map([
  [StyleProperty.Display, [
    "none", "contents", "block", "inline", "inline-block", "flow-root", "list-item", "inline list-item", "flex", "inline-flex",
    "grid", "inline-grid", "table", "inline-table", "table-row-group", "table-header-group", "table-footer-group", "table-row",
    "table-cell", "table-column-group", "table-column", "table-caption", "ruby", "ruby-base", "ruby-text", "ruby-base-container",
    "ruby-text-container", "math", "block math", "-webkit-box", "-webkit-inline-box",
  ]],
  [StyleProperty.OverflowX, overflow],
  [StyleProperty.OverflowY, overflow],
  [StyleProperty.TextOverflow, ["clip", "ellipsis"]],
  [StyleProperty.UserSelect, ["none", "text", "all", "contain"]],
  [StyleProperty.WhiteSpace, ["normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"]],
  [StyleProperty.BorderStyle, ["none", "hidden", "dotted", "dashed", "solid", "double", "groove", "ridge", "inset", "outset"]],
  [StyleProperty.BackgroundImage, ["none"]],
  [StyleProperty.PointerEvents, ["auto", "none", "visiblePainted", "visibleFill", "visibleStroke", "visible", "painted", "fill", "stroke", "all", "bounding-box"]],
]);

function keyword(prop: StyleProperty, raw: string | undefined, css: string): NormalizeResult {
  const allowed = styleKeywords.get(prop)!;
  if (raw === undefined) return notRecorded(prop, css);
  const s = raw.trim().toLowerCase();
  return allowed.includes(s) ? { ok: true, value: s } : unreadable(prop, raw, `is not one of ${allowed.join(", ")}`);
}

/** A px length written as a plain decimal: Chromium's clamp of an infinite length (`3.35544e+07px`) is not one. */
const PLAIN_PX = /^(\d+\.?\d*|\.\d+)px$/;

function normalizeMaxHeight(raw: string | undefined): NormalizeResult {
  if (raw === undefined) return notRecorded(StyleProperty.MaxHeightPx, "max-height");
  const s = raw.trim().toLowerCase();
  // `none` is no limit — an adequate observation (ADR-0094:D5), so a cap rule fails on it (ADR-0094:D46).
  if (s === "none") return { ok: true, value: "none" };
  const m = PLAIN_PX.exec(s);
  const n = m === null ? Number.NaN : Number(m[1]);
  return Number.isFinite(n) ? { ok: true, value: n } : unreadable(StyleProperty.MaxHeightPx, raw, "is not a plain px length or none (a percentage, calc(), an intrinsic size or a clamped infinite length)");
}

/** An animation or keyframes name as a plain CSS identifier: no escape, no quote, no space. */
const PLAIN_IDENT = /^(?:--|-?[a-z_\u0080-\uffff])[a-z0-9_\u0080-\uffff-]*$/i;

// NOTE ADR-0094:D46 — names in list order with `none` dropped, joined by `, `; only `none` ignores case,
// because keyframes names are case-sensitive. The key reads the name, never whether the animation runs.
/** The list form both sides compare in: names in order, `none` entries dropped, joined by `, `. */
const animationList = (items: readonly string[]): string => {
  const names = items.filter((t) => t.toLowerCase() !== "none");
  return names.length === 0 ? "none" : names.join(", ");
};

function normalizeAnimationName(raw: string | undefined): NormalizeResult {
  if (raw === undefined) return notRecorded(StyleProperty.AnimationName, "animation-name");
  const items = raw.split(",").map((t) => t.trim());
  if (items.some((t) => !PLAIN_IDENT.test(t))) return unreadable(StyleProperty.AnimationName, raw, "is not a comma-separated list of plain names");
  return { ok: true, value: animationList(items) };
}

function normalizeRotation(style: ComputedStyle): NormalizeResult {
  const { rotate, scale, transform } = style;
  if (rotate === undefined || scale === undefined || transform === undefined) return notRecorded(StyleProperty.RotationDeg, "rotate/scale/transform");
  const read = readRotation({ rotate, scale, transform });
  return read.ok ? { ok: true, value: read.deg } : { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: read.detail };
}

// NOTE SIS-1819 / ADR-0094:D97 as amended by PA-30 — the order is the disposition: an older snapshot (no
// `mask_image`, no `mask_geometry`) is subject-missing, never read as `none` or as initial geometry; then a
// non-initial geometry refuses both keys before the gradient is read, because a matching gradient that is sized or
// offset can hide the element while its declared edges still read as a fade.
function normalizeMaskFade(prop: StyleProperty.MaskFadeEdges | StyleProperty.MaskFadePx, el: ObservedElement): NormalizeResult {
  const raw = el.computed_style.mask_image;
  if (raw === undefined) return notRecorded(prop, "mask-image");
  if (el.mask_geometry === undefined) return notRecorded(prop, "the mask geometry");
  const geometry = maskGeometryProblem(el.mask_geometry);
  if (geometry !== undefined) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop}: ${geometry}` };
  const read = readMaskFade(raw);
  if (!read.ok) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop}: ${read.detail}` };
  return { ok: true, value: prop === StyleProperty.MaskFadeEdges ? read.edges : read.px };
}

// NOTE SIS-1819 / ADR-0094:D100 — the browser's offset against SIS-1815's range; never the product's
// `data-design-scroll`, which is the product's own judgment of where it stands (ADR-0094:D99).
function normalizeScrollPosition(el: ObservedElement): NormalizeResult {
  if (el.scroll_left_px === undefined || el.overflow_x_excess_px === undefined) return notRecorded(StyleProperty.ScrollPositionX, "scroll_left_px/overflow_x_excess_px");
  return { ok: true, value: scrollPositionX(el.scroll_left_px, el.overflow_x_excess_px) };
}

function normalize(prop: StyleProperty, el: ObservedElement): NormalizeResult {
  const style = el.computed_style;
  const incomplete = (what: string): NormalizeResult => ({ ok: false, reason: UnverifiedReason.SubjectMissing, detail: `${what} was not recorded` });
  switch (prop) {
    case StyleProperty.FontSizePx: {
      const v = px(style.font_size);
      return v === undefined ? incomplete("font-size") : { ok: true, value: v };
    }
    case StyleProperty.LineHeightPx: {
      const v = px(style.line_height);
      return v === undefined ? incomplete("line-height") : { ok: true, value: v };
    }
    case StyleProperty.FontWeight: {
      const raw = (style.font_weight ?? "").trim().toLowerCase();
      if (raw === "") return incomplete("font-weight");
      const kw = WEIGHT_KEYWORDS[raw];
      if (kw !== undefined) return { ok: true, value: kw };
      const n = Number(raw);
      return Number.isFinite(n) ? { ok: true, value: n } : incomplete("font-weight");
    }
    case StyleProperty.TextTransform:
      return !style.text_transform ? incomplete("text-transform") : { ok: true, value: style.text_transform.trim().toLowerCase() };
    case StyleProperty.LetterSpacingEm: {
      const raw = (style.letter_spacing ?? "").trim().toLowerCase();
      if (raw === "normal") return { ok: true, value: 0 };
      const spacing = px(raw);
      const size = px(style.font_size);
      if (spacing === undefined || size === undefined || size === 0) return incomplete("letter-spacing/font-size");
      return { ok: true, value: spacing / size };
    }
    case StyleProperty.FontFamilyFirst: {
      // Family names are case-insensitive (CSS Fonts §2.1); the expectation is lowercased in `normalizeExpected`,
      // so the observation must be too — "Iowan Old Style" ≠ "iowan old style" was a false violation.
      const stack = style.font_family?.trim();
      if (!stack) return incomplete("font-family");
      // A quoted family may itself contain a comma. Reject malformed or escaped
      // names rather than comparing a partial family against the requested one.
      const match = /^(?:"([^"\\]*)"|'([^'\\]*)'|([^,'"\\]+))\s*(?:,|$)/.exec(stack);
      const first = (match?.[1] ?? match?.[2] ?? match?.[3])?.trim();
      return first ? { ok: true, value: first.toLowerCase() } : unreadable(prop, stack, "has no supported first font family");
    }
    case StyleProperty.FontStyle:
      return style.font_style === undefined || style.font_style === "" ? incomplete("font-style") : { ok: true, value: style.font_style.trim().toLowerCase() };
    case StyleProperty.BorderTopWidthPx:
    case StyleProperty.BorderLeftWidthPx: {
      const raw = prop === StyleProperty.BorderTopWidthPx ? style.border_top_width : style.border_left_width;
      const v = raw === undefined ? undefined : px(raw);
      return v === undefined ? incomplete(prop) : { ok: true, value: v };
    }
    case StyleProperty.BorderStyle:
    case StyleProperty.PointerEvents:
    case StyleProperty.BackgroundImage: {
      // CSSOM serializes mixed border styles with multiple keywords, so they cannot match one uniform side.
      const raw = style[prop]?.trim();
      return raw ? { ok: true, value: raw.toLowerCase() } : incomplete(prop);
    }
    case StyleProperty.BorderTopStyle:
      return style.border_top_style === undefined || style.border_top_style === "" ? incomplete("border-top-style") : { ok: true, value: style.border_top_style.trim().toLowerCase() };
    case StyleProperty.BorderTopColorSrgb:
    case StyleProperty.BorderRightColorSrgb:
    case StyleProperty.BorderBottomColorSrgb:
    case StyleProperty.BorderLeftColorSrgb: {
      const raw = style[borderColorFields[prop]];
      if (raw === undefined || raw.trim() === "") return incomplete(prop);
      const hex = toSrgbHex(raw);
      return hex === undefined ? { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop} "${raw}" is not an sRGB color the collector can normalize` } : { ok: true, value: hex };
    }
    case StyleProperty.BoxShadowKind: {
      const raw = style.box_shadow?.trim().toLowerCase();
      if (raw === undefined || raw === "") return incomplete("box-shadow");
      if (raw === "none") return { ok: true, value: "none" };
      // Tailwind composes `box-shadow` from five variables and fills the unused ones with `0 0 #0000`
      // — a transparent or zero-geometry layer paints nothing and must not turn one inset shadow into
      // "inset-and-outer" (SIS-1318 cross-model round 6); only the layers that paint are counted.
      const paints = shadowLayers(raw).map((l) => [l, shadowLayerPaints(l)] as const);
      if (paints.some(([, p]) => p === "unsupported")) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `box-shadow "${raw}" carries a colour the collector cannot normalize` };
      const layers = paints.filter(([, p]) => p === true).map(([l]) => l);
      if (layers.length === 0) return { ok: true, value: "none" };
      const hasInset = layers.some((shadow) => /(^|\s)inset(\s|$)/.test(shadow));
      const hasOuter = layers.some((shadow) => !/(^|\s)inset(\s|$)/.test(shadow));
      return { ok: true, value: hasInset && hasOuter ? "inset-and-outer" : hasInset ? "inset" : "outer" };
    }
    case StyleProperty.BoxShadowOuterSpreadPx: {
      // NOTE SIS-1322 — `box_shadow_kind` cannot tell a painted ring from a suppressed one: a utility
      // ring (Tailwind `ring-*`) is ALWAYS an outer shadow, `0 0 0 2px` when it shows and `0 0 0 0px`
      // when it is held back. The largest spread among the outer shadows is what the eye sees as the
      // ring's width; `none` and no outer shadow normalize to 0.
      const raw = style.box_shadow?.trim().toLowerCase();
      if (raw === undefined || raw === "") return incomplete("box-shadow");
      if (raw === "none") return { ok: true, value: 0 };
      const shadows = raw.split(/,(?![^()]*(?:\)|$))/).map((part) => part.trim()).filter((part) => part !== "");
      let spread = 0;
      for (const shadow of shadows) {
        if (/(^|\s)inset(\s|$)/.test(shadow)) continue;
        // Chromium serializes `<color> <x> <y> <blur> <spread>`; the lengths are the trailing px tokens.
        const lengths = shadow.replace(/^(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+)\s+/, "").split(/\s+/).map(px);
        const s = lengths[3];
        if (s === undefined || lengths.slice(0, 4).some((v) => v === undefined)) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `box-shadow "${raw}" is not a px shadow list the collector can normalize` };
        spread = Math.max(spread, s);
      }
      return { ok: true, value: spread };
    }
    case StyleProperty.ColorSrgb:
    case StyleProperty.BackgroundColorSrgb: {
      const raw = prop === StyleProperty.ColorSrgb ? style.color : style.background_color;
      if (!raw?.trim()) return incomplete(prop);
      const hex = toSrgbHex(raw);
      if (hex === undefined) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop} "${raw}" is not an sRGB color the collector can normalize` };
      return { ok: true, value: hex };
    }
    case StyleProperty.Display:
      return !style.display ? incomplete("display") : { ok: true, value: style.display.trim().toLowerCase() };
    case StyleProperty.Visibility:
      return !style.visibility ? incomplete("visibility") : { ok: true, value: style.visibility.trim().toLowerCase() };
    case StyleProperty.RowGapPx: {
      const v = px(style.row_gap);
      return v === undefined ? incomplete("row-gap") : { ok: true, value: v };
    }
    case StyleProperty.BorderBottomWidthPx: {
      const v = style.border_bottom_width === undefined ? undefined : px(style.border_bottom_width);
      return v === undefined ? incomplete("border-bottom-width") : { ok: true, value: v };
    }
    case StyleProperty.BorderRightWidthPx: {
      const v = style.border_right_width === undefined ? undefined : px(style.border_right_width);
      return v === undefined ? incomplete("border-right-width") : { ok: true, value: v };
    }
    case StyleProperty.OutlineWidthPx: {
      const v = style.outline_width === undefined ? undefined : px(style.outline_width);
      return v === undefined ? incomplete("outline-width") : { ok: true, value: v };
    }
    case StyleProperty.OutlineStyle:
      return style.outline_style === undefined || style.outline_style === "" ? incomplete("outline-style") : { ok: true, value: style.outline_style.trim().toLowerCase() };
    case StyleProperty.BorderColorSrgb: {
      const sides = new Array<string>();
      for (const field of Object.values(borderColorFields)) {
        const raw = style[field]?.trim();
        if (!raw) return incomplete(field);
        const hex = toSrgbHex(raw);
        if (hex === undefined) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: field + " is not an sRGB color" };
        sides.push(hex);
      }
      // A one-of list permits several uniform borders, never a patchwork.
      return { ok: true, value: sides.every(c => c === sides[0]) ? sides[0]! : sides.join(" ") };
    }
    case StyleProperty.OutlineColorSrgb: {
      const raw = style.outline_color;
      if (raw === undefined || raw.trim() === "") return incomplete(prop);
      const hex = toSrgbHex(raw);
      if (hex === undefined) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `${prop} "${raw}" is not an sRGB color the collector can normalize` };
      return { ok: true, value: hex };
    }
    case StyleProperty.BorderWidthPx: {
      const sides = pxList(style.border_width);
      return sides === undefined || sides.length !== 4 ? incomplete("border-width (four sides)") : { ok: true, value: Math.min(...sides) };
    }
    case StyleProperty.BorderWidthMaxPx: {
      // "no border" is MAX = 0 (a one-sided rule is still a rule); "a 2px border" is MIN = 2 AND MAX = 2 (uniform).
      const sides = pxList(style.border_width);
      return sides === undefined || sides.length !== 4 ? incomplete("border-width (four sides)") : { ok: true, value: Math.max(...sides) };
    }
    case StyleProperty.Position:
      return style.position === undefined || style.position === "" ? incomplete("position") : { ok: true, value: style.position.trim().toLowerCase() };
    case StyleProperty.Opacity: {
      const raw = style.opacity?.trim() ?? "";
      const n = Number(raw);
      return raw === "" || !Number.isFinite(n) ? incomplete("opacity") : { ok: true, value: n };
    }
    case StyleProperty.BorderRadiusPx: {
      // SIS-1319 landing — the MAXIMUM corner over every corner the collector recorded: the four-corner
      // `border_radius` list (SIS-1319) and the `border_top_left_radius` (SIS-1318) are one property, so a
      // rule from either leaf reads the same number on a uniform radius, and the largest corner is what a
      // "tag radius" bound must hold. A percentage radius (a pill drawn as `50%`) is not a px value; it is
      // never "within the tag radius" — Infinity, so the bound fails instead of going unverified.
      const recorded = [style.border_radius, style.border_top_left_radius].filter((raw): raw is string => raw !== undefined && raw.trim() !== "");
      if (recorded.length === 0) return incomplete("border-radius");
      if (recorded.some((raw) => /%/.test(raw))) return { ok: true, value: Number.POSITIVE_INFINITY };
      const parsed = recorded.map((raw) => pxList(raw));
      const corners = parsed.flatMap((list) => list ?? []);
      return parsed.some((list) => list === undefined) ? { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `border-radius "${recorded.join(" / ")}" is not a px length` } : { ok: true, value: Math.max(...corners) };
    }
    case StyleProperty.BorderRadiusMinPx: {
      const corners = pxList(style.border_radius);
      if (corners === undefined || corners.length !== 4) return incomplete("border-radius (four corners)");
      return { ok: true, value: Math.min(...corners) };
    }
    case StyleProperty.BoxShadowInset:
    case StyleProperty.BoxShadowOuter: {
      const shadows = parseShadows(style.box_shadow ?? "");
      if (shadows === undefined) return style.box_shadow === undefined || style.box_shadow.trim() === "" ? incomplete("box-shadow") : { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `box-shadow "${style.box_shadow}" is not a shadow list the collector can normalize` };
      // "outer" is ANY painting non-inset shadow — an offset drop shadow that encloses a card as surely as a border does.
      const hit = prop === StyleProperty.BoxShadowInset ? shadows.some((sh) => sh.inset) : shadows.some((sh) => !sh.inset);
      return { ok: true, value: hit ? "present" : "absent" };
    }
    case StyleProperty.RingSpreadPx:
    case StyleProperty.RingColorSrgb: {
      const shadows = parseShadows(style.box_shadow ?? "");
      if (shadows === undefined) return style.box_shadow === undefined || style.box_shadow.trim() === "" ? incomplete("box-shadow") : { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `box-shadow "${style.box_shadow}" is not a shadow list the collector can normalize` };
      const ring = ringOf(shadows);
      if (prop === StyleProperty.RingSpreadPx) return { ok: true, value: ring === undefined ? 0 : ring.spread };
      if (ring === undefined) return { ok: true, value: "none" };
      const hex = toSrgbHex(ring.color);
      return hex === undefined ? { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `ring color "${ring.color}" is not an sRGB color the collector can normalize` } : { ok: true, value: hex };
    }
    case StyleProperty.BorderLeftStyle:
      return style.border_left_style === undefined || style.border_left_style === "" ? incomplete("border-left-style") : { ok: true, value: style.border_left_style.trim().toLowerCase() };
    case StyleProperty.TextDecorationLine:
      return style.text_decoration_line === undefined || style.text_decoration_line === "" ? incomplete("text-decoration-line") : { ok: true, value: style.text_decoration_line.trim().toLowerCase() };
    case StyleProperty.OverflowX:
      return style.overflow_x === undefined || style.overflow_x === "" ? incomplete("overflow-x") : { ok: true, value: style.overflow_x.trim().toLowerCase() };
    case StyleProperty.FillSrgb:
      return normalizePaint(prop, style.fill);
    case StyleProperty.StrokeSrgb:
      return normalizePaint(prop, style.stroke);
    case StyleProperty.StrokeWidthPx: {
      if (style.stroke_width === undefined || style.stroke_width.trim() === "") return incomplete("stroke-width");
      // A percentage or unitless width is not a px length: never read `10%` as 10 px (ADR-0094:D16).
      const v = px(style.stroke_width);
      return v === undefined ? { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `stroke-width "${style.stroke_width}" is not a px length` } : { ok: true, value: v };
    }
    case StyleProperty.StrokeDasharrayKind:
      return normalizeDasharray(style.stroke_dasharray);
    case StyleProperty.TextOverflow:
      return keyword(prop, style.text_overflow, "text-overflow");
    case StyleProperty.OverflowY:
      return keyword(prop, style.overflow_y, "overflow-y");
    case StyleProperty.MaxHeightPx:
      return normalizeMaxHeight(style.max_height);
    case StyleProperty.UserSelect:
      // The value in use (ADR-0094:D46): the collector resolved `auto` from the parent chain and editability.
      return keyword(prop, el.user_select?.resolved, "user-select");
    case StyleProperty.AnimationName:
      return normalizeAnimationName(style.animation_name);
    case StyleProperty.WhiteSpace:
      return keyword(prop, style.white_space, "white-space");
    case StyleProperty.RotationDeg:
      return normalizeRotation(style);
    case StyleProperty.MaskFadeEdges:
    case StyleProperty.MaskFadePx:
      return normalizeMaskFade(prop, el);
    case StyleProperty.ScrollPositionX:
      return normalizeScrollPosition(el);
  }
}

// Project the same longhands for both the shorthand and an explicit side.
// Older top-only observations cannot prove a uniform border.
export const borderColorFields = {
  [StyleProperty.BorderTopColorSrgb]: "border_top_color",
  [StyleProperty.BorderRightColorSrgb]: "border_right_color",
  [StyleProperty.BorderBottomColorSrgb]: "border_bottom_color",
  [StyleProperty.BorderLeftColorSrgb]: "border_left_color",
} as const;

const COLOR_PROPERTIES = new Set<StyleProperty>([StyleProperty.ColorSrgb, StyleProperty.BackgroundColorSrgb, StyleProperty.BorderColorSrgb, StyleProperty.BorderTopColorSrgb, StyleProperty.BorderRightColorSrgb, StyleProperty.BorderBottomColorSrgb, StyleProperty.BorderLeftColorSrgb, StyleProperty.OutlineColorSrgb, StyleProperty.RingColorSrgb, StyleProperty.FillSrgb, StyleProperty.StrokeSrgb]);

function normalizeExpected(prop: StyleProperty, v: Normalized): Normalized {
  if (COLOR_PROPERTIES.has(prop)) return toSrgbHex(String(v)) ?? String(v).toLowerCase();
  // Keyframes names are case-sensitive (ADR-0094:D46): only `none` ignores case.
  // An expected list is read as the observed one is (`pulse,spin` is `pulse, spin`); names keep their case.
  if (prop === StyleProperty.AnimationName && typeof v === "string") return animationList(v.split(",").map((t) => t.trim()));
  return typeof v === "string" ? v.toLowerCase() : v;
}

function matches(prop: StyleProperty, expected: Normalized, observed: Normalized, tolerance: number): boolean {
  // An angle matches the short way round: 179° and −179° are 2° apart (ADR-0094:D47).
  if (prop === StyleProperty.RotationDeg && typeof expected === "number" && typeof observed === "number") return angularDistance(expected, observed) <= tolerance;
  if (typeof expected === "number" && typeof observed === "number") return Math.abs(expected - observed) <= tolerance;
  return expected === observed;
}

/** ADR-0094:D47 — a rotation expectation is degrees in (−180, 180]: an exact value, every set member and every bound endpoint. */
function rotationExpectationProblem(want: unknown): string | undefined {
  const inRange = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > -180 && n <= 180;
  const numbers = isBound(want) ? [want.min, want.max].filter((n) => n !== undefined) : Array.isArray(want) ? want : [want];
  return numbers.every(inRange) ? undefined : `rotation_deg expects degrees in (−180, 180]; ${JSON.stringify(want)} is outside it`;
}

/**
 * SIS-1815 / ADR-0094:D47 — the load-time half of the rotation range rule, for `validateClaim`: an
 * out-of-range expectation is its own rule's contract defect (`contract-invalid`), so it never reaches
 * conflict detection beside a valid sibling on the same subject (ADR-0094:D2, D5). The operator checks
 * the same rule for a direct evaluation.
 */
export function styleExpectationProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const bag = value as Record<string, unknown>;
  return StyleProperty.RotationDeg in bag ? rotationExpectationProblem(bag[StyleProperty.RotationDeg]) : undefined;
}

// ---------------------------------------------------------------- custom_property (SIS-1769)

/** ADR-0094:D17's text normalization: trimmed, each run of whitespace one space, letters lowercased. */
const normalizeText = (v: string): string => v.trim().replace(/\s+/g, " ").toLowerCase();

// NOTE SIS-1769 KTD8 / ADR-0094:D17 — "a color the normalizer cannot read": CSS color syntax `toSrgbHex`
// does not parse. Functional color notation (including space-separated `rgb()`), a hex length it does not
// read, `currentcolor`, and the named and system color keywords. Against an expected sRGB color such a
// value is capability-unsupported (it may be the right color, the engine cannot tell); any OTHER value
// that differs is a fail, because a wrong value is a design defect (ADR-0094:D5). The table is fixed so
// the disposition of a value never depends on the browser.
const COLOR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix", "light-dark", "device-cmyk"]);
const COLOR_KEYWORDS = new Set(
  (
    "currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse " +
    "chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta " +
    "darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
    "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green " +
    "greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey " +
    "lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive " +
    "olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
    "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow " +
    "springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen " +
    "accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext " +
    "linktext mark marktext selecteditem selecteditemtext visitedtext"
  ).split(" "),
);
function isUnreadableColor(normalized: string): boolean {
  if (toSrgbHex(normalized) !== undefined) return false;
  const fn = /^([a-z-]+)\(.*\)$/.exec(normalized);
  if (fn !== null) return COLOR_FUNCTIONS.has(fn[1]!);
  return /^#[0-9a-f]+$/.test(normalized) || COLOR_KEYWORDS.has(normalized);
}

/** One side of a custom-property comparison: its normalized text, as hex when it is one sRGB color. */
const customComparable = (v: string): string => {
  const text = normalizeText(v);
  return toSrgbHex(text) ?? text;
};

/** ADR-0094:D17's valid map: non-empty, every name `--…`, every expectation a non-empty string or a non-empty set of them. */
export function customPropertyProblem(map: unknown): string | undefined {
  if (typeof map !== "object" || map === null || Array.isArray(map)) return "custom_property must be a map from custom property names to expected values";
  const entries = Object.entries(map);
  if (entries.length === 0) return "custom_property map is empty";
  for (const [name, want] of entries) {
    if (!name.startsWith("--")) return `custom_property name "${name}" does not start with --`;
    const members = Array.isArray(want) ? want : [want];
    if (Array.isArray(want) && want.length === 0) return `custom_property "${name}" has an empty allowed set`;
    if (members.some((m) => typeof m !== "string" || m.trim() === "")) return `custom_property "${name}" expects a non-empty string or a non-empty set of non-empty strings (bounds and numbers are not allowed)`;
  }
  return undefined;
}

type CustomVerdict = { readonly kind: "match" } | { readonly kind: "mismatch"; readonly detail: string } | { readonly kind: "unread"; readonly detail: string } | { readonly kind: "unsupported"; readonly detail: string };

/**
 * NOTE SIS-1769 KTD10 / ADR-0094:D18 — three outcomes, never collapsed: no read for the name (the run
 * did not read it) is `subject-missing`; the missing variant (the browser reported no value) fails, and
 * its observation stays the missing variant; a value is compared. A missing read never equals any
 * expected value, the text "missing" included.
 */
/** One requested name with its expectation normalized once per rule (it does not depend on the element). */
type CustomExpectation = { readonly name: string; readonly want: unknown; readonly comparables: readonly string[]; readonly expectsColor: boolean };

function customExpectation(name: string, want: string | readonly string[]): CustomExpectation {
  const members = typeof want === "string" ? [want] : want;
  return { name, want, comparables: members.map(customComparable), expectsColor: members.some((m) => toSrgbHex(normalizeText(m)) !== undefined) };
}

function judgeCustomProperty(x: CustomExpectation, el: ObservedElement): { verdict: CustomVerdict; observed: unknown } {
  const read = el.custom_properties?.[x.name];
  if (read === undefined) return { verdict: { kind: "unread", detail: `custom property "${x.name}" was not read` }, observed: undefined };
  if (read.kind === CustomPropertyReadKind.Missing) return { verdict: { kind: "mismatch", detail: `custom_property ${x.name}: expected ${JSON.stringify(x.want)}, observed missing (the property has no computed value)` }, observed: { kind: CustomPropertyReadKind.Missing } };
  const observed = customComparable(read.value);
  if (x.comparables.includes(observed)) return { verdict: { kind: "match" }, observed };
  if (x.expectsColor && isUnreadableColor(normalizeText(read.value))) return { verdict: { kind: "unsupported", detail: `custom property ${x.name} "${read.value}" is a color the collector cannot normalize to sRGB` }, observed };
  return { verdict: { kind: "mismatch", detail: `custom_property ${x.name}: expected ${JSON.stringify(x.want)}, observed ${JSON.stringify(observed)}` }, observed };
}

export function styleProblem(rule: ResolvedRule): string | undefined {
  const e = rule.expected;
  if (e.role_ref !== undefined) return (`unresolved role_ref "${e.role_ref}"`);
  const value = e.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return ("computed-style expects an object of normalized properties (or a role_ref resolving to one)");
  const all = Object.entries(value);
  if (all.length === 0) return ("computed-style expectation is empty");
  for (const [k] of all) if (k !== CUSTOM_PROPERTY && !SUPPORTED.has(k)) return (`"${k}" is not a supported normalized style property`);
  const rotationProblem = styleExpectationProblem(value);
  if (rotationProblem !== undefined) return (rotationProblem);
  // SIS-1769 KTD6 — decode admits one nested map per `value` bag; only `custom_property` may hold one,
  // and a malformed one is this rule's own contract defect.
  for (const [k, want] of all) {
    if (k === CUSTOM_PROPERTY || typeof want !== "object" || want === null || Array.isArray(want)) continue;
    if (!Object.keys(want).every((b) => b === "min" || b === "max")) return `"${k}" holds a map; only custom_property may`;
    // The nested map allowed for custom properties also admits strings and arrays
    // here. Adding tolerance to a string would concatenate rather than add.
    if (!isBound(want) || !Object.values(want).every(Number.isFinite)) return `"${k}" needs a finite numeric min or max`;
    if (want.min !== undefined && want.max !== undefined && want.min > want.max) return `"${k}" has min greater than max`;
  }
  if (CUSTOM_PROPERTY in value) {
    const problem = customPropertyProblem((value as Record<string, unknown>)[CUSTOM_PROPERTY]);
    if (problem !== undefined) return (problem);
  }
  if (typeof e.tolerance !== "number" || !(e.tolerance >= 0)) return "tolerance must be a non-negative number";
  return undefined;
}

export function evaluateComputedStyle(rule: ResolvedRule, snapshot: Snapshot): OperatorOutcome {
  const problem = styleProblem(rule);
  if (problem) return invalid(problem);
  const e = rule.expected;
  const value = e.value!;
  const all = Object.entries(value);
  const custom = Object.entries((customPropertyMap(value) ?? {}) as Record<string, string | readonly string[]>).map(([name, want]) => customExpectation(name, want));
  const entries = all.filter(([k]) => k !== CUSTOM_PROPERTY);
  const tolerance = e.tolerance!;

  const resolved = resolveSoleSubject(rule, snapshot, "computed-style");
  if (!resolved.ok) return resolved.error;

  const expectedOut: Record<string, unknown> = Object.fromEntries(all);
  const observedOut: Record<string, unknown> = {};
  const mismatches: string[] = [];
  const customObserved: Record<string, unknown> = {};
  const missingNames = new Set<string>();
  // NOTE SIS-1769 review i-6878 / ADR-0094:D5, D18 — in a rule that carries `custom_property`, a
  // confirmed violation (a missing read, a wrong value) dominates the parts the run cannot judge: an
  // unread name or an unreadable value is deferred, and only decides the rule when nothing failed. A
  // rule without `custom_property` keeps the first-unavailable order every existing key has (D15).
  let deferred: { readonly reason: UnverifiedReason; readonly detail: string } | undefined;
  const unjudgeable = (reason: UnverifiedReason, detail: string): OperatorOutcome | undefined => {
    if (custom.length === 0) return unavailable(reason, detail);
    deferred ??= { reason, detail };
    return undefined;
  };
  for (const el of resolved.value.elements) {
    for (const x of custom) {
      const { verdict, observed } = judgeCustomProperty(x, el);
      if (verdict.kind === "unread") {
        unjudgeable(UnverifiedReason.SubjectMissing, verdict.detail);
        continue;
      }
      // A missing read on an earlier element stays the observation: a later element's value never hides it.
      if (!missingNames.has(x.name)) customObserved[x.name] = observed;
      if (el.custom_properties?.[x.name]?.kind === CustomPropertyReadKind.Missing) missingNames.add(x.name);
      if (verdict.kind === "unsupported") unjudgeable(UnverifiedReason.CapabilityUnsupported, verdict.detail);
      if (verdict.kind === "mismatch") mismatches.push(verdict.detail);
    }
    for (const [k, want] of entries) {
      const prop = k as StyleProperty;
      const got = normalize(prop, el);
      if (!got.ok) {
        const stop = unjudgeable(got.reason, got.detail);
        if (stop !== undefined) return stop;
        continue;
      }
      // The percentage sentinel makes a pixel cap fail. It cannot establish
      // that a percentage corner reaches a positive pixel minimum.
      if (prop === StyleProperty.BorderRadiusPx && got.value === Infinity && isBound(want) && want.max === undefined) {
        const stop = unjudgeable(UnverifiedReason.CapabilityUnsupported, "A percentage radius cannot prove a minimum in pixels");
        if (stop) return stop;
        continue;
      }
      observedOut[k] = got.value;
      // NOTE SIS-1815 / ADR-0094:D46 — an observed `max-height: none` is no cap: it fails every `max` bound
      // and meets a `min`-only bound, before the numeric-only check below would call the bound a mistake.
      if (isBound(want) && prop === StyleProperty.MaxHeightPx && got.value === "none") {
        if (want.max === undefined) continue;
        mismatches.push(`${k}: expected ${JSON.stringify(want)}, observed "none" (no limit)`);
        continue;
      }
      // A bound applies to a numeric property only; a bounded string is a contract mistake, never a pass.
      if (isBound(want)) {
        if (typeof got.value !== "number") return invalid(`"${k}" is bounded (min/max) but is not a numeric property`);
        if ((want.min === undefined || got.value >= want.min - tolerance) && (want.max === undefined || got.value <= want.max + tolerance)) continue;
        mismatches.push(`${k}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got.value)}`);
        continue;
      }
      const allowed = Array.isArray(want) ? want : [want];
      const hit = allowed.some((w) => matches(prop, normalizeExpected(prop, w as Normalized), got.value, tolerance));
      if (!hit) mismatches.push(`${k}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got.value)}`);
    }
  }
  if (custom.length > 0) observedOut[CUSTOM_PROPERTY] = customObserved;
  if (mismatches.length > 0) return violated(expectedOut, observedOut, [...mismatches, ...(deferred !== undefined ? [`also not judged: ${deferred.detail}`] : [])].join("; "));
  if (deferred !== undefined) return unavailable(deferred.reason, deferred.detail);
  return satisfied(expectedOut, observedOut);
}
