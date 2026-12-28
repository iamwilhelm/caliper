// NOTE SIS-1819 / ADR-0094:D97 (as amended by PA-30) and D100 (PA-32), plan-0652 KTD7 — the readers behind
// computed-style@1's `mask_fade_edges`, `mask_fade_px` and `scroll_position_x`. Each is a pure function of facts the
// collector recorded, so the core never sees a DOM (ADR-0094:D1).
//
// The fade reader reads the DECLARED mask, never the pixels it paints. It accepts exactly the shapes the product
// writes (main.css's start / mid / end gradients, `none`) and refuses everything else, quoting it: a reader that
// guessed at another gradient would let a mask that hides the element pass as a fade. Because a sized, repeated or
// offset gradient can hide the element while its declared edges still read as a fade, the seven mask-geometry
// properties are checked first: any non-initial one refuses both keys. The initial values are Chromium 145's
// serialization, observed with `getPropertyValue` (the same calls the collector makes), not the CSS grammar's
// spelling.

/** The edges a fade reads as (ADR-0094:D97). */
export enum MaskFadeEdges {
  None = "none",
  Left = "left",
  Right = "right",
  Both = "both",
}

/** Where a horizontal scroller stands (ADR-0094:D100). */
export enum ScrollPositionX {
  Start = "start",
  Mid = "mid",
  End = "end",
}

export type MaskGeometry = {
  readonly mask_size: string;
  readonly mask_repeat: string;
  readonly mask_position: string;
  readonly mask_origin: string;
  readonly mask_clip: string;
  readonly mask_composite: string;
  readonly mask_mode: string;
};

/** Each recorded field with its CSS name and its initial value as Chromium 145 serializes it (observed, not recalled). */
const GEOMETRY_INITIAL: readonly (readonly [keyof MaskGeometry, string, string])[] = [
  ["mask_size", "mask-size", "auto"],
  ["mask_repeat", "mask-repeat", "repeat"],
  ["mask_position", "mask-position", "0% 0%"],
  ["mask_origin", "mask-origin", "border-box"],
  ["mask_clip", "mask-clip", "border-box"],
  ["mask_composite", "mask-composite", "add"],
  ["mask_mode", "mask-mode", "match-source"],
];

/**
 * The first mask-geometry property that is not at its initial value, quoted (`mask-size "1px 100%" ...`), or
 * `undefined` when all seven are initial. A multi-layer list (`auto, auto`) is not the initial value either.
 */
export function maskGeometryProblem(geometry: MaskGeometry): string | undefined {
  for (const [field, css, initial] of GEOMETRY_INITIAL) {
    const raw = geometry[field];
    if (raw.trim().toLowerCase() !== initial) return `${css} "${raw}" is not its initial value (${initial}); a sized, repeated or offset mask is not read as a fade`;
  }
  return undefined;
}

export type MaskFadeRead =
  | { readonly ok: true; readonly edges: MaskFadeEdges; readonly px: number | "none" }
  | { readonly ok: false; readonly detail: string };

/** The index of the `)` that closes the `(` at `open`, or -1 when the parentheses are unbalanced. */
function closingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") depth += 1;
    if (s[i] === ")") depth -= 1;
    if (depth === 0) return i;
  }
  return -1;
}

/** Split on the commas outside any parentheses. */
function topLevelCommas(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of s) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

enum StopAlpha {
  Opaque = "opaque",
  Transparent = "transparent",
}

// NOTE a mask paints by its alpha in `match-source` mode (the initial mode the geometry check requires), so only the
// alpha decides: 1 is opaque, 0 is transparent, anything between is a partial alpha D97 refuses. The keyword set is
// the colors a hand-written gradient uses; Chromium itself serializes them as `rgb()` / `rgba()`.
function alphaOf(color: string): StopAlpha | undefined {
  if (color === "transparent") return StopAlpha.Transparent;
  if (color === "black" || color === "white") return StopAlpha.Opaque;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(color);
  if (hex !== null) {
    const h = hex[1]!;
    const a = h.length === 4 ? h[3]! + h[3]! : h.length === 8 ? h.slice(6) : "ff";
    return a === "ff" ? StopAlpha.Opaque : a === "00" ? StopAlpha.Transparent : undefined;
  }
  const rgb = /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/.exec(color);
  if (rgb === null) return undefined;
  const alpha = rgb[1] === undefined ? 1 : Number(rgb[1]);
  return alpha === 1 ? StopAlpha.Opaque : alpha === 0 ? StopAlpha.Transparent : undefined;
}

enum StopAt {
  /** No position written: the browser spaces it. */
  Unplaced = "unplaced",
  /** `<n>px` from the left edge. */
  FromLeft = "from-left",
  /** `calc(100% - <n>px)`: n px from the right edge. */
  FromRight = "from-right",
}

type Stop = { readonly alpha: StopAlpha; readonly at: StopAt; readonly px: number };

const PX = /^(\d+\.?\d*|\.\d+)px$/;
const FROM_RIGHT = /^calc\(\s*100%\s*-\s*(\d+\.?\d*|\.\d+)px\s*\)$/;

/** One `<color> [<position>]` stop, or `undefined` for any other form (another unit, two positions, a hint). */
function parseStop(stop: string): Stop | undefined {
  const fn = /^[a-z-]+\(/.exec(stop);
  const colorEnd = fn === null ? stop.search(/\s|$/) : closingParen(stop, fn[0].length - 1) + 1;
  if (colorEnd <= 0) return undefined;
  const alpha = alphaOf(stop.slice(0, colorEnd));
  if (alpha === undefined) return undefined;
  const position = stop.slice(colorEnd).trim();
  if (position === "") return { alpha, at: StopAt.Unplaced, px: 0 };
  const left = PX.exec(position);
  if (left !== null) return { alpha, at: StopAt.FromLeft, px: Number(left[1]) };
  const right = FROM_RIGHT.exec(position);
  if (right !== null) return { alpha, at: StopAt.FromRight, px: Number(right[1]) };
  return undefined;
}

const isEdge = (s: Stop | undefined): boolean => s !== undefined && s.alpha === StopAlpha.Transparent && s.at === StopAt.Unplaced;
const isOpaqueAt = (s: Stop | undefined, at: StopAt): boolean => s !== undefined && s.alpha === StopAlpha.Opaque && s.at === at;

/**
 * ADR-0094:D97's reading of a recorded `mask-image`. The stops must be exactly one of the product's shapes:
 * a left fade `transparent, opaque <n>px`, a right fade `opaque calc(100% - <n>px), transparent`, or both in
 * sequence. Anything else — no direction (which means "to bottom"), a partial alpha, extra stops, unequal edges —
 * is refused, so a gradient the reader does not understand never reads as a fade.
 */
export function readMaskFade(raw: string): MaskFadeRead {
  const refuse = (why: string): MaskFadeRead => ({ ok: false, detail: `mask-image "${raw}" ${why}` });
  const s = raw.trim().toLowerCase();
  if (s === "none") return { ok: true, edges: MaskFadeEdges.None, px: "none" };
  const head = "linear-gradient(";
  if (!s.startsWith(head)) return refuse("is not a single linear-gradient (an image, another gradient kind or several layers)");
  if (closingParen(s, head.length - 1) !== s.length - 1) return refuse("is not a single linear-gradient layer");
  const [direction, ...stopTexts] = topLevelCommas(s.slice(head.length, -1));
  if (direction !== "to right" && direction !== "90deg") return refuse("does not run toward the right (to right or 90deg)");
  const stops = stopTexts.map(parseStop);
  if (stops.some((st) => st === undefined)) return refuse("has a stop that is not a fully opaque or fully transparent color at <n>px or calc(100% - <n>px)");

  // The left fade is the first two stops, the right fade the last two; nothing may sit between them.
  const left = isEdge(stops[0]) && isOpaqueAt(stops[1], StopAt.FromLeft);
  const right = isEdge(stops[stops.length - 1]) && isOpaqueAt(stops[stops.length - 2], StopAt.FromRight);
  const expectedCount = (left ? 2 : 0) + (right ? 2 : 0);
  if (expectedCount === 0 || stops.length !== expectedCount) return refuse("is not a left fade (transparent, then opaque at <n>px), a right fade (opaque at calc(100% - <n>px), then transparent) or both");
  const leftPx = stops[1]!.px;
  const rightPx = stops[stops.length - 2]!.px;
  if (left && right) return leftPx === rightPx ? { ok: true, edges: MaskFadeEdges.Both, px: leftPx } : refuse(`fades its edges by different lengths (${leftPx}px and ${rightPx}px)`);
  return left ? { ok: true, edges: MaskFadeEdges.Left, px: leftPx } : { ok: true, edges: MaskFadeEdges.Right, px: rightPx };
}

/**
 * ADR-0094:D100 — the position from the browser's own offset. A negative offset (an RTL scroller) and a surface
 * that does not overflow are `start`; the 1px end slack is the product's `scrollPositionOf`'s, so a fractional
 * offset one short of the range still reads `end`.
 */
export function scrollPositionX(scrollLeftPx: number, overflowXExcessPx: number): ScrollPositionX {
  if (scrollLeftPx <= 0) return ScrollPositionX.Start;
  if (scrollLeftPx >= overflowXExcessPx - 1) return ScrollPositionX.End;
  return ScrollPositionX.Mid;
}
