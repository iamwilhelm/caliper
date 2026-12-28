import { CardinalityKind, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Snapshot } from "../schema/snapshot-schema";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { resolveSoleSubject } from "./subjects";

export function attributeProblem(rule: ResolvedRule): string | undefined {
  // There is no cross-action pairing for multiple matches. Comparing the
  // first elements would let a change to any other element pass unnoticed.
  const card = rule.subjects[0]?.cardinality;
  const singular = card?.kind === CardinalityKind.One || (card?.kind === CardinalityKind.Exactly && card.n === 1);
  if (rule.subjects.length !== 1 || !singular)
    return "attribute-transition requires exactly one element on each side";
  const { attribute_name: name, attribute_change: change } = rule.expected;
  if (!rule.applicability.transition || typeof name !== "string" || !name.trim() || (change !== "changed" && change !== "unchanged"))
    return "attribute-transition needs a transition, attribute_name and attribute_change changed|unchanged";
  return undefined;
}

export function evaluateAttributeTransition(
  rule: ResolvedRule,
  before: Snapshot,
  after: Snapshot,
): OperatorOutcome {
  const problem = attributeProblem(rule);
  if (problem) return invalid(problem);
  const name = rule.expected.attribute_name!;
  const change = rule.expected.attribute_change;
  const b = resolveSoleSubject(rule, before, "attribute-transition before");
  if (!b.ok) return b.error;
  const a = resolveSoleSubject(rule, after, "attribute-transition after");
  if (!a.ok) return a.error;
  // Legal attribute names can shadow Object.prototype, even when the
  // corresponding DOM attribute is absent from one or both captures.
  const read = (attrs?: Readonly<Record<string, string>>) =>
    attrs && Object.hasOwn(attrs, name) ? attrs[name] : undefined;
  const bv = read(b.value.elements[0]?.attributes);
  const av = read(a.value.elements[0]?.attributes);
  if (typeof bv !== "string" || typeof av !== "string")
    return unavailable(
      UnverifiedReason.SubjectMissing,
      `attribute ${name} is absent before or after`,
    );
  const holds = change === "changed" ? bv !== av : bv === av;
  const expected = { attribute_name: name, attribute_change: change };
  const observed = { before: bv, after: av };
  return holds
    ? satisfied(expected, observed)
    : violated(expected, observed, `${name} was ${bv === av ? "unchanged" : "changed"}`);
}
