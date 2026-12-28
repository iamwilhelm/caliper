import { expect, test } from "bun:test";
import { execution } from "../dvl/execute";
import { ObservationCapability, UnverifiedReason } from "../enums";
import { fieldsFor } from "../plan/batch";
import { compileFixture } from "../test-binding";
import { controlsBinding, controlsObligations, SAMPLE_REV, element, facts, profileV1, snapshot, subject } from "../test-support";
import { OutcomeKind } from "./outcome";

function compile(...checks: string[]) {
  const dvl = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
@state default {
${checks.map((check, i) => `  @rule state-${i} C5 { @element every control { ${check}; } }`).join("\n")}
}`;
  const result = compileFixture(dvl, { binding: controlsBinding(), obligations: controlsObligations(), profile: profileV1() });
  if (!result.ok) throw Error(result.error);
  return result.value;
}

test("only the requested facts are read, shared by independent claims", () => {
  const program = compile("visible: true", "actionable: true", 'sequence: ["no longer readable","·","6 MB copy","·","Clear"]');
  expect(program.problems).toEqual([]);
  expect(program.claims.map(c => c.capability_required)).toEqual([
    ObservationCapability.CssVisible, ObservationCapability.OcclusionSample, ObservationCapability.VisibleText,
  ]);
  // This fixture also confirms readiness by counting control.
  const reads = (p: typeof program) => fieldsFor(p, "default", { w: 375, h: 812 }, 16)["control"];
  expect(reads(compile("visible: true"))).toEqual(["css_visible", "resolved_count"]);
  expect(reads(compile("actionable: false"))).toEqual(["activation", "css_visible", "resolved_count"]);
  expect(reads(program)).toEqual(["activation", "css_visible", "resolved_count", "visible_sequence"]);
});

test("incompatible expectations conflict only for the same predicate", () => {
  const result = compile("visible: true", "visible: false", "actionable: false", 'sequence: ["A"]', 'sequence: ["B"]');
  expect(result.problems).toEqual([
    expect.objectContaining({ kind: UnverifiedReason.ConflictingExpectations, rule_ids: ["state-0", "state-1"] }),
    expect.objectContaining({ kind: UnverifiedReason.ConflictingExpectations, rule_ids: ["state-3", "state-4"] }),
  ]);
});

for (const malformed of ["visible: true; actionable: true", "sequence: []", 'sequence: ["x"," "]', 'text: "oops"']) {
  test("invalid predicate stays local: " + malformed, () => {
    expect(compile(malformed, "visible: false").problems).toEqual([
      expect.objectContaining({ kind: UnverifiedReason.ContractInvalid, rule_id: "state-0" }),
    ]);
  });
}

function check(assertion: string, ...elements: ReturnType<typeof element>[]) {
  const program = compile(assertion);
  return execution(program)(program.claims[0]!, { kind: "single", snapshot: snapshot({ subjects: [subject("control", elements)] }) });
}

test("a negative expectation cannot pass on a missing element or missing measurements", () => {
  for (const assertion of ["visible: false", "actionable: false", 'sequence: ["Next"]']) {
    expect(check(assertion)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
    const partial = element({ facts: { projected: true, present: true, has_layout_box: true } });
    expect(check(assertion, partial)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
  }
  expect(check("actionable: false", element()).kind).toBe(OutcomeKind.Unavailable);
  expect(check('sequence: ["Next"]', element({ text: { text_content: "Next", rendered_text: "Next" } })).kind).toBe(OutcomeKind.Unavailable);
});

test("every checks the last element and requires a layout box", () => {
  const hidden = element({ facts: facts({ has_layout_box: false }) });
  expect(check("visible: true", element(), hidden).kind).toBe(OutcomeKind.Violated);
  expect(check("visible: false", hidden).kind).toBe(OutcomeKind.Satisfied);
});

test("actionable requires all activation facts and a visible box", () => {
  const active = { disabled: false, inert: false, aria_disabled: false, center_hit: true };
  expect(check("actionable: true", element({ activation: active })).kind).toBe(OutcomeKind.Satisfied);
  for (const blocked of [{ disabled: true }, { inert: true }, { aria_disabled: true }, { center_hit: false }]) {
    const control = element({ activation: { ...active, ...blocked } });
    expect(check("actionable: false", control).kind).toBe(OutcomeKind.Satisfied);
    expect(check("actionable: true", control).kind).toBe(OutcomeKind.Violated);
  }
  const hidden = element({ activation: active, facts: facts({ css_visible: false }) });
  expect(check("actionable: true", hidden).kind).toBe(OutcomeKind.Violated);
});

test("a correct sequence still needs an unclipped visible region and an occlusion sample", () => {
  for (const state of [{ css_visible: false }, { clipped_by_ancestor: true }, { occluded_sample: true }]) {
    const region = element({ text: { visible_sequence: "Next" }, facts: facts(state) });
    expect(check('sequence: ["Next"]', region).kind).toBe(OutcomeKind.Violated);
  }
});

test("sequence consumes every fragment and separator once in order, with optional spacing only between fragments", () => {
  const assertion = 'sequence: ["no longer readable","·","6 MB copy","·","Clear"]';
  const compare = (visible_sequence: string) => check(assertion, element({ text: { visible_sequence } })).kind;
  expect(compare("no longer\n readable·6 MB copy  · Clear")).toBe(OutcomeKind.Satisfied);
  for (const text of [
    "no longer readable·6 MB copy Clear",
    "6 MB copy·no longer readable·Clear",
    "no longer readable··6 MB copy·Clear",
    "no longer readable·6MB copy·Clear",
    "no longer readable·6 MB copy·Clear extra",
  ]) expect(compare(text)).toBe(OutcomeKind.Violated);
});
