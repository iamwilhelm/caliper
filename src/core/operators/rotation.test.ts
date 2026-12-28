// proves ADR-0094:D47 (rotation_deg: the element's own rotation from its computed rotate, scale and transform, composed
//        in that order; a translation does not change it; degrees in (−180, 180], positive clockwise; read only when the
//        composed 2D linear part is a rotation with a uniform positive scale, or a positive scale per axis with no
//        rotation; skew, reflection, a non-uniform scale with a rotation, 3D values and unknown angle units are
//        capability-unsupported; an exact expectation matches the short way round; an expectation outside (−180, 180]
//        is invalid input) / ADR-0094:D45 (absent raw strings are `subject-missing`, a recorded empty one is
//        `capability-unsupported`) / ADR-0094:D3 (inside computed-style@1) / ADR-0094:D5 (one invalid rule never blocks
//        its siblings) / ADR-0094:D41 / plan-0648 U6 / KTD5 / KTD6
// Every case goes through the public `evaluateComputedStyle` (and `evaluate` for the sibling control), so the
// rotation module's own signature stays the implementer's. The raw strings are what Chromium 145 serializes
// (plan-0648 KTD6): `rotate` in deg whatever unit was written, `transform` as `matrix(a, b, c, d, e, f)` with six
// significant digits, a z-axis vector kept as written when its component is negative.
// CSS `matrix(a, b, c, d, e, f)` is column-major: x' = a·x + c·y + e, y' = b·x + d·y + f. On screen (y down)
// `rotate(30deg)` is clockwise and serializes `matrix(0.866025, 0.5, -0.5, 0.866025, 0, 0)`.
// Plausible violators: a row-major matrix reading (every angle's sign flips); `atan2(c, a)` (wrong axis); composing
// M·S·R instead of R·S·M; a plain `|e − o|` comparison (179 against −179 fails); reading a skew's or a reflection's
// angle; −180 left as −180; an unrecorded raw string read as `none` (0).
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { evaluate } from "../evaluate/evaluate";
import type { EvaluateInput } from "../evaluate/evaluate";
import type { ClaimSpec } from "../dvl/operands";
import type { Snapshot } from "../schema/snapshot-schema";
import {
  controlStyleRule,
  element,
  MODULE_HEALTHY_ID,
  MODULE_MALFORMED_ID,
  MODULE_PAINT_ID,
  moduleHealthyObligation,
  moduleHealthyRules,
  moduleOrdinaryObligation,
  moduleScriptBinding,
  programFor,
  moduleScriptObligations,
  moduleScriptSnapshot,
  moduleStyleRule,
  one,
  resolved,
  snapshot,
  style,
  subject,
} from "../test-support";
import { evaluateComputedStyle } from "./computed-style";
import { OutcomeKind } from "./outcome";

type Raw = { rotate?: string; scale?: string; transform?: string };
const rule = (value: Record<string, unknown>, tolerance = 0) =>
  resolved(controlStyleRule({ subjects: [{ semantic_id: "control", cardinality: one }], expected: { value, tolerance } as ClaimSpec["expected"] }));
/** One element whose three raw strings default to `none` (every 2D identity), overridden per case. */
const turned = (raw: Raw) => snapshot({ subjects: [subject("control", [element({ computed_style: style({ rotate: "none", scale: "none", transform: "none", ...raw } as never) })])] });
/** The raw strings exactly as given: a missing key is a property the collector did not record. */
const recordedOnly = (raw: Raw) => snapshot({ subjects: [subject("control", [element({ computed_style: style(raw as never) })])] });
const observedAngle = (raw: Raw): unknown => {
  const out = evaluateComputedStyle(rule({ rotation_deg: 0 }, 360), turned(raw));
  return out.kind === OutcomeKind.Satisfied || out.kind === OutcomeKind.Violated ? (out.observed as { rotation_deg?: unknown } | undefined)?.rotation_deg : out;
};
/** The reported angle, asserted to be a number first (an unavailable outcome is a failed case, not a TypeError). */
const angleOf = (raw: Raw): number => {
  const got = observedAngle(raw);
  expect({ raw, type: typeof got }).toEqual({ raw, type: "number" });
  return got as number;
};
const unsupported = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported };
const ROT30 = "matrix(0.866025, 0.5, -0.5, 0.866025, 0, 0)";

describe("rotation_deg — the angle is the element's own composed 2D rotation (ADR-0094:D47)", () => {
  // [label, raw strings, angle]. The angle is the independent ground truth from the ruled composition R·S·M.
  const READ: [string, Raw, number][] = [
    ["none in all three", {}, 0],
    ["rotate: 90deg (Tailwind's rotate-90; transform stays none)", { rotate: "90deg" }, 90],
    ["transform rotate(30deg) — positive clockwise, read column-major", { transform: ROT30 }, 30],
    ["transform rotate(-30deg)", { transform: "matrix(0.866025, -0.5, 0.5, 0.866025, 0, 0)" }, -30],
    ["rotate with a uniform scale keeps its angle", { rotate: "45deg", scale: "2" }, 45],
    ["rotate and a transform rotation compose", { rotate: "30deg", transform: ROT30 }, 60],
    ["a translation does not change the angle", { rotate: "30deg", transform: "matrix(1, 0, 0, 1, 10, 5)" }, 30],
    ["a translation alone is 0", { transform: "matrix(1, 0, 0, 1, 10, 5)" }, 0],
    ["a positive non-uniform scale with no rotation is 0 (scale property)", { scale: "2 3" }, 0],
    ["a positive non-uniform scale with no rotation is 0 (transform)", { transform: "matrix(2, 0, 0, 3, 0, 0)" }, 0],
    ["scale(-1, -1) composes to a 180° rotation", { transform: "matrix(-1, 0, 0, -1, 0, 0)" }, 180],
    ["a z-axis vector with a negative component turns the other way", { rotate: "0 0 -1 30deg" }, -30],
    ["a z-axis vector with a positive component other than 1", { rotate: "0 0 2 30deg" }, 30],
    ["a third scale value of 1 is 2D", { rotate: "30deg", scale: "2 2 1" }, 30],
    ["−180 reads 180 (the range is (−180, 180])", { rotate: "-180deg" }, 180],
    ["270deg maps into the range as −90", { rotate: "270deg" }, -90],
    ["rad", { rotate: "1.5707963rad" }, 90],
    ["grad", { rotate: "100grad" }, 90],
    ["turn", { rotate: "0.25turn" }, 90],
  ];
  for (const [label, raw, angle] of READ) {
    test(`${label} → ${angle}`, () => {
      expect(angleOf(raw)).toBeCloseTo(angle, 2);
      expect(evaluateComputedStyle(rule({ rotation_deg: angle }, 0.01), turned(raw)).kind).toBe(OutcomeKind.Satisfied);
    });
  }

  test("composition order is rotate · scale · transform (CSS Transforms 2): a rotation, a non-uniform scale and the transform that undoes both read 0 — the reverse order is not a rotation", () => {
    // NOTE R(30°)·S(2, 1)·M with M = S(0.5, 1)·R(−30°) is the identity. M·S·R (or R·M·S) leaves a skewed
    // linear part, which must refuse — so only the ruled order reads 0 here.
    expect(angleOf({ rotate: "30deg", scale: "2 1", transform: "matrix(0.433013, -0.5, 0.25, 0.866025, 0, 0)" })).toBeCloseTo(0, 2);
  });

  test("faithful 90 passes; violating 0 is violated with the observed angle", () => {
    expect(evaluateComputedStyle(rule({ rotation_deg: 90 }), turned({ rotate: "90deg" }))).toMatchObject({ kind: OutcomeKind.Satisfied, observed: { rotation_deg: 90 } });
    expect(evaluateComputedStyle(rule({ rotation_deg: 90 }), turned({ rotate: "0deg" }))).toMatchObject({ kind: OutcomeKind.Violated, observed: { rotation_deg: 0 } });
  });
});

describe("rotation_deg — what is not one 2D rotation is capability-unsupported (ADR-0094:D47 / ADR-0094:D45)", () => {
  // [label, raw strings, the substrings of which the detail must quote at least one]
  const REFUSED: [string, Raw, string[]][] = [
    ["a reflection", { transform: "matrix(-1, 0, 0, 1, 0, 0)" }, ["matrix(-1, 0, 0, 1, 0, 0)"]],
    ["a skew", { transform: "matrix(1, 0, 0.57735, 1, 0, 0)" }, ["matrix(1, 0, 0.57735, 1, 0, 0)"]],
    ["a non-uniform scale with a rotation", { rotate: "30deg", scale: "2 1" }, ["2 1", "30deg"]],
    ["matrix3d (even the identity)", { transform: "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)" }, ["matrix3d("]],
    ["a rotateX matrix3d", { transform: "matrix3d(1, 0, 0, 0, 0, 0.866025, 0.5, 0, 0, -0.5, 0.866025, 0, 0, 0, 0, 1)" }, ["matrix3d("]],
    ["a rotate about x", { rotate: "x 30deg" }, ["x 30deg"]],
    ["a rotate about y", { rotate: "y 45deg" }, ["y 45deg"]],
    ["a rotate about another vector", { rotate: "1 0 0 30deg" }, ["1 0 0 30deg"]],
    ["a third scale value other than 1", { scale: "2 2 3" }, ["2 2 3"]],
    ["an unknown angle unit", { rotate: "30foo" }, ["30foo"]],
    ["a recorded empty rotate", { rotate: "" }, ['""', "''"]],
  ];
  for (const [label, raw, quoted] of REFUSED) {
    test(`${label} is capability-unsupported, its detail quoting the value`, () => {
      const out = evaluateComputedStyle(rule({ rotation_deg: 0 }, 360), turned(raw));
      expect(out).toMatchObject(unsupported);
      const detail = out.kind === OutcomeKind.Unavailable ? out.detail : "";
      expect({ detail, quotes: quoted.some((q) => detail.includes(q)) }).toEqual({ detail, quotes: true });
    });
  }

  test("negative control: the rotation matrix reads its angle while a skew with the same `a` refuses", () => {
    expect(angleOf({ transform: ROT30 })).toBeCloseTo(30, 2);
    expect(evaluateComputedStyle(rule({ rotation_deg: 30 }, 1), turned({ transform: "matrix(0.866025, 0.5, 0, 1, 0, 0)" }))).toMatchObject(unsupported);
  });

  test("ADR-0094:D45: a snapshot without the raw strings is subject-missing — with none of the three, or with only some of them", () => {
    expect(evaluateComputedStyle(rule({ rotation_deg: 0 }), recordedOnly({}))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
    expect(evaluateComputedStyle(rule({ rotation_deg: 90 }), recordedOnly({ rotate: "90deg" }))).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });
});

describe("rotation_deg — matching the short way round, and the expectation's range (ADR-0094:D47)", () => {
  test("an exact expectation matches when the angle between it and the observation, taken the short way round, is within the tolerance", () => {
    expect(evaluateComputedStyle(rule({ rotation_deg: 179 }, 2), turned({ rotate: "-179deg" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ rotation_deg: -179 }, 2), turned({ rotate: "179deg" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ rotation_deg: 0 }, 1), turned({ rotate: "359deg" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ rotation_deg: 180 }), turned({ rotate: "-180deg" })).kind).toBe(OutcomeKind.Satisfied);
  });

  test("negative control: two degrees apart the short way is violated at a tolerance of 1", () => {
    expect(evaluateComputedStyle(rule({ rotation_deg: 179 }, 1), turned({ rotate: "-179deg" })).kind).toBe(OutcomeKind.Violated);
  });

  test("an allowed set and a bound are judged on the angle in (−180, 180]", () => {
    expect(evaluateComputedStyle(rule({ rotation_deg: [0, 90] }), turned({ rotate: "90deg" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ rotation_deg: [0, 90] }), turned({ rotate: "45deg" })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(rule({ rotation_deg: { min: 80, max: 100 } }), turned({ rotate: "90deg" })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ rotation_deg: { min: 80, max: 100 } }), turned({ rotate: "120deg" })).kind).toBe(OutcomeKind.Violated);
  });

  test("an expectation outside (−180, 180] is invalid input — an exact value, a set member or a bound endpoint — while 180 itself is valid", () => {
    expect(evaluateComputedStyle(rule({ rotation_deg: 180 }), turned({ rotate: "180deg" })).kind).toBe(OutcomeKind.Satisfied);
    for (const value of [181, -180, -200, 360, [0, 200], { min: -270, max: 0 }, { min: 0, max: 270 }]) {
      expect({ value, kind: evaluateComputedStyle(rule({ rotation_deg: value }), turned({ rotate: "90deg" })).kind }).toEqual({ value, kind: OutcomeKind.Invalid });
    }
  });
});

describe("rotation_deg through evaluate — one invalid expectation never blocks its siblings (ADR-0094:D47 / ADR-0094:D5)", () => {
  const withRotatedHost = (): Snapshot => {
    const s = moduleScriptSnapshot();
    return {
      ...s,
      subjects: s.subjects.map((sub) =>
        sub.semantic_id !== "block-host" ? sub : { ...sub, elements: sub.elements.map((el) => ({ ...el, computed_style: { ...el.computed_style, rotate: "90deg", scale: "none", transform: "none" } as never })) },
      ),
    };
  };
  const input = (rules: ClaimSpec[], ids: string[]): EvaluateInput => {
    const binding = moduleScriptBinding();
    const obligations = moduleScriptObligations({}, [moduleHealthyObligation(), ...ids.map(moduleOrdinaryObligation)]);
    return {
      run_id: "run-1",
      engine_version: "0.1.0",
      program: programFor([...moduleHealthyRules(), ...rules], { binding, obligations }),
      binding,
      obligations,
      snapshots: [withRotatedHost()],
      transitions: [],
      trigger_records: [],
    };
  };
  const byObligation = (run: EvaluateInput, id: string) => {
    const out = evaluate(run);
    if (!out.ok) throw new Error(`evaluate blocked: ${JSON.stringify(out.error)}`);
    return out.value.instances.find((i) => i.source_obligation_id === id)!;
  };

  test("an out-of-range rotation expectation terminates ITS row unverified: contract-invalid; the sibling rotation row on the same subject passes", () => {
    const run = input([moduleStyleRule("ms-rotation-ok", MODULE_PAINT_ID, "block-host", { rotation_deg: 90 }), moduleStyleRule("ms-rotation-bad", MODULE_MALFORMED_ID, "block-host", { rotation_deg: 200 })], [MODULE_PAINT_ID, MODULE_MALFORMED_ID]);
    const bad = byObligation(run, MODULE_MALFORMED_ID);
    expect({ state: bad.state, reason: bad.state === InstanceState.Unverified ? bad.reason : null }).toEqual({ state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid });
    expect(byObligation(run, MODULE_PAINT_ID).state).toBe(InstanceState.Pass);
    expect(byObligation(run, MODULE_HEALTHY_ID).state).toBe(byObligation(input([], []), MODULE_HEALTHY_ID).state);
  });
});
