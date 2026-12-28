import { CardinalityKind, ObservationCapability, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Snapshot } from "../schema/snapshot-schema";
import { textVisibilityIssue } from "./named-region-text";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { resolveSoleSubject } from "./subjects";

const { CssVisible, LayoutBox, VisibleText, ClippingSimple, OcclusionSample } = ObservationCapability;
export const elementStateKeys = ["visible", "actionable", "sequence"] as const;
type Predicate = (typeof elementStateKeys)[number];

export function elementStateCapability(key: Predicate) {
  return key === "sequence" ? VisibleText : key === "actionable" ? OcclusionSample : CssVisible;
}

export function elementStateRequirements({ expected }: ResolvedRule) {
  const required = [LayoutBox, CssVisible];
  if (expected.sequence) required.push(VisibleText, ClippingSimple, OcclusionSample);
  if (expected.actionable !== undefined) required.push(OcclusionSample);
  return required;
}

export function elementStateProblem({ subjects, expected }: ResolvedRule): string | undefined {
  if (subjects.length !== 1 || subjects[0]!.cardinality.kind === CardinalityKind.Absent)
    return "element-state needs one subject with a positive cardinality";
  if (elementStateKeys.filter(key => expected[key] !== undefined).length !== 1)
    return "element-state expects exactly one of visible, actionable or sequence";
  if (expected.sequence && (!expected.sequence.length || expected.sequence.some(part => !part.trim())))
    return "sequence needs one or more non-empty text fragments";
}

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

// Consume the region once. Only space between authored fragments is optional.
// In particular, repeated separators need distinct occurrences.
function matchesSequence(text: string, parts: readonly string[]) {
  const actual = normalize(text);
  let start = 0;
  for (const part of parts) {
    const fragment = normalize(part);
    if (actual[start] === " ") start++;
    if (!actual.startsWith(fragment, start)) return false;
    start += fragment.length;
  }
  return start === actual.length;
}

export function evaluateElementState(rule: ResolvedRule, snapshot: Snapshot): OperatorOutcome {
  const problem = elementStateProblem(rule);
  if (problem) return invalid(problem);
  const resolved = resolveSoleSubject(rule, snapshot, "element-state");
  if (!resolved.ok) return resolved.error;
  const { expected } = rule;
  const observed = [];
  for (const [index, el] of resolved.value.elements.entries()) {
    const label = `"${resolved.value.subject.semantic_id}"[${index}]`;
    const { present, has_layout_box, css_visible } = el.facts;
    if (!present) return unavailable(UnverifiedReason.SubjectMissing, label + " is missing");
    if (css_visible === undefined) return unavailable(UnverifiedReason.CapabilityUnsupported, label + " has no CSS visibility observation");
    const visible = has_layout_box && css_visible;
    if (expected.sequence) {
      const text = el.text.visible_sequence;
      if (text === undefined) return unavailable(UnverifiedReason.CapabilityUnsupported, label + " has no visible sequence observation");
      const evidence = { facts: el.facts, visible_sequence: text };
      const issue = textVisibilityIssue(el.facts, VisibleText, label, expected, evidence);
      if (issue) return issue;
      if (!matchesSequence(text, expected.sequence)) return violated(expected, evidence, label + " has different visible contents");
      observed.push(evidence);
    } else if (expected.actionable !== undefined) {
      if (!el.activation) return unavailable(UnverifiedReason.CapabilityUnsupported, label + " has no activation observation");
      const { disabled, inert, aria_disabled, center_hit } = el.activation;
      const actionable = visible && !disabled && !inert && !aria_disabled && center_hit;
      const evidence = { actionable, visible, ...el.activation };
      if (actionable !== expected.actionable) return violated(expected, evidence, label + " actionable=" + actionable);
      observed.push(evidence);
    } else {
      const evidence = { visible, has_layout_box, css_visible };
      if (visible !== expected.visible) return violated(expected, evidence, label + " visible=" + visible);
      observed.push(evidence);
    }
  }
  return satisfied(expected, observed);
}
