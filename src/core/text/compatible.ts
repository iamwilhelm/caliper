import type { ResolvedRule } from "../profile/profile-resolve";
import { OperatorId } from "../enums";
import { MatchMode, numbersIn } from "./match";
import { OutlinePartKind, parseOutline } from "./text-shape";
import { ValueSourceKind } from "./value-source";

// A single piece describes all the text in the region. Several exclusions
// can hold together. Positive words can also coexist with one number check
// when none of the required words contributes digits. Unknown values, mixed
// exclusions and structural outlines keep the ordinary conflict check.
export function complementaryOutlines(rules: readonly ResolvedRule[]): boolean {
  if (rules.length < 2) return false;
  let exclusions = 0;
  let numberChecks = 0;
  let wordHasDigits = false;
  for (const rule of rules) {
    if (rule.operator.id !== OperatorId.ClosedOutline) return false;
    const parsed = parseOutline(rule.expected.outline);
    if (!parsed.ok || parsed.value.body.parts.length !== 1) return false;
    const part = parsed.value.body.parts[0]!;
    if (part.kind !== OutlinePartKind.Piece) return false;
    const match = part.match;
    switch (match.mode) {
      case MatchMode.Lacks:
        exclusions++;
        break;
      case MatchMode.Numbers:
        numberChecks++;
        break;
      case MatchMode.Word:
        if (match.value.kind !== ValueSourceKind.Quote) return false;
        wordHasDigits ||= numbersIn(match.value.text).length > 0;
        break;
      case MatchMode.Exact:
      case MatchMode.SomeText:
        return false;
    }
  }
  if (exclusions) return exclusions === rules.length;
  return numberChecks === 0 || (numberChecks === 1 && !wordHasDigits);
}
