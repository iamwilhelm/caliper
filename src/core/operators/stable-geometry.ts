// NOTE ADR-0094 D3 — stable-geometry@1: the DECLARED rectangle fields of each
// bound subject stay within tolerance between two named, completed states in the
// same coordinate frame. Node identity is not an input (R40/AC2): the `shifting`
// calibration case keeps every DOM node and still fails because its rendered
// tops/heights moved. A subject missing after the transition, an ambiguous
// singular match, a non-finite coordinate, or a frame mismatch is `unavailable`.
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Snapshot } from "../schema/snapshot-schema";
import { invalid, type OperatorOutcome, satisfied, violated } from "./outcome";
import { resolveGeometryElement } from "./subjects";

/** Rect fields a rule may declare stable — values are the rect keys so `rect[field]` is the read. */
export enum RectField {
  X = "x",
  Y = "y",
  Width = "width",
  Height = "height",
}

export type GeometryDelta = { readonly subject: string; readonly field: RectField; readonly before: number; readonly after: number; readonly delta: number };

function isRectField(v: unknown): v is RectField {
  return typeof v === "string" && (Object.values(RectField) as string[]).includes(v);
}

export function evaluateStableGeometry(rule: ResolvedRule, before: Snapshot, after: Snapshot): OperatorOutcome {
  const e = rule.expected;
  const fields = e.stable_fields;
  if (!Array.isArray(fields) || fields.length === 0 || !fields.every(isRectField)) return invalid("stable-geometry needs a non-empty stable_fields list of rect fields");
  if (e.unit !== "css-px") return invalid(`geometry is measured in css-px, not ${String(e.unit)}`);
  if (typeof e.tolerance !== "number" || !(e.tolerance >= 0)) return invalid("tolerance must be a non-negative number (exact = 0)");
  if (e.coordinate_frame === undefined) return invalid("a stable-geometry rule must name its coordinate_frame");
  const tol = e.tolerance;
  const frame = e.coordinate_frame;
  const expected = { stable_fields: fields, tolerance: tol, coordinate_frame: frame };

  const deltas: GeometryDelta[] = [];
  for (const s of rule.subjects) {
    const b = resolveGeometryElement(rule, before, s.semantic_id, frame);
    if (!b.ok) return b.error;
    const a = resolveGeometryElement(rule, after, s.semantic_id, frame);
    if (!a.ok) return a.error;
    for (const f of fields) {
      const bv = b.value.rect[f];
      const av = a.value.rect[f];
      const delta = Math.abs(av - bv);
      if (delta > tol) deltas.push({ subject: s.semantic_id, field: f, before: bv, after: av, delta });
    }
  }
  return deltas.length === 0 ? satisfied(expected, []) : violated(expected, deltas, `${deltas.length} field(s) moved beyond ${tol}px`);
}
