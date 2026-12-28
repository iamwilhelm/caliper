// proves ADR-0094:D3 (fractional px, named frame, explicit tolerance) / SIS-1340:AC3 / R13 / R14 / R42 / AC9 / AC10 (serialized / map-4x4)
// Plausible violators: integer rounding of edges (0.5 px misalignment passes); an implicit global
// tolerance; comparing rects recorded in different frames; treating a missing `to` subject as aligned.
import { describe, expect, test } from "bun:test";
import { CoordinateFrame, ObservationCapability, OperatorId, OperatorVersion, UnverifiedReason, VerifierKind } from "../enums";
import type { Rect } from "../schema/snapshot-schema";
import { applicabilityMobile, SAMPLE_REV, element, one, programFor, resolved, snapshot, subject, without } from "../test-support";
import { OutcomeKind } from "./outcome";
import { Axis, evaluateSpatialRelation, RectEdge, SpatialRelationKind } from "./spatial-relation";

type Relation =
  | { kind: SpatialRelationKind.Align; edge: RectEdge; of: string; to: string }
  | { kind: SpatialRelationKind.Contains; outer: string; inner: string }
  | { kind: SpatialRelationKind.Disjoint; axis: Axis; a: string; b: string }
  | { kind: SpatialRelationKind.Order; axis: Axis; before: string; after: string; min_gap: number; max_gap?: number }
  | { kind: SpatialRelationKind.Span; header: string; members: string[] }
  | { kind: SpatialRelationKind.Connects; edge: string; from: string; to: string };

function relationSubjects(relation: Relation): string[] {
  switch (relation.kind) {
    case SpatialRelationKind.Align:
      return [relation.of, relation.to];
    case SpatialRelationKind.Contains:
      return [relation.outer, relation.inner];
    case SpatialRelationKind.Disjoint:
      return [relation.a, relation.b];
    case SpatialRelationKind.Order:
      return [relation.before, relation.after];
    case SpatialRelationKind.Span:
      return [relation.header, ...relation.members];
    case SpatialRelationKind.Connects:
      return [relation.edge, relation.from, relation.to];
  }
  const exhaustive: never = relation;
  throw new Error(`unreachable relation kind: ${JSON.stringify(exhaustive)}`);
}

function spatialRule(relation: Relation, tolerance = 0, frame = CoordinateFrame.Viewport) {
  const ids = relationSubjects(relation);
  return resolved({
    rule_id: `spatial-${relation.kind}`,
    source_obligation_id: "DSB-9200:C15",
    source_revision: SAMPLE_REV,
    operator: { id: OperatorId.SpatialRelation, version: OperatorVersion.V1 },
    applicability: applicabilityMobile("map-4x4"),
    subjects: [...new Set(ids)].map((semantic_id) => ({ semantic_id, cardinality: one })),
    expected: { relation, unit: "css-px", tolerance, coordinate_frame: frame },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
  });
}

function scene(rects: Record<string, Rect | Rect[]>, frame = CoordinateFrame.Viewport) {
  return snapshot({
    subjects: Object.entries(rects).map(([id, r]) => subject(id, (Array.isArray(r) ? r : [r]).map((rect) => element({ rect, frame, ...(id.startsWith("edge-") ? { svg_subpaths: 1 } : {}) })))),
  });
}
const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

describe("spatial-relation — align (cell ↔ row/column header)", () => {
  const align = (edge: RectEdge, tol = 0) => spatialRule({ kind: SpatialRelationKind.Align, edge, of: "cell-0-0", to: "row-0" }, tol);

  test("equal tops at fractional coordinates align at tolerance 0", () => {
    expect(evaluateSpatialRelation(align(RectEdge.Top), scene({ "cell-0-0": R(86, 100.25, 60, 44), "row-0": R(16, 100.25, 70, 44) })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a 0.5 px top offset violates at tolerance 0 and reports both edges", () => {
    const out = evaluateSpatialRelation(align(RectEdge.Top), scene({ "cell-0-0": R(86, 100.75, 60, 44), "row-0": R(16, 100.25, 70, 44) }));
    expect(out).toMatchObject({ kind: OutcomeKind.Violated, observed: { of: 100.75, to: 100.25, delta: 0.5 } });
  });

  test("tolerance is exact: 0.5 offset passes at 0.5, 0.51 fails at 0.5", () => {
    expect(evaluateSpatialRelation(align(RectEdge.Top, 0.5), scene({ "cell-0-0": R(86, 100.75, 60, 44), "row-0": R(16, 100.25, 70, 44) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(align(RectEdge.Top, 0.5), scene({ "cell-0-0": R(86, 100.76, 60, 44), "row-0": R(16, 100.25, 70, 44) })).kind).toBe(OutcomeKind.Violated);
  });

  test("center-x alignment compares midpoints, not lefts", () => {
    const centered = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.CenterX, of: "indicator", to: "gutter-band" });
    expect(evaluateSpatialRelation(centered, scene({ indicator: R(137.5, 8, 100, 32), "gutter-band": R(0, 0, 375, 48) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(centered, scene({ indicator: R(0, 8, 100, 32), "gutter-band": R(0, 0, 375, 48) })).kind).toBe(OutcomeKind.Violated);
  });

  test("bottom alignment is measured after transform (rect is the rendered rect), no hidden rounding", () => {
    const bottom = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.Bottom, of: "cell-0-0", to: "row-0" });
    expect(evaluateSpatialRelation(bottom, scene({ "cell-0-0": R(86, 100, 60, 44.25), "row-0": R(16, 100, 70, 44) })).kind).toBe(OutcomeKind.Violated);
  });
});

describe("spatial-relation — contains / disjoint / order / span", () => {
  test("contains: inner fully inside outer satisfies; 0.001 px outside violates at tolerance 0; passes at tolerance 0.5", () => {
    const contains = (tol = 0) => spatialRule({ kind: SpatialRelationKind.Contains, outer: "gutter-band", inner: "hud-button" }, tol);
    expect(evaluateSpatialRelation(contains(), scene({ "gutter-band": R(0, 0, 375, 48), "hud-button": R(4, 4, 40, 40) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(contains(), scene({ "gutter-band": R(0, 0, 375, 48), "hud-button": R(4, 4, 40, 44.001) })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateSpatialRelation(contains(0.5), scene({ "gutter-band": R(0, 0, 375, 48), "hud-button": R(4, 4, 40, 44.001) })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("disjoint on y: a band ending at 48 and a column starting at 48 are disjoint; a 0.5 px overlap violates", () => {
    const disjoint = spatialRule({ kind: SpatialRelationKind.Disjoint, axis: Axis.Y, a: "gutter-band", b: "doc-text-column" });
    expect(evaluateSpatialRelation(disjoint, scene({ "gutter-band": R(0, 0, 375, 48), "doc-text-column": R(16, 48, 343, 700) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(disjoint, scene({ "gutter-band": R(0, 0, 375, 48), "doc-text-column": R(16, 47.5, 343, 700) })).kind).toBe(OutcomeKind.Violated);
  });

  test("order on x with min_gap: before.right + gap ≤ after.left satisfies; reversed violates (destructive shuffle)", () => {
    const order = spatialRule({ kind: SpatialRelationKind.Order, axis: Axis.X, before: "column-0", after: "column-1", min_gap: 0 });
    expect(evaluateSpatialRelation(order, scene({ "column-0": R(86, 60, 60, 44), "column-1": R(146, 60, 60, 44) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(order, scene({ "column-0": R(146, 60, 60, 44), "column-1": R(86, 60, 60, 44) })).kind).toBe(OutcomeKind.Violated);
  });

  test("order with max_gap proves exact adjacency instead of accepting an arbitrary gap", () => {
    const adjacent = spatialRule({ kind: SpatialRelationKind.Order, axis: Axis.X, before: "column-0", after: "column-1", min_gap: 0, max_gap: 0 });
    expect(evaluateSpatialRelation(adjacent, scene({ "column-0": R(86, 60, 60, 44), "column-1": R(146, 60, 60, 44) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(adjacent, scene({ "column-0": R(86, 60, 60, 44), "column-1": R(147, 60, 60, 44) })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateSpatialRelation(adjacent, scene({ "column-0": R(86, 60, 60, 44), "column-1": R(145, 60, 60, 44) })).kind).toBe(OutcomeKind.Violated);
  });

  test("span: a group header's left/right equal the union of its columns; `serialized` (stacked block layout) violates", () => {
    const span = spatialRule({ kind: SpatialRelationKind.Span, header: "group-0", members: ["column-0", "column-1"] });
    expect(evaluateSpatialRelation(span, scene({ "group-0": R(86, 16, 120, 44), "column-0": R(86, 60, 60, 44), "column-1": R(146, 60, 60, 44) })).kind).toBe(OutcomeKind.Satisfied);
    // serialized: everything is a 130px-wide block stacked vertically
    expect(evaluateSpatialRelation(span, scene({ "group-0": R(16, 16, 130, 44), "column-0": R(16, 60, 130, 44), "column-1": R(16, 104, 130, 44) })).kind).toBe(OutcomeKind.Violated);
  });
});

describe("spatial-relation — frames, tolerance, and incomplete observations (R13 / AC9)", () => {
  test("rects recorded in a frame other than the rule's frame yield no verdict", () => {
    const rule = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.Top, of: "cell-0-0", to: "row-0" }, 0, CoordinateFrame.Page);
    const out = evaluateSpatialRelation(rule, scene({ "cell-0-0": R(86, 100, 60, 44), "row-0": R(16, 100, 70, 44) }, CoordinateFrame.Viewport));
    expect([OutcomeKind.Unavailable, OutcomeKind.Invalid]).toContain(out.kind);
  });

  test("a NaN edge is unavailable, never aligned", () => {
    const rule = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.Top, of: "cell-0-0", to: "row-0" });
    expect(evaluateSpatialRelation(rule, scene({ "cell-0-0": R(86, NaN, 60, 44), "row-0": R(16, 100, 70, 44) })).kind).toBe(OutcomeKind.Unavailable);
  });

  test("a missing `to` subject is subject-missing; an ambiguous singular `of` is subject-ambiguous", () => {
    const rule = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.Top, of: "cell-0-0", to: "row-0" });
    expect(evaluateSpatialRelation(rule, scene({ "cell-0-0": R(86, 100, 60, 44), "row-0": [] }))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
    expect(evaluateSpatialRelation(rule, scene({ "cell-0-0": [R(86, 100, 60, 44), R(86, 100, 60, 44)], "row-0": R(16, 100, 70, 44) }))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectAmbiguous });
  });

  test("a rule without tolerance or frame is contract-invalid (no hidden global tolerance)", () => {
    const rule = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.Top, of: "cell-0-0", to: "row-0" });
    const noTol = without(rule.expected, "tolerance");
    expect(evaluateSpatialRelation({ ...rule, expected: noTol } as never, scene({ "cell-0-0": R(86, 100, 60, 44), "row-0": R(16, 100, 70, 44) })).kind).toBe(OutcomeKind.Invalid);
    const noFrame = without(rule.expected, "coordinate_frame");
    expect(evaluateSpatialRelation({ ...rule, expected: noFrame } as never, scene({ "cell-0-0": R(86, 100, 60, 44), "row-0": R(16, 100, 70, 44) })).kind).toBe(OutcomeKind.Invalid);
  });

  test("a non css-px unit is contract-invalid", () => {
    const rule = spatialRule({ kind: SpatialRelationKind.Align, edge: RectEdge.Top, of: "cell-0-0", to: "row-0" });
    expect(evaluateSpatialRelation({ ...rule, expected: { ...rule.expected, unit: "pt" } }, scene({ "cell-0-0": R(86, 100, 60, 44), "row-0": R(16, 100, 70, 44) })).kind).toBe(OutcomeKind.Invalid);
  });
});

// SIS-1367 #8 — `connects`: an edge path's rect touches both endpoint node rects AND lies within their
// joint extent (± tolerance). Node ids on `g[data-id]` do not establish the drawn endpoints; this does.
describe("spatial-relation — connects (edge path ↔ its two endpoint nodes, SIS-1367 #8)", () => {
  const browser = R(20, 40, 96, 40);
  const sync = R(160, 40, 96, 40);
  const backend = R(300, 40, 96, 40);
  const connects = (tol = 0) => spatialRule({ kind: SpatialRelationKind.Connects, edge: "edge-browser-sync", from: "node-browser", to: "node-sync" }, tol);

  test("a path from the browser center to the sync center (a zero-height horizontal segment) connects browser and sync", () => {
    const edge = R(68, 60, 140, 0);
    expect(evaluateSpatialRelation(connects(), scene({ "node-browser": browser, "node-sync": sync, "edge-browser-sync": edge })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a path from the browser border to the sync border with an arrowhead gap of 3 px connects at tolerance 4, violates at tolerance 0", () => {
    const edge = R(116, 60, 41, 0);
    expect(evaluateSpatialRelation(connects(4), scene({ "node-browser": browser, "node-sync": sync, "edge-browser-sync": edge })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(connects(0), scene({ "node-browser": browser, "node-sync": sync, "edge-browser-sync": edge })).kind).toBe(OutcomeKind.Violated);
  });

  test("the challenger's segment — one identical path below every node, touching none — violates for every edge", () => {
    const stray = R(8, 112, 52, 0);
    const out = evaluateSpatialRelation(connects(4), scene({ "node-browser": browser, "node-sync": sync, "edge-browser-sync": stray }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    if (out.kind === OutcomeKind.Violated) expect(out.detail).toMatch(/node-browser|node-sync/);
  });

  test("a path spanning browser → backend (crossing sync) does NOT connect browser and sync: it overshoots the joint extent of its declared endpoints", () => {
    const spanning = R(68, 60, 280, 0);
    expect(evaluateSpatialRelation(connects(4), scene({ "node-browser": browser, "node-sync": sync, "node-backend": backend, "edge-browser-sync": spanning })).kind).toBe(OutcomeKind.Violated);
  });

  test("a path touching only one endpoint violates", () => {
    const half = R(68, 60, 40, 0);
    expect(evaluateSpatialRelation(connects(4), scene({ "node-browser": browser, "node-sync": sync, "edge-browser-sync": half })).kind).toBe(OutcomeKind.Violated);
  });

  // gpt-6-astra review of SIS-1367: two stubs `M68 60 L90 60 M186 60 L208 60` share the continuous segment's
  // bounding box; only the recorded subpath count tells them apart.
  test("a path of TWO subpaths with the continuous segment's exact bounding box violates (a connection is one continuous path)", () => {
    const edge = R(68, 60, 140, 0);
    const out = evaluateSpatialRelation(connects(), snapshot({ subjects: [subject("node-browser", [element({ rect: browser, frame: CoordinateFrame.Viewport })]), subject("node-sync", [element({ rect: sync, frame: CoordinateFrame.Viewport })]), subject("edge-browser-sync", [element({ rect: edge, frame: CoordinateFrame.Viewport, svg_subpaths: 2 })])] }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    if (out.kind === OutcomeKind.Violated) expect(out.detail).toMatch(/subpath/);
  });

  test("an edge whose subpath count was not recorded (a non-SVG element, an older collector) is unavailable, never connected", () => {
    const edge = R(68, 60, 140, 0);
    const out = evaluateSpatialRelation(connects(), snapshot({ subjects: [subject("node-browser", [element({ rect: browser, frame: CoordinateFrame.Viewport })]), subject("node-sync", [element({ rect: sync, frame: CoordinateFrame.Viewport })]), subject("edge-browser-sync", [element({ rect: edge, frame: CoordinateFrame.Viewport })])] }));
    expect(out.kind).toBe(OutcomeKind.Unavailable);
  });

  test("a missing edge subject is subject-missing, never connected", () => {
    const out = evaluateSpatialRelation(connects(), scene({ "node-browser": browser, "node-sync": sync }));
    expect(out.kind).toBe(OutcomeKind.Unavailable);
    if (out.kind === OutcomeKind.Unavailable) expect(out.reason).toBe(UnverifiedReason.SubjectMissing);
  });
});

// SIS-1319 — `order` takes an optional upper bound so "at the section step (24–32)" is an interval:
// a plausible violator keeps row-gap at 24 while a margin pushes the next view 64px away.
describe("spatial-relation — order with max_gap", () => {
  test("misspelled or foreign relation operands never turn a bounded gap into an unbounded one", () => {
    const order = { kind: SpatialRelationKind.Order, axis: Axis.X, before: "control", after: "answer", min_gap: 0 } as const;
    const boxes = scene({ control: R(16, 16, 64, 44), answer: R(180, 16, 64, 44) });
    const bounded = spatialRule({ ...order, max_gap: 4 });
    expect(evaluateSpatialRelation(bounded, boxes).kind).toBe(OutcomeKind.Violated);
    for (const key of ["max-gap", "maxGap", "edge"]) {
      const malformed = spatialRule({ ...order, [key]: 4 });
      const program = programFor([malformed]);
      expect(program.problems).toEqual([expect.objectContaining({
        rule_id: malformed.rule_id, kind: UnverifiedReason.ContractInvalid, message: expect.stringContaining(key),
      })]);
      expect(evaluateSpatialRelation(malformed, boxes).kind).toBe(OutcomeKind.Invalid);
    }
  });

  test("operands accepted on order do not leak into other relation kinds", () => {
    const relations: Relation[] = [
      { kind: SpatialRelationKind.Align, edge: RectEdge.Left, of: "a", to: "b" },
      { kind: SpatialRelationKind.Contains, outer: "a", inner: "b" },
      { kind: SpatialRelationKind.Disjoint, axis: Axis.Y, a: "a", b: "b" },
      { kind: SpatialRelationKind.Span, header: "a", members: ["b"] },
      { kind: SpatialRelationKind.Connects, edge: "edge-ab", from: "a", to: "b" },
    ];
    for (const relation of relations) {
      const extra = { ...relation, max_gap: 4 };
      expect(evaluateSpatialRelation(spatialRule(extra), scene({}))).toMatchObject({
        kind: OutcomeKind.Invalid, detail: expect.stringContaining("max_gap"),
      });
    }
  });

  test("a gap inside [min_gap, max_gap] is satisfied; a gap above max_gap is violated; a max_gap below min_gap is contract-invalid", () => {
    const rule = (max_gap?: number) => spatialRule({ kind: SpatialRelationKind.Order, axis: Axis.Y, before: "a", after: "b", min_gap: 24, ...(max_gap === undefined ? {} : { max_gap }) });
    const snap = (gap: number) => scene({ a: R(0, 0, 100, 20), b: R(0, 20 + gap, 100, 20) });
    expect(evaluateSpatialRelation(rule(32), snap(24)).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(rule(32), snap(32)).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(rule(32), snap(64)).kind).toBe(OutcomeKind.Violated);
    expect(evaluateSpatialRelation(rule(), snap(64)).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSpatialRelation(rule(8), snap(24)).kind).toBe(OutcomeKind.Invalid);
  });
});
