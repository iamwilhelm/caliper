// NOTE ADR-0094 D3/D4 — named-region-text@1: the contract text is present in the
// NAMED subject (never searched across the block, R40 — the footer's correct words
// cannot rescue an absent answer) under the observation capability the rule
// requires. `textContent` alone is never "visible text": a `visible-text` rule
// reads the collector's independent facts (R22), and a rule that needs a
// guarantee outside the snapshot's envelope is `unavailable` — no verdict
// either way, even when the text is wrong.
import { ObservationCapability, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Facts, Snapshot } from "../schema/snapshot-schema";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { resolveSoleSubject } from "./subjects";

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Which facts must hold for the element's text to count under a required capability. */
function requiredFacts(cap: ObservationCapability): readonly (keyof Facts)[] {
  switch (cap) {
    case ObservationCapability.Presence:
      return ["present"];
    case ObservationCapability.LayoutBox:
      return ["present", "has_layout_box"];
    case ObservationCapability.CssVisible:
      return ["present", "has_layout_box", "css_visible"];
    case ObservationCapability.VisibleText:
    case ObservationCapability.ClippingSimple:
    case ObservationCapability.OcclusionSample:
    case ObservationCapability.OcclusionProof:
      return ["present", "has_layout_box", "css_visible", "clipped_by_ancestor", "occluded_sample"];
  }
}

/** Only a recorded violation can excuse a marked text part from an outline. */
export function textVisibilityIssue(facts: Facts, cap: ObservationCapability, label: string, expected: unknown, observed: unknown = { facts }): OperatorOutcome | undefined {
  const failed: string[] = [];
  for (const key of requiredFacts(cap)) {
    const value = facts[key];
    if (value === undefined) return unavailable(UnverifiedReason.CapabilityUnsupported, `${label} has no recorded ${key} for ${cap}`);
    // clipped/occluded are NEGATIVE facts: visibility requires them false.
    const required = key !== "clipped_by_ancestor" && key !== "occluded_sample";
    if (value !== required) failed.push(`${key}=${value}`);
  }
  if (failed.length) return violated(expected, observed, `${label} fails ${cap}: ${failed.join(", ")}`);
}

export function evaluateNamedRegionText(rule: ResolvedRule, snapshot: Snapshot): OperatorOutcome {
  const e = rule.expected;
  if (typeof e.text !== "string" || e.text.trim() === "") return invalid("named-region-text needs a non-empty expected text");
  const normalize = e.normalize_whitespace !== false;
  const cap = rule.capability_required;
  if (!snapshot.capability_envelope.includes(cap)) {
    return unavailable(UnverifiedReason.CapabilityUnsupported, `rule requires ${cap}; the collector's envelope (${snapshot.capability_envelope_ref}) does not establish it`);
  }
  const resolved = resolveSoleSubject(rule, snapshot, "named-region-text");
  if (!resolved.ok) return resolved.error;
  const el = resolved.value.elements[0];
  if (el === undefined || resolved.value.elements.length !== 1) return unavailable(UnverifiedReason.SubjectAmbiguous, `"${resolved.value.subject.semantic_id}" must resolve to one region`);

  const expected = { text: e.text, normalize_whitespace: normalize, capability: cap };
  const observedText = el.text.text_content;
  if (observedText === undefined) return unavailable(UnverifiedReason.CapabilityUnsupported, "region text was not recorded");
  const observed = { text_content: observedText, facts: el.facts };
  const visibility = textVisibilityIssue(el.facts, cap, `region "${resolved.value.subject.semantic_id}"`, expected, observed);
  if (visibility) return visibility;
  const same = normalize ? normalizeWhitespace(observedText) === normalizeWhitespace(e.text) : observedText === e.text;
  return same ? satisfied(expected, observed) : violated(expected, observed, `region "${resolved.value.subject.semantic_id}" text differs from the contract`);
}
