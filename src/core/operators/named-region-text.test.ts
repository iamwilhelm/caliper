// proves ADR-0094:D3 / ADR-0094:D4 (nonzero bounds ≠ visible text) / SIS-1340:AC2 (named region, not whole-block)
//        R22 / R40 / R42 / AC9 / AC10 (wrong-answer / faithful) / AC13 (absent / hidden / wrong)
// Plausible violators: satisfied by `textContent` of a `hidden` element; searching whole-block text so
// the footer's correct words rescue `absent-answer`; substring match accepting a superset sentence;
// an operator that decides a rule needing occlusion proof from a sampled point.
import { describe, expect, test } from "bun:test";
import { ObservationCapability, UnverifiedReason } from "../enums";
import { ANSWER_TEXT, answerTextRule, element, facts, one, projectedVisibility, resolved, snapshot, subject } from "../test-support";
import { evaluateNamedRegionText } from "./named-region-text";
import { OutcomeKind } from "./outcome";

function textRule(capability = ObservationCapability.VisibleText, expected: Partial<{ text: string; normalize_whitespace: boolean }> = {}) {
  return resolved(
    answerTextRule({
      subjects: [{ semantic_id: "answer", cardinality: one }],
      capability_required: capability,
      expected: { text: ANSWER_TEXT, normalize_whitespace: true, ...expected },
    }),
  );
}
function answer(text_content: string, f: Partial<ReturnType<typeof facts>> = {}, extra: Parameters<typeof snapshot>[0] = {}) {
  return snapshot({
    subjects: [
      subject("answer", [element({ text: { text_content }, facts: facts(f) })]),
      subject("footer", [element({ text: { text_content: ANSWER_TEXT } })]),
    ],
    ...extra,
  });
}

describe("named-region-text — the calibration trio (AC13)", () => {
  test("faithful: the named region holds the expected text and is visible → satisfied", () => {
    expect(evaluateNamedRegionText(textRule(), answer(ANSWER_TEXT)).kind).toBe(OutcomeKind.Satisfied);
  });

  test("wrong-answer → violated with expected and observed text", () => {
    expect(evaluateNamedRegionText(textRule(), answer("The sync service holds the token."))).toMatchObject({
      kind: OutcomeKind.Violated,
      expected: { text: ANSWER_TEXT },
      observed: { text_content: "The sync service holds the token." },
    });
  });

  test("absent-answer → unavailable: subject-missing — the footer's correct words do not rescue it", () => {
    const s = snapshot({ subjects: [subject("answer", []), subject("footer", [element({ text: { text_content: ANSWER_TEXT } })])] });
    expect(evaluateNamedRegionText(textRule(), s)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing });
  });

  test("hidden-answer: correct textContent with css_visible=false and no layout box → violated under visible-text (in the envelope)", () => {
    const out = evaluateNamedRegionText(textRule(), answer(ANSWER_TEXT, { css_visible: false, has_layout_box: false }));
    expect(out.kind).toBe(OutcomeKind.Violated);
    expect(JSON.stringify(out)).toMatch(/css_visible|visible/);
  });

  test("hidden-answer under a PRESENCE-only rule is satisfied — the capability the rule names decides", () => {
    expect(evaluateNamedRegionText(textRule(ObservationCapability.Presence), answer(ANSWER_TEXT, { css_visible: false, has_layout_box: false })).kind).toBe(OutcomeKind.Satisfied);
  });
});

describe("named-region-text — visibility facts, each independently (R22)", () => {
  test("projected visibility only requires the facts used by the requested text capability", () => {
    const snap = answer(ANSWER_TEXT);
    const fields = { css_visible: true, clipped_by_ancestor: false };
    const partial = projectedVisibility(snap, "answer", fields);
    expect(evaluateNamedRegionText(textRule(ObservationCapability.CssVisible), partial).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNamedRegionText(textRule(), projectedVisibility(snap, "answer", { ...fields, occluded_sample: false })).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNamedRegionText(textRule(), projectedVisibility(snap, "answer", { ...fields, occluded_sample: true })).kind).toBe(OutcomeKind.Violated);
    expect(evaluateNamedRegionText(textRule(), partial)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
  });

  test("a zero-size box (has_layout_box=false) with css_visible=true is not visible text", () => {
    expect(evaluateNamedRegionText(textRule(), answer(ANSWER_TEXT, { has_layout_box: false })).kind).toBe(OutcomeKind.Violated);
  });

  test("clipped_by_ancestor=true is not visible text", () => {
    expect(evaluateNamedRegionText(textRule(), answer(ANSWER_TEXT, { clipped_by_ancestor: true })).kind).toBe(OutcomeKind.Violated);
  });

  test("occluded_sample=true is not visible text", () => {
    expect(evaluateNamedRegionText(textRule(), answer(ANSWER_TEXT, { occluded_sample: true })).kind).toBe(OutcomeKind.Violated);
  });

  test("a rule requiring occlusion-proof is unavailable: capability-unsupported when the envelope lacks it — even when the text is right", () => {
    const out = evaluateNamedRegionText(textRule(ObservationCapability.OcclusionProof), answer(ANSWER_TEXT));
    expect(out).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
  });

  test("a rule requiring occlusion-proof is still unavailable when the text is WRONG (no verdict without the capability)", () => {
    const out = evaluateNamedRegionText(textRule(ObservationCapability.OcclusionProof), answer("wrong"));
    expect(out.kind).toBe(OutcomeKind.Unavailable);
  });
});

describe("named-region-text — matching semantics", () => {
  test("whitespace-normalized: collapsed runs and surrounding whitespace are equal", () => {
    expect(evaluateNamedRegionText(textRule(), answer("  The  browser\n holds\tthe token. ")).kind).toBe(OutcomeKind.Satisfied);
  });

  test("exact mode (normalize_whitespace=false) distinguishes the same strings", () => {
    expect(evaluateNamedRegionText(textRule(ObservationCapability.VisibleText, { normalize_whitespace: false }), answer("  The  browser holds the token. ")).kind).toBe(OutcomeKind.Violated);
  });

  test("a superset sentence is not a match (whole-region equality, not substring search)", () => {
    expect(evaluateNamedRegionText(textRule(), answer(`Note: ${ANSWER_TEXT} Really.`)).kind).toBe(OutcomeKind.Violated);
  });

  test("an empty expected text is contract-invalid", () => {
    expect(evaluateNamedRegionText(textRule(ObservationCapability.VisibleText, { text: "" }), answer(ANSWER_TEXT)).kind).toBe(OutcomeKind.Invalid);
  });

  test("two matches for a singular answer region is subject-ambiguous even when both hold the text", () => {
    const s = snapshot({ subjects: [subject("answer", [element({ text: { text_content: ANSWER_TEXT } }), element({ text: { text_content: ANSWER_TEXT } })])] });
    expect(evaluateNamedRegionText(textRule(), s)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectAmbiguous });
  });
});
