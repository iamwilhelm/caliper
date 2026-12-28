// NOTE ADR-0094 D3 — spatial-relation@1: edges/centers align, one rect contains
// another, two rects are disjoint on an axis, one precedes another with a gap, a
// header spans the union of its members, or an edge path connects two nodes. Every rule NAMES its coordinate frame
// and tolerance (R13) — there is no hidden "close enough" — and both rects must
// have been recorded in that frame or there is no verdict. Fractional px, no
// rounding (KTD12). These are the rules emitted by grid and sequence
// blocks (R9). Their geometry is independent of the fixture.
import * as Schema from "effect/Schema";
import { UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import { decodeWith, FiniteNumber, NonEmptyString } from "../schema/decode";
import type { Rect, Snapshot } from "../schema/snapshot-schema";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { resolveGeometryElement } from "./subjects";

export enum SpatialRelationKind {
  Align = "align",
  Contains = "contains",
  Disjoint = "disjoint",
  Order = "order",
  Span = "span",
  Connects = "connects",
}

export enum RectEdge {
  Top = "top",
  Bottom = "bottom",
  Left = "left",
  Right = "right",
  CenterX = "center-x",
  CenterY = "center-y",
}

export enum Axis {
  X = "x",
  Y = "y",
}

// Decode the open DVL operand here so a misspelled optional field (e.g. maxGap)
// invalidates only this claim. Each relation admits exactly its own fields.
const RelationSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal(SpatialRelationKind.Align), edge: Schema.Enums(RectEdge), of: NonEmptyString, to: NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal(SpatialRelationKind.Contains), outer: NonEmptyString, inner: NonEmptyString, axis: Schema.optional(Schema.Enums(Axis)) }),
  Schema.Struct({ kind: Schema.Literal(SpatialRelationKind.Disjoint), axis: Schema.Enums(Axis), a: NonEmptyString, b: NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal(SpatialRelationKind.Order), axis: Schema.Enums(Axis), before: NonEmptyString, after: NonEmptyString,
    min_gap: FiniteNumber, max_gap: Schema.optional(FiniteNumber),
  }),
  Schema.Struct({ kind: Schema.Literal(SpatialRelationKind.Span), header: NonEmptyString, members: Schema.Array(NonEmptyString).pipe(Schema.minItems(1)) }),
  Schema.Struct({ kind: Schema.Literal(SpatialRelationKind.Connects), edge: NonEmptyString, from: NonEmptyString, to: NonEmptyString }),
);
export type SpatialRelation = typeof RelationSchema.Type;
const decodeRelation = decodeWith(RelationSchema);

function edge(r: Rect, e: RectEdge): number {
  switch (e) {
    case RectEdge.Top:
      return r.y;
    case RectEdge.Bottom:
      return r.y + r.height;
    case RectEdge.Left:
      return r.x;
    case RectEdge.Right:
      return r.x + r.width;
    case RectEdge.CenterX:
      return r.x + r.width / 2;
    case RectEdge.CenterY:
      return r.y + r.height / 2;
  }
}

/** The smallest gap between two rects on one axis (0 when they overlap or touch). */
function axisGap(aLo: number, aHi: number, bLo: number, bHi: number): number {
  return Math.max(0, bLo - aHi, aLo - bHi);
}

/** How far apart two rects are: 0 when they intersect or touch, else the larger of the x/y gaps. */
function rectGap(a: Rect, b: Rect): number {
  return Math.max(axisGap(a.x, a.x + a.width, b.x, b.x + b.width), axisGap(a.y, a.y + a.height, b.y, b.y + b.height));
}

type Got = { ok: true; rect: Rect; subpaths: number | undefined } | { ok: false; outcome: OperatorOutcome };

function checkedRelation(rule: ResolvedRule): SpatialRelation | string {
  const result = decodeRelation(rule.expected.relation);
  if (!result.ok) return result.error.path ? `relation.${result.error.path}: ${result.error.message}` : "spatial-relation needs a relation with a known kind";
  const rel = result.value;
  if (rule.expected.unit !== "css-px") return `spatial relations are measured in css-px, not ${String(rule.expected.unit)}`;
  // Validate the operands themselves. Declaring a second subject does not prevent
  // a relation from comparing the first box to itself.
  const operands = (...ids: string[]) => {
    if (new Set(ids).size !== ids.length) return rel.kind + " requires distinct subjects";
    if (!ids.every(id => rule.subjects.some(s => s.semantic_id === id))) return rel.kind + " requires declared subjects";
    return rel;
  };
  switch (rel.kind) {
    case SpatialRelationKind.Align:
      return operands(rel.of, rel.to);
    case SpatialRelationKind.Contains:
      return operands(rel.outer, rel.inner);
    case SpatialRelationKind.Disjoint:
      return operands(rel.a, rel.b);
    case SpatialRelationKind.Order:
      if (rel.max_gap !== undefined && rel.max_gap < rel.min_gap) return "order max_gap must be at least min_gap";
      return operands(rel.before, rel.after);
    case SpatialRelationKind.Span:
      return operands(rel.header, ...rel.members);
    case SpatialRelationKind.Connects:
      return operands(rel.edge, rel.from, rel.to);
  }
}

export function spatialProblem(rule: ResolvedRule): string | undefined {
  const result = checkedRelation(rule);
  return typeof result === "string" ? result : undefined;
}

export function evaluateSpatialRelation(rule: ResolvedRule, snapshot: Snapshot): OperatorOutcome {
  const e = rule.expected;
  const rel = checkedRelation(rule);
  if (typeof rel === "string") return invalid(rel);
  if (typeof e.tolerance !== "number" || !(e.tolerance >= 0)) return invalid("tolerance must be a non-negative number (exact = 0)");
  if (e.coordinate_frame === undefined) return invalid("a spatial rule must name its coordinate_frame");
  const tol = e.tolerance;
  const frame = e.coordinate_frame;
  const expected = { relation: rel, tolerance: tol, coordinate_frame: frame };

  const get = (id: string): Got => {
    const el = resolveGeometryElement(rule, snapshot, id, frame);
    return el.ok ? { ok: true, rect: el.value.rect, subpaths: el.value.svg_subpaths } : { ok: false, outcome: el.error };
  };

  switch (rel.kind) {
    case SpatialRelationKind.Align: {
      const of = get(rel.of);
      if (!of.ok) return of.outcome;
      const to = get(rel.to);
      if (!to.ok) return to.outcome;
      const a = edge(of.rect, rel.edge);
      const b = edge(to.rect, rel.edge);
      const delta = Math.abs(a - b);
      const observed = { of: a, to: b, delta };
      return delta <= tol ? satisfied(expected, observed) : violated(expected, observed, `${rel.of}.${rel.edge} − ${rel.to}.${rel.edge} = ${delta} > ${tol}`);
    }
    case SpatialRelationKind.Contains: {
      const outer = get(rel.outer);
      if (!outer.ok) return outer.outcome;
      const inner = get(rel.inner);
      if (!inner.ok) return inner.outcome;
      const o = outer.rect;
      const i = inner.rect;
      // An optional axis restricts containment to one dimension (a lane HEAD contains its
      // lifeline horizontally while the lifeline runs far below it).
      const xExcess = Math.max(o.x - i.x, i.x + i.width - (o.x + o.width), 0);
      const yExcess = Math.max(o.y - i.y, i.y + i.height - (o.y + o.height), 0);
      const excess = rel.axis === Axis.X ? xExcess : rel.axis === Axis.Y ? yExcess : Math.max(xExcess, yExcess);
      const observed = { outer: o, inner: i, excess, ...(rel.axis !== undefined ? { axis: rel.axis } : {}) };
      return excess <= tol ? satisfied(expected, observed) : violated(expected, observed, `${rel.inner} exceeds ${rel.outer} by ${excess}px`);
    }
    case SpatialRelationKind.Disjoint: {
      const a = get(rel.a);
      if (!a.ok) return a.outcome;
      const b = get(rel.b);
      if (!b.ok) return b.outcome;
      const [aLo, aHi] = rel.axis === Axis.X ? [a.rect.x, a.rect.x + a.rect.width] : [a.rect.y, a.rect.y + a.rect.height];
      const [bLo, bHi] = rel.axis === Axis.X ? [b.rect.x, b.rect.x + b.rect.width] : [b.rect.y, b.rect.y + b.rect.height];
      const overlap = Math.max(0, Math.min(aHi, bHi) - Math.max(aLo, bLo));
      const observed = { a: [aLo, aHi], b: [bLo, bHi], overlap };
      return overlap <= tol ? satisfied(expected, observed) : violated(expected, observed, `${rel.a} and ${rel.b} overlap by ${overlap}px on ${rel.axis}`);
    }
    case SpatialRelationKind.Order: {
      const before = get(rel.before);
      if (!before.ok) return before.outcome;
      const after = get(rel.after);
      if (!after.ok) return after.outcome;
      const beforeEnd = rel.axis === Axis.X ? before.rect.x + before.rect.width : before.rect.y + before.rect.height;
      const afterStart = rel.axis === Axis.X ? after.rect.x : after.rect.y;
      const gap = afterStart - beforeEnd;
      const observed = { before_end: beforeEnd, after_start: afterStart, gap };
      const aboveMin = gap + tol >= rel.min_gap;
      const belowMax = rel.max_gap === undefined || gap - tol <= rel.max_gap;
      return aboveMin && belowMax
        ? satisfied(expected, observed)
        : violated(expected, observed, `${rel.after} does not follow ${rel.before} on ${rel.axis} within [${rel.min_gap}, ${rel.max_gap ?? "∞"}] (gap ${gap})`);
    }
    case SpatialRelationKind.Connects: {
      // NOTE SIS-1367 #8 — a `data-id` names an edge's endpoints; it does not establish that the drawn
      // path reaches them. The path's rect must touch BOTH endpoint rects (gap ≤ tolerance) and lie
      // within their joint extent (excess ≤ tolerance), so one stray segment cannot satisfy every edge
      // and a segment spanning A→C cannot pass as A→B.
      const edgeRect = get(rel.edge);
      if (!edgeRect.ok) return edgeRect.outcome;
      // A bounding box cannot tell two stubs (`M a L b M c L d`) from one segment: continuity is the
      // collector's recorded subpath count, and a connection is exactly one continuous subpath.
      if (edgeRect.subpaths === undefined) return unavailable(UnverifiedReason.CapabilityUnsupported, `"${rel.edge}" has no recorded svg_subpaths (not SVG geometry, or an older collector); path continuity cannot be judged`);
      const from = get(rel.from);
      if (!from.ok) return from.outcome;
      const to = get(rel.to);
      if (!to.ok) return to.outcome;
      const e = edgeRect.rect;
      const gapFrom = rectGap(e, from.rect);
      const gapTo = rectGap(e, to.rect);
      const joint = {
        x: Math.min(from.rect.x, to.rect.x),
        y: Math.min(from.rect.y, to.rect.y),
        right: Math.max(from.rect.x + from.rect.width, to.rect.x + to.rect.width),
        bottom: Math.max(from.rect.y + from.rect.height, to.rect.y + to.rect.height),
      };
      const excess = Math.max(joint.x - e.x, e.x + e.width - joint.right, joint.y - e.y, e.y + e.height - joint.bottom, 0);
      const observed = { edge: e, from: from.rect, to: to.rect, subpaths: edgeRect.subpaths, gap_from: gapFrom, gap_to: gapTo, excess_beyond_endpoints: excess };
      const problems = [
        ...(edgeRect.subpaths !== 1 ? [`${rel.edge} draws ${edgeRect.subpaths} subpaths; a connection is one continuous path`] : []),
        ...(gapFrom > tol ? [`${rel.edge} does not reach ${rel.from} (gap ${gapFrom}px)`] : []),
        ...(gapTo > tol ? [`${rel.edge} does not reach ${rel.to} (gap ${gapTo}px)`] : []),
        ...(excess > tol ? [`${rel.edge} extends ${excess}px beyond the joint extent of ${rel.from} and ${rel.to}`] : []),
      ];
      return problems.length === 0 ? satisfied(expected, observed) : violated(expected, observed, problems.join("; "));
    }
    case SpatialRelationKind.Span: {
      const header = get(rel.header);
      if (!header.ok) return header.outcome;
      // NOTE a header SPANS members that tile its horizontal extent: the union of the
      // members equals the header's left/right AND the members' widths sum to that
      // union (they sit side by side, not stacked). A serialized layout stacks every
      // member at the same x, so its union still "matches" — the tiling check is what
      // rejects it (V1/serialized calibration case).
      let left = Number.POSITIVE_INFINITY;
      let right = Number.NEGATIVE_INFINITY;
      let widths = 0;
      for (const m of rel.members) {
        const r = get(m);
        if (!r.ok) return r.outcome;
        left = Math.min(left, r.rect.x);
        right = Math.max(right, r.rect.x + r.rect.width);
        widths += r.rect.width;
      }
      const h = header.rect;
      const dl = Math.abs(h.x - left);
      const dr = Math.abs(h.x + h.width - right);
      const tiling = Math.abs(widths - (right - left));
      const observed = { header: [h.x, h.x + h.width], members_union: [left, right], members_width_sum: widths, delta_left: dl, delta_right: dr, tiling_gap: tiling };
      const tiled = tiling <= tol * rel.members.length;
      return dl <= tol && dr <= tol && tiled
        ? satisfied(expected, observed)
        : violated(expected, observed, `${rel.header} does not span its members (Δleft ${dl}, Δright ${dr}, tiling gap ${tiling})`);
    }
  }
}
