import { compileFixture } from "../test-binding";
// Conflicts are detected after resolving profile references. Scopes, names and
// individual custom properties are part of the identity of an expectation.
import { describe, expect, test } from "bun:test";
import { CardinalityKind, CoordinateFrame, OperatorId, OperatorVersion, UnverifiedReason } from "../enums";
import { evaluate, RuleDisposition } from "../evaluate/evaluate";
import { controlHeightRule, controlsBinding, controlsClaims, controlsObligations, controlSnapshot, controlStyleRule, SAMPLE_REV, element, profileV1, programFor, rect, rowsStableRule } from "../test-support";

const inputs = { binding: controlsBinding(), obligations: controlsObligations(), profile: profileV1() };
const header = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
`;
const source = header + `@state default {
  @rule control-height-min C5 [mobile] { control { height: >= $touch-target-min-mobile; } }
  @rule control-height-40 C5 [mobile] { control { height: >= 40px; } }
}`;

const mixed = header + `@state default {
  @rule shorthand C5 [mobile] { control { height: >= 44px; } }
}
@rule structured {
  cite: "DSB-9200:C5" "${SAMPLE_REV}";
  fixture: "faithful";
  in: "default";
  where: "mobile";
  verify: measure;
  capability: layout-box;
  @operator numeric-range@1 one control {
    measurement: "rect.height";
    unit: "css-px";
    tolerance: 0;
    min: 44;
  }
}`;

function problems(dvl: string) {
  const result = compileFixture(dvl, inputs);
  if (!result.ok) throw Error(result.error);
  return result.value.problems;
}

describe("DVL checks operands against the declared operation", () => {
  test("a presence observation cannot establish rendered height", () => {
    expect(problems(mixed)).toEqual([]);
    expect(problems(mixed.replace("capability: layout-box", "capability: presence"))).toContainEqual(
      expect.objectContaining({ kind: UnverifiedReason.ContractInvalid, rule_id: "structured" }),
    );
  });

  test("a range must not silently ignore a text expectation", () => {
    expect(problems(mixed.replace("min: 44;", 'min: 44; text: "unverified";'))).toContainEqual(
      expect.objectContaining({ kind: UnverifiedReason.ContractInvalid, rule_id: "structured" }),
    );
  });

  test("the implicit default state, an explicit state and its singleton list have identical conflict scope", () => {
    const bad = mixed.replace("min: 44;", "min: 40;");
    for (const dvl of [bad, bad.replace('in: "default";', 'in: ["default"];'), bad.replace('  in: "default";\n', "")]) {
      expect(problems(dvl)).toContainEqual(expect.objectContaining({
        kind: UnverifiedReason.ConflictingExpectations, rule_ids: ["shorthand", "structured"],
      }));
    }
    expect(problems(bad.replace('in: "default";', 'in: "advanced";'))).toEqual([]);
  });
});

const inlined44 = () =>
  controlHeightRule({ rule_id: "control-height-inline", expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 44 } });
const inlined40 = () =>
  controlHeightRule({ rule_id: "control-height-40", expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 40 } });

describe("DVL validation — faithful input", () => {
  test("the calibration controls validate against profile v1", () => {
    const res = programFor(controlsClaims());
    expect(res.problems).toEqual([]);
  });
});

describe("DVL validation — conflicting expectations (R6 / AC5)", () => {
  const range = (lower: string, upper: string) => source
    .replace(">= $touch-target-min-mobile", lower)
    .replace("control-height-40", "control-height-max")
    .replace(">= 40px", upper);

  test("complementary bounds share a height read and independently blame the failing assertion", () => {
    const result = compileFixture(range(">= $touch-target-min-mobile", "<= 64px"), inputs);
    if (!result.ok) throw Error(result.error);
    const program = result.value;
    expect(program.problems).toEqual([]);
    expect(program.instructions.filter(op => op.op === "measure")).toHaveLength(1);
    const { binding, obligations } = inputs;
    for (const [height, failed] of [[43, "control-height-min"], [44, ""], [64, ""], [65, "control-height-max"]] as const) {
      const snapshots = [controlSnapshot(element({ rect: rect(0, 0, 44, height) }))];
      const outcome = evaluate({ run_id: "bounds", engine_version: "1", binding, obligations, program, snapshots, transitions: [] });
      if (!outcome.ok) throw Error(outcome.error.message);
      const verdicts = outcome.value.rule_verdicts;
      expect(verdicts.map(v => v.rule_id)).toEqual(["control-height-min", "control-height-max"]);
      for (const verdict of verdicts)
        expect(verdict.disposition).toBe(verdict.rule_id === failed ? RuleDisposition.Fail : RuleDisposition.Pass);
    }
  });

  test("opposing inclusive limits can meet, while disjoint and exclusive limits conflict", () => {
    expect(problems(range(">= 44px", "<= 44px"))).toEqual([]);
    for (const [lower, upper] of [[">= 44px", "<= 43px"], ["> 44px", "<= 44px"], [">= 44px", "< 44px"], ["> 44px", "< 44px"]] as const) {
      expect(problems(range(lower, upper))).toContainEqual(expect.objectContaining({
        kind: UnverifiedReason.ConflictingExpectations, rule_ids: ["control-height-min", "control-height-max"],
      }));
    }
  });

  test("two rules binding the same subject/property/applicability to incompatible values are rejected naming both rule_ids", () => {
    const res = programFor([controlHeightRule(), inlined40()]);
    expect(res.problems).toContainEqual(
      expect.objectContaining({
        kind: UnverifiedReason.ConflictingExpectations,
        rule_ids: expect.arrayContaining(["control-height-min", "control-height-40"]),
      }),
    );
  });

  test("incompatible bounds remain a conflict even when supplied in reverse order", () => {
    expect(programFor([inlined40(), controlHeightRule()]).problems).toContainEqual(
      expect.objectContaining({ kind: UnverifiedReason.ConflictingExpectations, rule_ids: ["control-height-40", "control-height-min"] }),
    );
  });

  test("the DVL surface rejects attempts to override either side of a conflict", () => {
    const result = compileFixture(source, inputs);
    if (!result.ok) throw Error(result.error);
    expect(result.value.problems).toContainEqual(expect.objectContaining({ kind: UnverifiedReason.ConflictingExpectations }));
    for (const rules of ["control-height-40", "control-height-min,control-height-40"])
      expect(compileFixture(source + "\n@exception " + rules + ";", inputs).ok).toBe(false);
  });

  test("a literal override field cannot mask a conflicting declaration", () => {
    for (const authority of ["", "approved"])
      expect(compileFixture(source.replace("height: >= 40px;", `height: >= 40px; exception: {"authority":"${authority}"};`), inputs).ok).toBe(false);
  });

  test("two rules with IDENTICAL resolved expectations are compatible, not a conflict", () => {
    // NOTE role_ref → 44 under v1 equals the inlined 44: the conflict check must compare
    // resolved values (plan U2 pitfall), or every contract citing a role twice is invalid.
    const res = programFor([controlHeightRule(), inlined44()]);
    expect(res.problems).toEqual([]);
  });

  test("the same subject/property under DIFFERENT applicability is not a conflict", () => {
    const desktop = { ...inlined40(), applicability: { ...inlined40().applicability, state: "desktop-rest" } };
    const res = programFor([controlHeightRule(), desktop]);
    expect(res.problems).toEqual([]);
  });
});

describe("DVL validation — closed operator set (R11 / IT4)", () => {
  test("an unknown operator id yields unknown-operator for that rule", () => {
    const rule = controlHeightRule({ operator: { id: "regex-match", version: OperatorVersion.V1 } });
    const res = programFor([rule]);
    expect(res.problems).toContainEqual(
      expect.objectContaining({ kind: UnverifiedReason.UnknownOperator, rule_id: "control-height-min", id: "regex-match", version: "1" }),
    );
  });

  test("a known id with an unknown version yields unknown-operator (never resolved to latest)", () => {
    const rule = controlHeightRule({ operator: { id: OperatorId.NumericRange, version: "2" } });
    const res = programFor([rule]);
    expect(res.problems).toContainEqual(
      expect.objectContaining({ kind: UnverifiedReason.UnknownOperator, rule_id: "control-height-min", id: OperatorId.NumericRange, version: "2" }),
    );
  });

  test("version `1.0` is not version `1`", () => {
    const rule = controlHeightRule({ operator: { id: OperatorId.NumericRange, version: "1.0" } });
    expect(programFor([rule]).problems.length).toBeGreaterThan(0);
  });

  test("the unknown-operator problem is scoped to its rule; other rules are still reported valid", () => {
    const bad = controlHeightRule({ rule_id: "bad", operator: { id: "regex-match", version: OperatorVersion.V1 } });
    const res = programFor([controlHeightRule(), bad]);
    expect(res.problems.map((p) => ("rule_id" in p ? p.rule_id : undefined))).toEqual(["bad"]);
  });
});

describe("DVL validation — role references (R5 / I8)", () => {
  test("an unresolved role_ref is contract-invalid naming the rule and the role", () => {
    const rule = controlHeightRule({ expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: { role_ref: "touch-target-min-tablet" } } });
    const res = programFor([rule]);
    expect(res.problems).toContainEqual(
      expect.objectContaining({ kind: UnverifiedReason.ContractInvalid, rule_id: "control-height-min", role: "touch-target-min-tablet" }),
    );
  });

  test("a profile version mismatch blocks the DVL document", () => {
    expect(compileFixture(source.replace("test-profile 1", "test-profile 9"), inputs))
      .toMatchObject({ ok: false, error: expect.stringContaining("profile") });
  });
});

describe("DVL validation — geometry rules name frame and tolerance (R13)", () => {
  test("a stable-geometry rule without coordinate_frame is contract-invalid", () => {
    const rule = rowsStableRule({ expected: { stable_fields: rowsStableRule().expected.stable_fields, unit: "css-px", tolerance: 0 } as never });
    const res = programFor([rule]);
    expect(res.problems).toContainEqual(expect.objectContaining({ kind: UnverifiedReason.ContractInvalid, rule_id: "rows-stable-across-advance" }));
  });

  test("a stable-geometry rule without tolerance is contract-invalid (exact means tolerance 0, written)", () => {
    const rule = rowsStableRule({ expected: { stable_fields: rowsStableRule().expected.stable_fields, unit: "css-px", coordinate_frame: CoordinateFrame.Viewport } as never });
    expect(programFor([rule]).problems.length).toBeGreaterThan(0);
  });

  test("a negative tolerance is contract-invalid", () => {
    const rule = controlHeightRule({ expected: { measurement: "rect.height", unit: "css-px", tolerance: -1, min: 44 } });
    expect(programFor([rule]).problems.length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D17 ("two rules conflict on custom_property only when they name the same custom property on the
//        same subject under the same applicability") / ADR-0094:D2 (conflicts are invalid input)
//        plan-0624 U6 / KTD11
// Plausible violators: a conflict key over the whole key set (rules reading `--a` and `--b` on one subject are
// reported as conflicting, so a token rule and an unset-variable rule can never coexist); listing the names
// inside one key (rules naming {--a, --b} and {--b} are never compared on `--b`); dropping today's pair for a
// rule's other keys once it carries custom_property.
describe("DVL validation — custom_property conflicts are keyed per custom-property name (ADR-0094:D17 / KTD11)", () => {
  const cp = (rule_id: string, value: Record<string, unknown>, overrides: Partial<ReturnType<typeof controlStyleRule>> = {}) =>
    controlStyleRule({ rule_id, expected: { value, tolerance: 0 } as never, ...overrides });
  const conflicts = (rules: ReturnType<typeof controlStyleRule>[]) => {
    const res = programFor(rules);
    return res.problems.filter((p) => p.kind === UnverifiedReason.ConflictingExpectations);
  };

  test("two rules naming DIFFERENT custom properties on the same subject and applicability validate (no conflict)", () => {
    expect(programFor([cp("cp-a", { custom_property: { "--a": "#111111" } }), cp("cp-b", { custom_property: { "--b": "#222222" } })]).problems).toEqual([]);
  });

  test("two rules naming the SAME custom property with different expectations conflict, naming both rule ids", () => {
    expect(conflicts([cp("cp-a1", { custom_property: { "--a": "#111111" } }), cp("cp-a2", { custom_property: { "--a": "#222222" } })])).toContainEqual(expect.objectContaining({ rule_ids: expect.arrayContaining(["cp-a1", "cp-a2"]) }));
  });

  test("overlapping maps are compared on the shared name: {--a, --b} vs {--b} conflict when --b differs and validate when it agrees", () => {
    expect(conflicts([cp("cp-ab", { custom_property: { "--a": "#111111", "--b": "#333333" } }), cp("cp-b", { custom_property: { "--b": "#444444" } })])).toContainEqual(expect.objectContaining({ rule_ids: expect.arrayContaining(["cp-ab", "cp-b"]) }));
    expect(programFor([cp("cp-ab", { custom_property: { "--a": "#111111", "--b": "#333333" } }), cp("cp-b", { custom_property: { "--b": "#333333" } })]).problems).toEqual([]);
  });

  test("the same name on a DIFFERENT subject, or under a DIFFERENT applicability, does not conflict", () => {
    const otherSubject = cp("cp-a-answer", { custom_property: { "--a": "#222222" } }, { subjects: [{ semantic_id: "answer", cardinality: { kind: CardinalityKind.One } }] });
    expect(programFor([cp("cp-a", { custom_property: { "--a": "#111111" } }), otherSubject]).problems).toEqual([]);
    const otherState = cp("cp-a-advanced", { custom_property: { "--a": "#222222" } }, { applicability: { ...controlStyleRule().applicability, state: "advanced" } });
    expect(programFor([cp("cp-a", { custom_property: { "--a": "#111111" } }), otherState]).problems).toEqual([]);
  });

  test("a rule carrying custom_property still conflicts on its OTHER keys exactly as today (fill_srgb #111111 vs #222222)", () => {
    expect(conflicts([cp("cp-fill-a", { fill_srgb: "#111111", custom_property: { "--a": "#111111" } }), cp("cp-fill-b", { fill_srgb: "#222222" })])).toContainEqual(expect.objectContaining({ rule_ids: expect.arrayContaining(["cp-fill-a", "cp-fill-b"]) }));
  });

  test("negative control: rules without custom_property conflict as today (font_size_px 12 vs 14 on one subject)", () => {
    expect(conflicts([cp("fs-12", { font_size_px: 12 }), cp("fs-14", { font_size_px: 14 })])).toContainEqual(expect.objectContaining({ rule_ids: expect.arrayContaining(["fs-12", "fs-14"]) }));
  });
});
