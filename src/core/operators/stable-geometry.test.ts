// proves ADR-0094:D3 (declared stable fields, fractional px) / SIS-1340:AC2 (rendered bounds before/after, not node identity)
//        R13 / R14 / R40 / R42 / AC9 / AC10 (shifting / stable) / AC14 / AC17 (row tops/heights)
// Plausible violators: identical subject ids ⇒ "stable"; comparing only fields that happen to be
// equal; rounding a 0.25 px drift away; comparing before/after recorded in different frames.
import { describe, expect, test } from "bun:test";
import { CoordinateFrame, UnverifiedReason } from "../enums";
import { element, one, rect, resolved, rowsStableRule, SEQUENCE_ROWS, shiftingCapture, stableCapture, subject } from "../test-support";
import { OutcomeKind } from "./outcome";
import { evaluateStableGeometry, RectField } from "./stable-geometry";

const rule = (fields = [RectField.Y, RectField.Height], tolerance = 0) =>
  resolved(rowsStableRule({ expected: { stable_fields: fields, unit: "css-px", tolerance, coordinate_frame: CoordinateFrame.Viewport } }));

describe("stable-geometry — the calibration pair (AC14)", () => {
  test("`stable`: every row keeps y/height across the completed transition → satisfied", () => {
    const cap = stableCapture();
    expect(evaluateStableGeometry(rule(), cap.before, cap.after).kind).toBe(OutcomeKind.Satisfied);
  });

  test("`shifting`: violated naming the rows whose top/height moved with before/after fractional values", () => {
    const cap = shiftingCapture();
    const out = evaluateStableGeometry(rule(), cap.before, cap.after);
    expect(out.kind).toBe(OutcomeKind.Violated);
    if (out.kind !== OutcomeKind.Violated) return;
    const moved = out.observed as { subject: string; field: RectField; before: number; after: number }[];
    expect(moved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subject: "sequence-row-1", field: RectField.Height, before: 44, after: 64 }),
        expect.objectContaining({ subject: "sequence-row-2", field: RectField.Y, before: 188, after: 208 }),
        expect.objectContaining({ subject: "sequence-row-3", field: RectField.Y, before: 232, after: 252 }),
      ]),
    );
    expect(moved.some((m) => m.subject === "sequence-row-0")).toBe(false);
  });

  test("retained node identity is not stability: same subject ids, different rects → violated (R40)", () => {
    const cap = shiftingCapture();
    expect(cap.after.subjects.map((s) => s.semantic_id)).toEqual(cap.before.subjects.map((s) => s.semantic_id));
    expect(evaluateStableGeometry(rule(), cap.before, cap.after).kind).toBe(OutcomeKind.Violated);
  });
});

describe("stable-geometry — declared fields, tolerance, fractional drift (R14 / AC9)", () => {
  function drift(field: RectField, delta: number) {
    const cap = stableCapture();
    const after = {
      ...cap.after,
      subjects: cap.after.subjects.map((s) => {
        if (s.semantic_id !== "sequence-row-2") return s;
        const el = s.elements[0]!;
        return subject(s.semantic_id, [element({ ...el, rect: { ...el.rect, [field]: el.rect[field] + delta } })]);
      }),
    };
    return { before: cap.before, after };
  }

  test("a 0.25 px y drift violates at tolerance 0 and passes at tolerance 0.25", () => {
    const d = drift(RectField.Y, 0.25);
    expect(evaluateStableGeometry(rule(), d.before, d.after).kind).toBe(OutcomeKind.Violated);
    expect(evaluateStableGeometry(rule(undefined, 0.25), d.before, d.after).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateStableGeometry(rule(undefined, 0.24), d.before, d.after).kind).toBe(OutcomeKind.Violated);
  });

  test("a field NOT in stable_fields may move freely (x drift is not a violation of a y/height rule)", () => {
    const d = drift(RectField.X, 30);
    expect(evaluateStableGeometry(rule(), d.before, d.after).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateStableGeometry(rule([RectField.X]), d.before, d.after).kind).toBe(OutcomeKind.Violated);
  });

  test("an empty stable_fields list is contract-invalid, not vacuously stable", () => {
    const cap = stableCapture();
    expect(evaluateStableGeometry(rule([]), cap.before, cap.after).kind).toBe(OutcomeKind.Invalid);
  });
});

describe("stable-geometry — incomplete or inconsistent captures are unavailable", () => {
  test("a subject present before but missing after is subject-missing", () => {
    const cap = stableCapture();
    const after = { ...cap.after, subjects: cap.after.subjects.filter((s) => s.semantic_id !== "sequence-row-3") };
    expect(evaluateStableGeometry(rule(), cap.before, after)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });

  test("a singular subject that resolves to two elements after the transition is subject-ambiguous", () => {
    const cap = stableCapture();
    const after = {
      ...cap.after,
      subjects: cap.after.subjects.map((s) => (s.semantic_id === "sequence-row-3" ? subject(s.semantic_id, [s.elements[0]!, s.elements[0]!]) : s)),
    };
    expect(evaluateStableGeometry(rule(), cap.before, after)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectAmbiguous });
  });

  test("a NaN coordinate in either capture is unavailable", () => {
    const cap = stableCapture();
    const after = {
      ...cap.after,
      subjects: cap.after.subjects.map((s) => (s.semantic_id === "sequence-row-0" ? subject(s.semantic_id, [element({ rect: rect(16, NaN, 343, 44) })]) : s)),
    };
    expect(evaluateStableGeometry(rule(), cap.before, after).kind).toBe(OutcomeKind.Unavailable);
  });

  test("before and after recorded in different frames yield no verdict", () => {
    const cap = stableCapture();
    const after = { ...cap.after, subjects: cap.after.subjects.map((s) => subject(s.semantic_id, s.elements.map((e) => ({ ...e, frame: CoordinateFrame.Page })))) };
    expect([OutcomeKind.Unavailable, OutcomeKind.Invalid]).toContain(evaluateStableGeometry(rule(), cap.before, after).kind);
  });

  test("the rule's subject list is what is compared: rows outside it are ignored, rows inside it are required", () => {
    const cap = stableCapture();
    const only2 = resolved(rowsStableRule({ subjects: SEQUENCE_ROWS.slice(0, 2).map((semantic_id) => ({ semantic_id, cardinality: one })) }));
    const after = { ...cap.after, subjects: cap.after.subjects.filter((s) => s.semantic_id !== "sequence-row-3") };
    expect(evaluateStableGeometry(only2, cap.before, after).kind).toBe(OutcomeKind.Satisfied);
  });
});
