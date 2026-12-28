// NOTE SIS-1815 / ADR-0094:D47 (plan-0648 KTD6) — an element's own rotation, read from its computed
// `rotate`, `scale` and `transform`, composed in that order as CSS Transforms 2 composes the individual
// transform properties before `transform`. Only the 2D linear part matters: a translation never turns an
// element, and an ancestor's transform is not this element's (the bounding rect would include it, which
// is why the angle is not read from geometry). The angle is defined only when the composed linear part is
// a rotation with a uniform positive scale, or a positive scale on each axis with no rotation; a skew, a
// reflection, a non-uniform scale combined with a rotation and every 3D value have no one angle, so they
// are refused, never read as their nearest rotation (ADR-0094:D5).
//
// The accepted input is what Chromium serializes for the consumers' CSS, nothing wider:
// - `rotate`: `none`, `<number><deg|rad|grad|turn>` (Chromium writes deg), or `0 0 <k> <angle>` with k ≠ 0
//   (a z-axis vector it keeps as written); `x …`, `y …` and any other vector are 3D.
// - `scale`: `none`, one number, two numbers, or three whose third is 1.
// - `transform`: `none` or `matrix(a, b, c, d, e, f)`; `matrix3d(…)`, even the identity, is 3D.

/** A 2×2 linear map, CSS column-major: x′ = a·x + c·y, y′ = b·x + d·y. */
type Linear = { readonly a: number; readonly b: number; readonly c: number; readonly d: number };

export type RotationRead = { readonly ok: true; readonly deg: number } | { readonly ok: false; readonly detail: string };

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const ANGLE = new RegExp(`^(${NUMBER})(deg|rad|grad|turn)$`);
const TO_DEG: Record<string, number> = { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 };
/** Relative tolerance of the classification: absorbs Chromium's six significant digits in `matrix()`. */
const EPSILON = 1e-4;

const finite = (raw: string): number | undefined => {
  if (!new RegExp(`^${NUMBER}$`).test(raw)) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
};

function angleDeg(raw: string): number | undefined {
  const m = ANGLE.exec(raw);
  if (m === null) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n * TO_DEG[m[2]!]! : undefined;
}

const rotationMatrix = (deg: number): Linear => {
  const t = (deg * Math.PI) / 180;
  return { a: Math.cos(t), b: Math.sin(t), c: -Math.sin(t), d: Math.cos(t) };
};

/** The `rotate` property's z angle in degrees (`none` is 0). */
function parseRotate(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  if (s === "none") return 0;
  const parts = s.split(/\s+/);
  if (parts.length === 1) return angleDeg(parts[0]!);
  // A vector form is a z rotation only when x and y are zero; its sign turns the angle the other way.
  if (parts.length !== 4) return undefined;
  const [x, y, z] = parts.slice(0, 3).map(finite);
  const deg = angleDeg(parts[3]!);
  if (x !== 0 || y !== 0 || z === undefined || z === 0 || deg === undefined) return undefined;
  return Math.sign(z) * deg;
}

function parseScale(raw: string): Linear | undefined {
  const s = raw.trim().toLowerCase();
  if (s === "none") return { a: 1, b: 0, c: 0, d: 1 };
  const values = s.split(/\s+/).map(finite);
  if (values.some((v) => v === undefined) || values.length > 3) return undefined;
  const [x, y = x, z = 1] = values as number[];
  if (x === undefined || z !== 1) return undefined;
  return { a: x, b: 0, c: 0, d: y! };
}

function parseTransform(raw: string): Linear | undefined {
  const s = raw.trim().toLowerCase();
  if (s === "none") return { a: 1, b: 0, c: 0, d: 1 };
  const m = /^matrix\(([^()]*)\)$/.exec(s);
  if (m === null) return undefined;
  const values = m[1]!.split(",").map((v) => finite(v.trim()));
  if (values.length !== 6 || values.some((v) => v === undefined)) return undefined;
  const [a, b, c, d] = values as number[];
  return { a: a!, b: b!, c: c!, d: d! };
}

/** `left · right`: apply `right` first, then `left` (column vectors). */
const compose = (left: Linear, right: Linear): Linear => ({
  a: left.a * right.a + left.c * right.b,
  b: left.b * right.a + left.d * right.b,
  c: left.a * right.c + left.c * right.d,
  d: left.b * right.c + left.d * right.d,
});

/**
 * Map an angle into (−180, 180]. Nothing is rounded (operators never round, KTD12): an angle within 1e-9° of
 * the open end −180 is the closed end 180, so float noise in `atan2` cannot report a half-turn as −180.
 */
export function normalizeDeg(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  const inRange = wrapped > 180 ? wrapped - 360 : wrapped;
  if (inRange <= -180 + 1e-9) return 180;
  // Never `-0`: an observed angle is reported, and `-0` prints as 0 while comparing unequal under Object.is.
  return inRange === 0 ? 0 : inRange;
}

/** The angle between two directions taken the short way round, in [0, 180]. */
export function angularDistance(a: number, b: number): number {
  return Math.abs(normalizeDeg(a - b));
}

/**
 * The element's own rotation in degrees in (−180, 180], positive clockwise (y points down on screen), or the
 * reason it has none. Every input is a recorded raw string; an absent one is the caller's `subject-missing`.
 */
export function readRotation(raw: { readonly rotate: string; readonly scale: string; readonly transform: string }): RotationRead {
  const quoted = `rotate "${raw.rotate}", scale "${raw.scale}", transform "${raw.transform}"`;
  const rotateDeg = parseRotate(raw.rotate);
  const s = parseScale(raw.scale);
  const m = parseTransform(raw.transform);
  if (rotateDeg === undefined || s === undefined || m === undefined) return { ok: false, detail: `rotation_deg: ${quoted} is not a 2D rotate, scale and matrix the collector can read (a 3D value, a vector other than z, an unknown unit or an empty value)` };
  // NOTE R·X is a rotation with a uniform scale exactly when X = S·M is one, and its angle is the rotate
  // angle plus X's. Taking the angle that way keeps the common case exact (a lone `rotate: 359deg` reads
  // −1, not −1.0000000000000x), where an atan2 over the full product would carry the sin/cos noise.
  const X = compose(s, m);
  const L = compose(rotationMatrix(rotateDeg), X);
  const det = X.a * X.d - X.b * X.c;
  if (!(det > 0)) return { ok: false, detail: `rotation_deg: ${quoted} composes to a reflection or a degenerate map, which has no one angle` };
  const k = Math.sqrt(det);
  const eps = EPSILON * k;
  // A rotation with a uniform scale is [[k·cos, −k·sin], [k·sin, k·cos]]: a = d and c = −b.
  if (Math.abs(X.a - X.d) <= eps && Math.abs(X.c + X.b) <= eps) return { ok: true, deg: normalizeDeg(rotateDeg + (Math.atan2(X.b, X.a) * 180) / Math.PI) };
  // A positive scale on each axis, unrotated, is diagonal with positive entries.
  if (Math.abs(L.b) <= eps && Math.abs(L.c) <= eps && L.a > 0 && L.d > 0) return { ok: true, deg: 0 };
  return { ok: false, detail: `rotation_deg: ${quoted} composes to a skew or a non-uniform scale with a rotation, which has no one angle` };
}
