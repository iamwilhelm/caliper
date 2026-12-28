// proves ADR-0094:D73 (`same-as` compares a region's boxes and text across two captures: equal element counts, pairs in
//        document order, each pair's rect fields within the tolerance in the `viewport` frame, the D31 show facts, and
//        the rendered texts with whitespace collapsed; any difference fails, naming the subject, the element and the
//        field or text; an element with no rendered text is `unverified: capability-unsupported`) / ADR-0094:D43
//        (G4: two captures compared) · plan-0651 U5 / KTD10 / KTD11
//
// Plausible violators:
// - a comparison through the geometry resolver, which turns an element with no layout box into `unavailable` (the
//   skipped condition D29 names: a part that disappears must FAIL, never be skipped);
// - text compared with a match mode or by containment ("The answer" inside "The answer, revised");
// - text compared without collapsing whitespace (a reflowed line break would fail a same text);
// - rect fields compared after rounding (a 0.25 px drift vanishes), or only the fields that happen to be equal;
// - a pass on zero elements, or on unequal counts by pairing the shorter list only;
// - an element with no `rendered_text` falling back to `text_content` (textContent is not rendered text, D4).
// Negative controls: identical captures pass; a difference exactly at the tolerance passes; a field outside
// `stable_fields` may move.
//
// NOTE test_writer (SIS-1818): the contract these tests fix (the plan names the function, not its outcome shape):
//   evaluateSameAs(rule: ResolvedRule, snapshot: Snapshot, other: Snapshot): OperatorOutcome
//   On `violated`, `observed` is a list of differences, each naming `subject`, `element` (0-based index in document
//   order) and `field`: a rect field ("x" | "y" | "width" | "height"), a show fact ("has_layout_box" | "css_visible" |
//   "clipped_by_ancestor"), "text", or "count" for unequal element counts — the shape `stable-geometry`'s deltas use.
import { describe, expect, test } from "bun:test";
import { CoordinateFrame, ObservationCapability, OperatorId, OperatorVersion, UnverifiedReason } from "../enums";
import type { ObservedElement, Snapshot } from "../schema/snapshot-schema";
import { atLeastOne, element, facts, one, rect, resolved, rowsStableRule, snapshot, subject } from "../test-support";
import { OutcomeKind } from "./outcome";
import { evaluateSameAs } from "./same-as";

const SAME_AS = "same-as" as OperatorId;

/** A `same-as` rule judged in `default`, comparing `rows` (a set) and `answer` (one) with the `landed` capture. */
function sameAsRule(expected: Record<string, unknown> = {}) {
  const base = rowsStableRule();
  return resolved({
    ...base,
    rule_id: "body-same-as-landed",
    operator: { id: SAME_AS, version: OperatorVersion.V1 },
    applicability: { ...base.applicability, transition: undefined, state: "default" } as never,
    subjects: [
      { semantic_id: "rows", cardinality: atLeastOne },
      { semantic_id: "answer", cardinality: one },
    ],
    expected: { same_as: { state: "landed" }, coordinate_frame: CoordinateFrame.Viewport, tolerance: 0, ...expected } as never,
    capability_required: ObservationCapability.LayoutBox,
  } as never);
}

const ANSWER = "The browser holds the token.";
const textEl = (x: number, y: number, w: number, h: number, rendered: string | undefined, over: Partial<ObservedElement> = {}): ObservedElement =>
  element({ rect: rect(x, y, w, h), text: rendered === undefined ? { text_content: rendered ?? "" } : { text_content: rendered, rendered_text: rendered }, ...over });

/** One capture of the region: three rows and an answer. `edit` rewrites the elements of one subject. */
function capture(state_id: string, edit: { readonly rows?: (els: ObservedElement[]) => ObservedElement[]; readonly answer?: (el: ObservedElement) => ObservedElement } = {}): Snapshot {
  const rows = [0, 1, 2].map((i) => textEl(16, 100 + i * 44, 343, 44, `${i + 1}. row`));
  const answer = textEl(16, 300, 343, 24, ANSWER);
  return snapshot({
    snapshot_id: `s-${state_id}`,
    state_id,
    subjects: [subject("rows", edit.rows?.(rows) ?? rows), subject("answer", [edit.answer?.(answer) ?? answer])],
  });
}

const differences = (out: ReturnType<typeof evaluateSameAs>) => (out.kind === OutcomeKind.Violated ? (out.observed as readonly Record<string, unknown>[]) : []);
const moveRow = (index: number, field: "x" | "y" | "width" | "height", delta: number) => (els: ObservedElement[]) =>
  els.map((e, i) => (i === index ? { ...e, rect: { ...e.rect, [field]: e.rect[field] + delta } } : e));

describe("same-as — ADR-0094:D73: matching captures pass (negative control)", () => {
  test("ADR-0094:D73: two captures with the same boxes and texts are satisfied", () => {
    expect(evaluateSameAs(sameAsRule(), capture("default"), capture("landed")).kind).toBe(OutcomeKind.Satisfied);
  });

  test("ADR-0094:D73: rendered texts that differ only in whitespace runs are the same (collapsed, then compared exactly)", () => {
    const other = capture("landed", { answer: (el) => ({ ...el, text: { text_content: "x", rendered_text: "  The browser\nholds   the token. " } }) });
    expect(evaluateSameAs(sameAsRule(), capture("default"), other).kind).toBe(OutcomeKind.Satisfied);
  });
});

describe("same-as — ADR-0094:D73: a box that differs fails, naming the subject, the element and the field", () => {
  test("ADR-0094:D73: the second row's y moved by 2 px → violated, naming rows, element 1, field y", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: moveRow(1, "y", 2) }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(differences(out)).toEqual([expect.objectContaining({ subject: "rows", element: 1, field: "y" })]);
  });

  test("ADR-0094:D73: a fractional 0.25 px height drift violates at tolerance 0 (no rounding)", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: moveRow(2, "height", 0.25) }));
    expect(differences(out)).toEqual([expect.objectContaining({ subject: "rows", element: 2, field: "height" })]);
  });

  test("ADR-0094:D73: a difference exactly at the tolerance passes; just beyond it fails", () => {
    const at = capture("landed", { rows: moveRow(0, "x", 2) });
    const beyond = capture("landed", { rows: moveRow(0, "x", 2.01) });
    expect(evaluateSameAs(sameAsRule({ tolerance: 2 }), capture("default"), at).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSameAs(sameAsRule({ tolerance: 2 }), capture("default"), beyond).kind).toBe(OutcomeKind.Violated);
  });

  test("ADR-0094:D73: with no stable_fields all four rect fields are compared — an x drift fails", () => {
    expect(evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: moveRow(0, "x", 5) })).kind).toBe(OutcomeKind.Violated);
  });

  test("ADR-0094:D73: with stable_fields [y, height], an x or width drift is free and a y drift is not", () => {
    const rule = sameAsRule({ stable_fields: ["y", "height"] });
    expect(evaluateSameAs(rule, capture("default"), capture("landed", { rows: moveRow(0, "x", 5) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSameAs(rule, capture("default"), capture("landed", { rows: moveRow(0, "width", 5) })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateSameAs(rule, capture("default"), capture("landed", { rows: moveRow(0, "y", 5) })).kind).toBe(OutcomeKind.Violated);
  });

  test("ADR-0094:D73: every differing pair is named, not only the first", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: (els) => moveRow(2, "y", 3)(moveRow(0, "y", 3)(els)) }));
    expect(differences(out)).toEqual(expect.arrayContaining([
      expect.objectContaining({ subject: "rows", element: 0, field: "y" }),
      expect.objectContaining({ subject: "rows", element: 2, field: "y" }),
    ]));
  });
});

describe("same-as — ADR-0094:D73: element counts must be equal, and pairs go in document order", () => {
  test("ADR-0094:D73: one row more in the other capture → violated naming rows and the count (never a pairing of the shorter list)", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: (els) => [...els, textEl(16, 232, 343, 44, "4. row")] }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(differences(out)).toEqual(expect.arrayContaining([expect.objectContaining({ subject: "rows", field: "count" })]));
  });

  test("ADR-0094:D73: one row fewer in the other capture → violated", () => {
    expect(evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: (els) => els.slice(0, 2) })).kind).toBe(OutcomeKind.Violated);
  });

  test("ADR-0094:D73: two rows swapped in document order fail (pairs are by order, not by best match)", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { rows: (els) => [els[1]!, els[0]!, els[2]!] }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(differences(out)).toEqual(expect.arrayContaining([expect.objectContaining({ subject: "rows", element: 0 })]));
  });
});

describe("same-as — ADR-0094:D73: a part that shows in one capture only fails (the skipped condition, ADR-0094:D29)", () => {
  test("ADR-0094:D73: the answer is css-hidden in the other capture → violated naming css_visible, never unavailable", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { answer: (el) => ({ ...el, facts: facts({ css_visible: false }) }) }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(differences(out)).toEqual(expect.arrayContaining([expect.objectContaining({ subject: "answer", element: 0, field: "css_visible" })]));
  });

  test("ADR-0094:D73: the answer has no layout box in the other capture → violated, not skipped as unavailable geometry", () => {
    const gone = (el: ObservedElement): ObservedElement => ({ ...el, rect: rect(0, 0, 0, 0), facts: facts({ has_layout_box: false }) });
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { answer: gone }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(differences(out)).toEqual(expect.arrayContaining([expect.objectContaining({ subject: "answer", field: "has_layout_box" })]));
  });

  test("ADR-0094:D73: a part clipped by an ancestor in the other capture → violated naming clipped_by_ancestor", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { answer: (el) => ({ ...el, facts: facts({ clipped_by_ancestor: true }) }) }));
    expect(differences(out)).toEqual(expect.arrayContaining([expect.objectContaining({ subject: "answer", field: "clipped_by_ancestor" })]));
  });
});

describe("same-as — ADR-0094:D73: a text that differs fails; text is compared exactly after collapsing", () => {
  test("ADR-0094:D73: the answer text changed → violated naming answer, element 0, text", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { answer: (el) => ({ ...el, text: { text_content: "x", rendered_text: "The browser lost the token." } }) }));
    expect(differences(out)).toEqual([expect.objectContaining({ subject: "answer", element: 0, field: "text" })]);
  });

  test("ADR-0094:D73: a text that only CONTAINS the other is not the same (no match mode)", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { answer: (el) => ({ ...el, text: { text_content: "x", rendered_text: `${ANSWER} Revised.` } }) }));
    expect(out.kind).toBe(OutcomeKind.Violated);
  });

  test("ADR-0094:D73: letter case is significant (exact, not a case-folded word match)", () => {
    const out = evaluateSameAs(sameAsRule(), capture("default"), capture("landed", { answer: (el) => ({ ...el, text: { text_content: "x", rendered_text: ANSWER.toUpperCase() } }) }));
    expect(out.kind).toBe(OutcomeKind.Violated);
  });

  test("ADR-0094:D73: rendered text is read, never text_content — equal rendered texts with different text_content pass", () => {
    const other = capture("landed", { answer: (el) => ({ ...el, text: { text_content: "hidden span text " + ANSWER, rendered_text: ANSWER } }) });
    expect(evaluateSameAs(sameAsRule(), capture("default"), other).kind).toBe(OutcomeKind.Satisfied);
  });
});

describe("same-as — ADR-0094:D73: an element without recorded rendered text is capability-unsupported", () => {
  test("ADR-0094:D73: the other capture's answer has no rendered_text → unavailable: capability-unsupported (no fallback to text_content)", () => {
    const other = capture("landed", { answer: (el) => ({ ...el, text: { text_content: ANSWER } }) });
    expect(evaluateSameAs(sameAsRule(), capture("default"), other)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
  });

  test("ADR-0094:D73: the rule's own capture lacking rendered_text is capability-unsupported too", () => {
    const own = capture("default", { rows: (els) => els.map((e, i) => (i === 0 ? { ...e, text: { text_content: e.text.text_content } } : e)) });
    expect(evaluateSameAs(sameAsRule(), own, capture("landed"))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
  });
});

describe("same-as — ADR-0094:D73: the expectation bag is validated (invalid, never a verdict)", () => {
  const invalid = (expected: Record<string, unknown>) => evaluateSameAs(sameAsRule(expected), capture("default"), capture("landed")).kind;

  test("ADR-0094:D73: a missing same_as.state is invalid", () => {
    expect(invalid({ same_as: {} })).toBe(OutcomeKind.Invalid);
    expect(invalid({ same_as: { state: "" } })).toBe(OutcomeKind.Invalid);
  });

  test("ADR-0094:D73: a coordinate_frame other than viewport is invalid", () => {
    expect(invalid({ coordinate_frame: CoordinateFrame.Page })).toBe(OutcomeKind.Invalid);
  });

  test("ADR-0094:D73: a negative tolerance is invalid; an absent tolerance is invalid (no hidden close-enough)", () => {
    expect(invalid({ tolerance: -1 })).toBe(OutcomeKind.Invalid);
    const { tolerance: _t, ...rest } = (sameAsRule().expected as unknown as Record<string, unknown>);
    expect(evaluateSameAs(resolved({ ...sameAsRule(), expected: rest } as never), capture("default"), capture("landed")).kind).toBe(OutcomeKind.Invalid);
  });

  test("ADR-0094:D73: an unknown rect field in stable_fields is invalid", () => {
    expect(invalid({ stable_fields: ["top"] })).toBe(OutcomeKind.Invalid);
  });

  test("ADR-0094:D73: a valid bag is not invalid (negative control for refuse-all)", () => {
    expect(invalid({ stable_fields: ["x", "y", "width", "height"], tolerance: 0.5 })).toBe(OutcomeKind.Satisfied);
  });
});
