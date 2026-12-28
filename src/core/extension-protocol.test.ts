import { compileFixture } from "./test-binding";
// proves ADR-0094:D62 (a new rule form enters by ONE path: an optional schema member or a new operator id, registered
//        with a version; its load-time refusals through the one hook as a typed diagnostic; D61's counts and D37's
//        expansion with no code of its own; its D29 controls) / ADR-0094:D63 (a binding subject field or setup step is
//        a new member of the binding schema's closed sets, decoded and validated when the binding loads; a step
//        written as a free-form string is not a step) / ADR-0094:D64 (a toy form and a toy step go through every
//        point) · plan-0649 U4 / KTD7
// The toys live in test-support.ts (TOY_FORM, TOY_STEP, TOY_SUBJECT_FIELDS); production composes only the builtins.
// Plausible violators: a registry that ignores the version (the toy's "2" runs); a hook the form's refusal bypasses
// (thrown, or a free string); counts or expansion that a new form must re-implement (the toy row has none); a step
// added as a free-form string, or decoded but never validated (the toy's own check never runs); a composed schema
// that drops a builtin member (a builtin declaration stops compiling or a binding stops decoding).
//
// NOTE test_writer (SIS-1816): the compiler takes the extended form list at assembly time.
// A program records its refusals and only the operator implementations registered by the caller.
import { describe, expect, test } from "bun:test";
import { InstanceState, OperatorId, OperatorVersion, UnverifiedReason, VerifierKind } from "./enums";
import { evaluate, type EvaluateInput } from "./evaluate/evaluate";
import { toLedgerRow, type LedgerContext } from "./ledger/ledger-translate";
import { BUILTIN_FORMS, type RuleFormDefinition } from "./operators/registry";
import { decodeBinding } from "./schema/binding-schema";
import {
  controlsBinding,
  controlsClaims,
  programFor,
  type TestClaim,
  SAMPLE_REV,
  element,
  obligationsFor,
  profileV1,
  snapshot,
  subject,
  TOY_FORM,
  TOY_OPERATOR_ID,
  TOY_STEP,
  TOY_STEP_KIND,
  TOY_STEP_REFUSED_LABEL,
  TOY_SUBJECT_FIELDS,
  toyRule,
  workerOutcomesBinding,
  faultStep,
} from "./test-support";
import { bindingValidatorWith, validateBinding } from "./validate/binding-validate";
import { RefusalScope } from "./validate/load-refusals";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const FORMS: readonly RuleFormDefinition[] = [...BUILTIN_FORMS, TOY_FORM];
const OBLIGATIONS = obligationsFor(["DSB-9200:C5", "DSB-9200:C7"]);
/** `control` resolves `n` elements (the toy's faithful snapshot has 2, its violating one 1). */
const withControls = (n: number) => snapshot({ subjects: snapshot().subjects.map((s) => (s.semantic_id === "control" ? subject("control", Array.from({ length: n }, () => element())) : s)) });

const compile = (claims: readonly TestClaim[], forms = BUILTIN_FORMS) => programFor(claims, { obligations: OBLIGATIONS, forms });

function judge(claims: readonly TestClaim[], opts: { readonly forms?: readonly RuleFormDefinition[]; readonly snapshots?: EvaluateInput["snapshots"] } = {}) {
  const out = evaluate({
    run_id: "run-1",
    engine_version: "0.1.0",
    program: compile(claims, opts.forms),
    binding: controlsBinding(),
    obligations: OBLIGATIONS,
    snapshots: opts.snapshots ?? [withControls(2)],
    transitions: [],
  });
  if (!out.ok) throw new Error(`evaluate blocked: ${out.error.message}`);
  return out.value.instances;
}
const rowOf = (instances: ReturnType<typeof judge>, id: string) => instances.find((i) => i.source_obligation_id === id && i.verifier_kind === VerifierKind.Measure)!;
const reasonOf = (i: ReturnType<typeof rowOf>) => (i.state === InstanceState.Unverified ? i.reason : i.state);

describe("extension protocol — the builtin form set holds today's vocabulary (ADR-0094:D62 / ADR-0094:D3)", () => {
  test("BUILTIN_FORMS registers each builtin operator at version 1, each id once", () => {
    const registered = BUILTIN_FORMS.flatMap((f) => (f.operator === undefined ? [] : [`${f.operator.id}@${f.operator.version}`]));
    expect([...registered].sort()).toEqual(Object.values(OperatorId).map((id) => `${id}@${OperatorVersion.V1}`).sort());
    expect(BUILTIN_FORMS.every((f) => f.form_id.length > 0)).toBe(true);
  });

  test("the toy is not in the builtin set: under the default forms a toy rule is `unknown-operator` (the CLI's vocabulary stays closed)", () => {
    expect(BUILTIN_FORMS.some((f) => f.operator?.id === TOY_OPERATOR_ID)).toBe(false);
    expect(reasonOf(rowOf(judge([toyRule()]), "DSB-9200:C5"))).toBe(UnverifiedReason.UnknownOperator);
  });
});

describe("extension protocol — a toy rule form through every point of ADR-0094:D62", () => {
  test("a test-only operand survives typed assembly and remains unavailable in authored DVL", () => {
    const claim = toyRule();
    expect(compile([claim], FORMS).claims[0]?.expected).toEqual(claim.expected);
    const source = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
@rule toy-control-count {
  cite: "DSB-9200:C5" "${SAMPLE_REV}";
  fixture: "faithful";
  in: "default";
  where: "mobile";
  verify: measure;
  capability: presence;
  @operator toy-count@1 every control { toy-at-least: 2; }
}`;
    const builtin = compileFixture(source, { binding: controlsBinding(), profile: profileV1(), obligations: OBLIGATIONS });
    expect(builtin.ok).toBe(false);
    if (!builtin.ok) expect(builtin.error).toMatch(/toy[_-]at[_-]least/);
  });

  test("adding a form preserves the builtin program's claims and instructions", () => {
    const builtin = programFor(controlsClaims());
    const extended = programFor(controlsClaims(), { forms: FORMS });
    expect(extended.claims).toEqual(builtin.claims);
    expect(extended.instructions).toEqual(builtin.instructions);
  });

  test("registered with a version: the toy at version 1 is judged under [builtins + toy]; at version 2 it is `unknown-operator`", () => {
    const v1 = rowOf(judge([toyRule()], { forms: FORMS }), "DSB-9200:C5");
    expect(v1.state).toBe(InstanceState.Pass);
    const v2 = rowOf(judge([toyRule({ operator: { id: TOY_OPERATOR_ID, version: "2" } })], { forms: FORMS }), "DSB-9200:C5");
    expect(reasonOf(v2)).toBe(UnverifiedReason.UnknownOperator);
  });

  test("ADR-0094:D29 controls: the toy's faithful snapshot (2 controls) passes and its violating snapshot (1 control) fails", () => {
    const claims = [toyRule()];
    expect(rowOf(judge(claims, { forms: FORMS, snapshots: [withControls(2)] }), "DSB-9200:C5").state).toBe(InstanceState.Pass);
    const violating = rowOf(judge(claims, { forms: FORMS, snapshots: [withControls(1)] }), "DSB-9200:C5");
    expect(violating.state).toBe(InstanceState.Fail);
    if (violating.state === InstanceState.Fail) expect(violating.evidence.observed).toEqual({ count: 1 });
  });

  test("its load-time refusal arrives through the ONE hook as a typed rule-scoped LoadRefusal — and only when the toy form is in the set", () => {
    const vacuous = [toyRule({}, 0)];
    const withToy = compile(vacuous, FORMS).refusals;
    expect(withToy).toContainEqual({ scope: RefusalScope.Rule, rule_id: "toy-control-count", code: "toy-count:vacuous", message: expect.stringContaining("toy_at_least 0") });
    expect(compile(vacuous).refusals.some((r) => r.code === "toy-count:vacuous")).toBe(false);
    expect(compile([toyRule()], FORMS).refusals).toEqual([]);
  });

  test("a refused toy rule's row reads `unverified: contract-invalid` naming the rule, never a pass", () => {
    const vacuous = [toyRule({}, 0)];
    const row = rowOf(judge(vacuous, { forms: FORMS }), "DSB-9200:C5");
    expect(reasonOf(row)).toBe(UnverifiedReason.ContractInvalid);
    expect(JSON.stringify(row.state === InstanceState.Unverified ? row.diagnostics : [])).toContain("toy-control-count");
  });

  test("ADR-0094:D37 applies unchanged: a toy rule citing two clauses yields one judged row per clause", () => {
    const { source_obligation_id: _id, source_revision: _rev, ...rest } = toyRule();
    const law = { ...rest, cites: [{ id: "DSB-9200:C5", revision: SAMPLE_REV }, { id: "DSB-9200:C7", revision: SAMPLE_REV }] };
    const program = compile([law], FORMS);
    expect(program.claims).toHaveLength(2);
    expect(program.claims[0]!.instruction).toBe(program.claims[1]!.instruction);
    const instances = judge([law], { forms: FORMS });
    expect(["DSB-9200:C5", "DSB-9200:C7"].map((id) => [id, rowOf(instances, id).state])).toEqual([["DSB-9200:C5", InstanceState.Pass], ["DSB-9200:C7", InstanceState.Pass]]);
  });

  test("ADR-0094:D61 applies unchanged: each toy row's evidence reports the toy rule's counts (1 state, 1 width, 1 text size, 2 controls)", () => {
    const row = rowOf(judge([toyRule()], { forms: FORMS }), "DSB-9200:C5");
    const ctx: LedgerContext = { run_id: "run-1", command_or_session: "test", engine_version: "0.1.0", collector_version: "3", profile_version: "1", build_sha: "b".repeat(40), artifact_revision: "r", fixture: { fixture_id: "faithful", content_hash: "1".repeat(64) }, artifact_paths: [] };
    const counts = (toLedgerRow(row, ctx).evidence as unknown as { readonly counts?: unknown }).counts;
    expect(counts).toEqual([{ rule_id: "toy-control-count", states: 1, widths: 1, text_sizes: 1, elements: { control: 2 } }]);
  });
});

describe("extension protocol — a toy setup step and subject field through every point of ADR-0094:D63", () => {
  const navigate = controlsBinding().states[0]!.setup[0]!;
  const withToyStep = (step: unknown) => plain(controlsBinding({ states: controlsBinding().states.map((s, i) => (i === 0 ? { ...s, setup: [navigate, step] } : s)) as never }));
  const validateToy = () => bindingValidatorWith({ setup_steps: [TOY_STEP], subject: TOY_SUBJECT_FIELDS });

  test("a new member of the closed setup-step set: a toy step validates under the composed binding schema, to a value deep-equal to its input", () => {
    const input = withToyStep({ kind: TOY_STEP_KIND, label: "warm" });
    const res = validateToy()(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(input as never);
  });

  test("the builtin binding schema does not know the toy step: it neither decodes nor validates there", () => {
    const input = withToyStep({ kind: TOY_STEP_KIND, label: "warm" });
    expect(decodeBinding(input).ok).toBe(false);
    expect(validateBinding(input).ok).toBe(false);
    expect(validateToy()(input).ok).toBe(true);
  });

  test("validated when the binding loads: the toy step's own per-kind check refuses a bad label as a typed binding problem", () => {
    const res = validateToy()(withToyStep({ kind: TOY_STEP_KIND, label: TOY_STEP_REFUSED_LABEL }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).toContain(`\`${TOY_STEP_REFUSED_LABEL}\` is refused by the toy's own check`);
    expect(res.error.path.length).toBeGreaterThan(0);
  });

  test("a step written as a free-form string is not a step: `setup: [\"toy\"]` does not load under the builtin or the composed schema", () => {
    const input = withToyStep(TOY_STEP_KIND);
    expect(validateBinding(input).ok).toBe(false);
    expect(validateToy()(input).ok).toBe(false);
    expect(validateToy()(withToyStep({ kind: TOY_STEP_KIND, label: "warm" })).ok).toBe(true);
  });

  test("a toy step whose shape is wrong (no label) fails decode under the composed schema — decoded, not merely tagged", () => {
    expect(validateToy()(withToyStep({ kind: TOY_STEP_KIND })).ok).toBe(false);
  });

  test("a new optional subject field: `toy_hint` validates under the composed schema and is refused by the builtin one", () => {
    const input = plain(controlsBinding({ subjects: controlsBinding().subjects.map((s, i) => (i === 0 ? { ...s, toy_hint: "the next button" } : s)) as never }));
    const res = validateToy()(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(input as never);
    expect(validateBinding(input).ok).toBe(false);
  });

  test("the builtin per-kind checks still run under the composed schema: a fault step naming an undeclared trigger is still refused", () => {
    const b = workerOutcomesBinding();
    const ghost = plain({ ...b, states: b.states.map((s, i) => (i === 1 ? { ...s, setup: [s.setup[0]!, faultStep("ghost-trigger")] } : s)) });
    expect(validateBinding(ghost).ok).toBe(false);
    const composed = validateToy()(ghost);
    expect(composed.ok).toBe(false);
    if (!composed.ok) expect(JSON.stringify(composed.error)).toContain("ghost-trigger");
    expect(validateToy()(plain(workerOutcomesBinding())).ok).toBe(true);
  });
});

test("a shared operator runs once per capture and gets fresh values when the program is reused", () => {
  const operator = TOY_FORM.operator!;
  let calls = 0;
  const counted: RuleFormDefinition = {
    ...TOY_FORM,
    operator: { ...operator, evaluate: (rule, observation) => {
      calls++;
      return operator.evaluate(rule, observation);
    } },
  };
  const { source_obligation_id: _id, source_revision: revision, ...operands } = toyRule();
  const clauses = ["DSB-9200:C5", "DSB-9200:C7"];
  const program = compile([{ ...operands, cites: clauses.map(id => ({ id, revision })) }], [...BUILTIN_FORMS, counted]);
  const run = (snapshots: EvaluateInput["snapshots"]) => {
    const result = evaluate({
      run_id: "reuse", engine_version: "0.1.0", program, binding: controlsBinding(),
      obligations: OBLIGATIONS, snapshots, transitions: [],
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value.instances.map(i => [i.source_obligation_id, i.state]);
  };
  const original = withControls(2);
  // These synthetic captures deliberately share their public snapshot id.
  const edited = withControls(1);
  const resized = { ...edited, environment: { ...edited.environment, viewport: { w: 360, h: 740 } } };
  expect(run([original, resized])).toEqual(clauses.map(id => [id, InstanceState.Fail]));
  expect(calls).toBe(2);
  expect(run([original])).toEqual(clauses.map(id => [id, InstanceState.Pass]));
  expect(calls).toBe(3);
  expect(run([edited])).toEqual(clauses.map(id => [id, InstanceState.Fail]));
  expect(calls).toBe(4);
});
