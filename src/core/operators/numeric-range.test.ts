// proves ADR-0094:D3 / ADR-0094:D7 (pure operator tests) / SIS-1340:AC2 / SIS-1340:AC6 / SIS-1346:AC3
//        R11 / R13 / R27 (missing observation ≠ zero) / R42 / R52 / IT2 / AC9 / AC10 (small/larger) / AC11
// Plausible violators: `undefined` coerced to 0 (a `≤ 48` rule passes on nothing); `43.999 >= 44`
// rounded up; `computed.min_height` accepted as a measurement; `every()` over an empty element
// list; a `One` rule that takes the first of two matches.
import { describe, expect, test } from "bun:test";
import { CardinalityKind, UnverifiedReason } from "../enums";
import {
  absent,
  atLeastOne,
  controlHeightRule,
  controlSnapshot,
  element,
  exactly,
  measuredBoxes,
  one,
  recordedElement,
  rect,
  refusedBoxes,
  resolved,
  snapshot,
  STYLE_RECORD,
  subject,
  without,
} from "../test-support";
import { evaluateNumericRange } from "./numeric-range";
import { OutcomeKind } from "./outcome";

type Expected = ReturnType<typeof controlHeightRule>["expected"];

function heightRule(expected: Partial<Expected>, cardinality = one) {
  return resolved(
    controlHeightRule({
      subjects: [{ semantic_id: "control", cardinality }],
      expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 44, ...expected },
    }),
  );
}
function control(heights: number[]) {
  return snapshot({ subjects: [subject("control", heights.map((h) => element({ rect: rect(16, 16, 64, h) })))] });
}

describe("numeric-range — inclusive/exclusive bounds and fractional values (AC9)", () => {
  test("44.0 satisfies ≥ 44 (inclusive lower bound, tolerance 0)", () => {
    expect(evaluateNumericRange(heightRule({}), control([44])).kind).toBe(OutcomeKind.Satisfied);
  });

  test("43.999 violates ≥ 44 at tolerance 0, reporting expected and observed", () => {
    const out = evaluateNumericRange(heightRule({}), control([43.999]));
    expect(out).toMatchObject({ kind: OutcomeKind.Violated, expected: { min: 44 }, observed: { "rect.height": 43.999 } });
  });

  test("44.0 violates an EXCLUSIVE lower bound of 44; 44.001 satisfies it", () => {
    expect(evaluateNumericRange(heightRule({ min_exclusive: true }), control([44])).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNumericRange(heightRule({ min_exclusive: true }), control([44.001])).kind).toBe(OutcomeKind.Satisfied);
  });

  test("48 satisfies ≤ 48 inclusive; 48.001 violates; 48 violates an exclusive upper bound", () => {
    const upper = { min: undefined as never, max: 48 };
    expect(evaluateNumericRange(heightRule({ ...upper }), control([48])).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(heightRule({ ...upper }), control([48.001])).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNumericRange(heightRule({ ...upper, max_exclusive: true }), control([48])).kind).toBe(OutcomeKind.Violated);
  });

  test("tolerance widens the bound by exactly its value: 43.6 passes ≥44 at 0.5; 43.4 fails", () => {
    expect(evaluateNumericRange(heightRule({ tolerance: 0.5 }), control([43.6])).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(heightRule({ tolerance: 0.5 }), control([43.4])).kind).toBe(OutcomeKind.Violated);
  });

  test("a closed range [44, 48]: 46 satisfies, 43 and 49 violate", () => {
    const range = heightRule({ min: 44, max: 48 });
    expect(evaluateNumericRange(range, control([46])).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(range, control([43])).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNumericRange(range, control([49])).kind).toBe(OutcomeKind.Violated);
  });

  test("a rule with neither min nor max is contract-invalid, not vacuously satisfied", () => {
    const out = evaluateNumericRange(heightRule({ min: undefined as never }), control([44]));
    expect(out.kind).toBe(OutcomeKind.Invalid);
  });
});

describe("numeric-range — the calibration pair (R42 / AC10)", () => {
  test("`small` (22) is violated for the intended reason: expected ≥ 44, observed 22", () => {
    expect(evaluateNumericRange(heightRule({}), control([22]))).toMatchObject({
      kind: OutcomeKind.Violated,
      expected: { min: 44 },
      observed: { "rect.height": 22 },
    });
  });

  test("`larger` (48) is accepted by a ≥ 44 rule (the Assay divergence: larger-than-minimum is faithful)", () => {
    expect(evaluateNumericRange(heightRule({}), control([48])).kind).toBe(OutcomeKind.Satisfied);
  });

  test("`transformed`: rendered height 22 fails even though the element is flagged transformed (R13 post-transform bounds)", () => {
    const s = snapshot({ subjects: [subject("control", [element({ rect: rect(16, 16, 64, 22), facts: { ...element().facts, transformed: true } })])] });
    expect(evaluateNumericRange(heightRule({}), s)).toMatchObject({ kind: OutcomeKind.Violated, observed: { "rect.height": 22 } });
  });
});

describe("numeric-range — non-finite and missing observations are unavailable, never a value (IT2 / R27)", () => {
  test.each([NaN, Infinity, -Infinity])("height %p → unavailable", (h) => {
    const out = evaluateNumericRange(heightRule({}), control([h]));
    expect(out.kind).toBe(OutcomeKind.Unavailable);
  });

  test("a measurement the collector did not record (overflow_x_excess_px absent) is unavailable — even for a `≤ 0` rule", () => {
    const rule = heightRule({ measurement: "overflow_x_excess_px", min: undefined as never, max: 0 });
    const noOverflow = without(element(), "overflow_x_excess_px");
    const s = snapshot({ subjects: [subject("control", [noOverflow])] });
    expect(evaluateNumericRange(rule, s).kind).toBe(OutcomeKind.Unavailable);
  });

  test("a PRESENT zero satisfies `≤ 0` — so absent and zero are distinguishable", () => {
    const rule = heightRule({ measurement: "overflow_x_excess_px", min: undefined as never, max: 0 });
    const s = snapshot({ subjects: [subject("control", [element({ overflow_x_excess_px: 0 })])] });
    expect(evaluateNumericRange(rule, s).kind).toBe(OutcomeKind.Satisfied);
    const wide = snapshot({ subjects: [subject("control", [element({ overflow_x_excess_px: 12.5 })])] });
    expect(evaluateNumericRange(rule, wide)).toMatchObject({ kind: OutcomeKind.Violated, observed: { overflow_x_excess_px: 12.5 } });
  });

  test("a subject with resolved_count 1 but no element payload is unavailable (incomplete observation)", () => {
    const s = snapshot({ subjects: [{ semantic_id: "control", resolved_count: 1, elements: [] }] });
    expect(evaluateNumericRange(heightRule({}), s).kind).toBe(OutcomeKind.Unavailable);
  });

  test("a snapshot that lacks the subject entirely is unavailable: subject-missing", () => {
    const s = snapshot({ subjects: [] });
    expect(evaluateNumericRange(heightRule({}), s)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });
});

describe("numeric-range — units and measurement names (AC9 / AC11)", () => {
  test("a rect measurement in a non css-px unit is contract-invalid", () => {
    expect(evaluateNumericRange(heightRule({ unit: "pt" }), control([44])).kind).toBe(OutcomeKind.Invalid);
    expect(evaluateNumericRange(heightRule({ unit: "em" }), control([44])).kind).toBe(OutcomeKind.Invalid);
  });

  test("resolved_count in css-px is contract-invalid (count measurements are unit `count`)", () => {
    const rule = heightRule({ measurement: "resolved_count", unit: "css-px", min: undefined as never, max: 0 }, absent);
    expect(evaluateNumericRange(rule, snapshot({ subjects: [subject("control", [])] })).kind).toBe(OutcomeKind.Invalid);
  });

  test("`computed.min_height` is not a measurement — the class/attribute proxy is unrepresentable (AC11)", () => {
    expect(evaluateNumericRange(heightRule({ measurement: "computed.min_height" }), control([44])).kind).toBe(OutcomeKind.Invalid);
    expect(evaluateNumericRange(heightRule({ measurement: "class_names" }), control([44])).kind).toBe(OutcomeKind.Invalid);
  });
});

describe("numeric-range — cardinality 0 / 1 / n (R20 / IT3 / KTD17)", () => {
  test("One with zero matches is unavailable: subject-missing (never a vacuous pass)", () => {
    expect(evaluateNumericRange(heightRule({}), control([]))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });

  test("One with two matches is unavailable: subject-ambiguous (never first-match)", () => {
    // NOTE both elements satisfy the rule, so a first-match violator would say `satisfied`.
    expect(evaluateNumericRange(heightRule({}), control([44, 48]))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectAmbiguous });
  });

  test("AtLeastOne with n matches is satisfied only when every element satisfies the bound", () => {
    expect(evaluateNumericRange(heightRule({}, atLeastOne), control([44, 48, 60])).kind).toBe(OutcomeKind.Satisfied);
    const out = evaluateNumericRange(heightRule({}, atLeastOne), control([44, 22, 60]));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(JSON.stringify(out)).toContain("22");
  });

  test("AtLeastOne with zero matches is unavailable: subject-missing", () => {
    expect(evaluateNumericRange(heightRule({}, atLeastOne), control([]))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });

  test("Exactly(2): two matches evaluate; one is subject-missing; three is subject-ambiguous", () => {
    expect(evaluateNumericRange(heightRule({}, exactly(2)), control([44, 44])).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(heightRule({}, exactly(2)), control([44]))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
    expect(evaluateNumericRange(heightRule({}, exactly(2)), control([44, 44, 44]))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectAmbiguous });
  });

  test("Absent + resolved_count ≤ 0 is an OBSERVED absence that satisfies; a stray match violates (AC29 desktop path)", () => {
    const absence = heightRule({ measurement: "resolved_count", unit: "count", min: undefined as never, max: 0 }, absent);
    expect(evaluateNumericRange(absence, control([])).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(absence, control([44]))).toMatchObject({ kind: OutcomeKind.Violated, observed: { resolved_count: 1 } });
  });

  test("Absent cardinality on a rect measurement is contract-invalid (nothing to measure on an absence)", () => {
    expect(evaluateNumericRange(heightRule({}, absent), control([])).kind).toBe(OutcomeKind.Invalid);
    expect(absent.kind).toBe(CardinalityKind.Absent);
  });
});

// ------------------------------------------------------------------ SIS-1815
// proves ADR-0094:D48 (overflow_y_excess_px, css-px: the vertical twin of overflow_x_excess_px) / ADR-0094:D49
//        (content_box.width/height and padding_box.width/height, css-px; a refused record is capability-unsupported
//        with its reason; a zero-size box measures zero) / ADR-0094:D45 (a snapshot without the record is
//        subject-missing) / ADR-0094:D3 (inside numeric-range@1) / ADR-0094:D5 / ADR-0094:D27 (the existing
//        measurements read as before) / ADR-0094:D41 / plan-0648 U7 / KTD9
// The boxes are those of a border box at (10, 20) 120.75×56 with borders 1/2/3/4 and padding 5/6.25/7/8 (top/right/
// bottom/left): padding box (14, 21) 114.75×52, content box (22, 26) 100.5×40.
// Plausible violators: a refused record read as 0 (the rule fails instead of staying unverified); a zero box treated as
// unsupported; the border box (rect) read as the content box; a missing record read as 0; a box measurement accepted
// in a unit other than css-px.
const pxRule = (measurement: string, bounds: { min?: number; max?: number }, tolerance = 0) => heightRule({ measurement, min: undefined as never, ...bounds, tolerance });
const CONTENT = rect(22, 26, 100.5, 40);
const PADDING = rect(14, 21, 114.75, 52);
const BOX_MEASUREMENTS = ["content_box.width", "content_box.height", "padding_box.width", "padding_box.height"];
const boxed = (boxes: unknown) => controlSnapshot(recordedElement({ boxes }, { rect: rect(10, 20, 120.75, 56) }));
const unsupportedOut = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported };
const notRecordedOut = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing };

describe("numeric-range — overflow_y_excess_px (ADR-0094:D48)", () => {
  test("faithful: a recorded 0 satisfies `≤ 0`; violating: a 50 px excess is violated with the observed number", () => {
    expect(evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 0 }), controlSnapshot(recordedElement({ overflow_y_excess_px: 0 }))).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 0 }), controlSnapshot(recordedElement({ overflow_y_excess_px: 50 })))).toMatchObject({ kind: OutcomeKind.Violated, observed: { overflow_y_excess_px: 50 } });
    expect(evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 12.5 }), controlSnapshot(recordedElement({ overflow_y_excess_px: 12.5 }))).kind).toBe(OutcomeKind.Satisfied);
  });

  test("it reads the vertical record, never the horizontal one: x 0 with y 50 fails a vertical cap and passes the horizontal one", () => {
    const s = controlSnapshot(recordedElement({ overflow_y_excess_px: 50 }, { overflow_x_excess_px: 0 }));
    expect(evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 0 }), s).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNumericRange(pxRule("overflow_x_excess_px", { max: 0 }), s).kind).toBe(OutcomeKind.Satisfied);
  });

  test("ADR-0094:D45: an element without the vertical record is subject-missing — even for a `≤ 0` rule", () => {
    expect(evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 0 }), controlSnapshot(element()))).toMatchObject(notRecordedOut);
  });

  test("a non-finite vertical excess is capability-unsupported, as for every measurement", () => {
    for (const n of [NaN, Infinity]) expect({ n, out: evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 0 }), controlSnapshot(recordedElement({ overflow_y_excess_px: n }))) }).toMatchObject({ n, out: unsupportedOut });
  });
});

describe("numeric-range — content and padding boxes (ADR-0094:D49)", () => {
  test("faithful: each measurement reads its own box; violating: a bound off by the padding or border is violated with the observed number", () => {
    const s = boxed(measuredBoxes(CONTENT, PADDING));
    expect(evaluateNumericRange(pxRule("content_box.width", { min: 100.5, max: 100.5 }), s)).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { "content_box.width": 100.5 } });
    expect(evaluateNumericRange(pxRule("content_box.height", { max: 30 }), s)).toMatchObject({ kind: OutcomeKind.Violated, observed: { "content_box.height": 40 } });
    expect(evaluateNumericRange(pxRule("padding_box.width", { min: 114.75 }), s)).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { "padding_box.width": 114.75 } });
    expect(evaluateNumericRange(pxRule("padding_box.height", { min: 60 }), s)).toMatchObject({ kind: OutcomeKind.Violated, observed: { "padding_box.height": 52 } });
  });

  test("negative control: the content box is not the border box — a bound pinned to the rect's width fails content_box.width while rect.width meets it", () => {
    const s = boxed(measuredBoxes(CONTENT, PADDING));
    expect(evaluateNumericRange(pxRule("content_box.width", { min: 120.75, max: 120.75 }), s).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNumericRange(pxRule("rect.width", { min: 120.75, max: 120.75 }), s).kind).toBe(OutcomeKind.Satisfied);
  });

  test("ADR-0094:D49: a zero-size box records zero-size boxes — zero is a measurement: a `≥ 1` rule fails on it, a `≤ 0` rule passes", () => {
    const zero = boxed(measuredBoxes(rect(5, 5, 0, 0), rect(5, 5, 0, 0)));
    for (const m of BOX_MEASUREMENTS) {
      expect({ m, out: evaluateNumericRange(pxRule(m, { min: 1 }), zero) }).toMatchObject({ m, out: { kind: OutcomeKind.Violated, observed: { [m]: 0 } } });
      expect({ m, kind: evaluateNumericRange(pxRule(m, { max: 0 }), zero).kind }).toEqual({ m, kind: OutcomeKind.Satisfied });
    }
  });

  test("a refused boxes record is capability-unsupported for every box measurement, naming the recorded reason — never 0", () => {
    for (const reason of Object.values(STYLE_RECORD.boxRefusal)) {
      for (const m of BOX_MEASUREMENTS) {
        const out = evaluateNumericRange(pxRule(m, { min: 1 }), boxed(refusedBoxes(reason)));
        expect({ reason, m, out }).toMatchObject({ reason, m, out: unsupportedOut });
        expect({ reason, m, names_reason: out.kind === OutcomeKind.Unavailable && out.detail.includes(reason) }).toEqual({ reason, m, names_reason: true });
      }
    }
  });

  test("ADR-0094:D45: an element without the boxes record is subject-missing for each box measurement", () => {
    for (const m of BOX_MEASUREMENTS) expect({ m, out: evaluateNumericRange(pxRule(m, { min: 0 }), controlSnapshot(element())) }).toMatchObject({ m, out: notRecordedOut });
  });

  test("a non-finite box dimension is capability-unsupported", () => {
    expect(evaluateNumericRange(pxRule("content_box.width", { min: 0 }), boxed(measuredBoxes(rect(0, 0, Infinity, 10), PADDING)))).toMatchObject(unsupportedOut);
    expect(evaluateNumericRange(pxRule("padding_box.height", { min: 0 }), boxed(measuredBoxes(CONTENT, rect(0, 0, 10, NaN))))).toMatchObject(unsupportedOut);
  });

  test("each new px measurement is css-px: any other unit is contract-invalid, where css-px is judged", () => {
    for (const m of [...BOX_MEASUREMENTS, "overflow_y_excess_px"]) {
      const s = controlSnapshot(recordedElement({ boxes: measuredBoxes(CONTENT, PADDING), overflow_y_excess_px: 0 }));
      expect({ m, kind: evaluateNumericRange(pxRule(m, { min: 0 }), s).kind }).toEqual({ m, kind: OutcomeKind.Satisfied });
      for (const unit of ["count", "ratio", "em"]) expect({ m, unit, kind: evaluateNumericRange(heightRule({ measurement: m, unit, min: 0 }), s).kind }).toEqual({ m, unit, kind: OutcomeKind.Invalid });
    }
  });
});

describe("numeric-range — the existing measurements read as before beside the new records (ADR-0094:D27)", () => {
  test("rect.height, rect.width, overflow_x_excess_px and resolved_count give the same verdicts on an element carrying every new record, whose own measurements are judged too", () => {
    const plain = control([44]);
    const rich = snapshot({ subjects: [subject("control", [recordedElement({ overflow_y_excess_px: 50, boxes: measuredBoxes(CONTENT, PADDING) }, { rect: rect(16, 16, 64, 44) })])] });
    for (const r of [heightRule({}), heightRule({ measurement: "rect.width", min: 64 }), pxRule("overflow_x_excess_px", { max: 0 }), heightRule({ measurement: "resolved_count", unit: "count", min: 1, max: 1 })]) {
      expect({ m: r.expected, kind: evaluateNumericRange(r, rich).kind }).toEqual({ m: r.expected, kind: evaluateNumericRange(r, plain).kind });
    }
    expect(evaluateNumericRange(pxRule("overflow_y_excess_px", { max: 0 }), rich).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNumericRange(pxRule("content_box.height", { min: 40, max: 40 }), rich).kind).toBe(OutcomeKind.Satisfied);
  });
});
