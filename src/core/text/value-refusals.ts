// NOTE SIS-1819 U3 / KTD3 / ADR-0094:D91 / ADR-0094:D92 (PA-27) — the load-time check of a text form's match values
// against the brief. A `{ quote }` value loads only when it equals, normalized, the WHOLE of one quote in the `reading`
// of at least one clause the rule cites (ADR-0094:D92): never a substring of a quote, never a bare word of the reading,
// and never anything in `complete_meaning`, which carries agent annotations an agent could quote itself from. A clause
// with no `reading` supplies no quote. Every refusal is RULE-scoped, so one bad value leaves its own rule's clauses
// `unverified: contract-invalid` while every sibling is judged (ADR-0094:D60); a contract-scoped refusal here would let
// one value block every row.
import type { Declaration } from "../dvl/operands";
import type { ObligationList } from "../schema/obligations-schema";
import { RefusalScope, type LoadRefusal } from "../validate/refusal";
import { MatchMode } from "./match";
import { isWholeQuote, ValueCode, ValueSourceKind, type Match, type ValueProblem } from "./value-source";

/** A parsed match and where in the rule's body it sits (`outline part "verb"`, `node region > button name`). */
export type LabeledMatch = { readonly where: string; readonly match: Match };

/** A rule-scoped refusal of a value problem the form's parser found, naming the rule and the part. */
export function valueRefusal(rule: Declaration, where: string, p: ValueProblem): LoadRefusal {
  return { scope: RefusalScope.Rule, rule_id: rule.rule_id, code: p.code, message: `rule ${rule.rule_id}: ${where}: ${p.detail}` };
}

/** ADR-0094:D92 — each quoted value must be a whole quote of a cited clause's reading. */
export function matchValueRefusals(rule: Declaration, matches: readonly LabeledMatch[], obligations: ObligationList): readonly LoadRefusal[] {
  const clauses = rule.cites.map((c) => c.id);
  const readings = clauses.flatMap((id) => {
    const reading = obligations.obligations.find((o) => o.source_obligation_id === id)?.reading;
    return reading === undefined ? [] : [reading];
  });
  return matches.flatMap(({ where, match }) => {
    if (match.mode === MatchMode.SomeText || match.value.kind !== ValueSourceKind.Quote) return [];
    const text = match.value.text;
    if (readings.some((r) => isWholeQuote(text, r))) return [];
    return [valueRefusal(rule, where, { code: ValueCode.NotQuoted, detail: `the quote ${JSON.stringify(text)} is not a whole quote in the reading of any clause the rule cites (searched ${clauses.join(", ") || "no clause"}); a clause with no reading supplies no quote (ADR-0094:D92)` })];
  });
}
