// NOTE ADR-0094 D3/D5 — an operator returns exactly one of four outcomes and never
// a default value. `Unavailable` (with a typed UnverifiedReason) is how a missing,
// ambiguous, non-finite, or capability-insufficient observation refuses to become
// a verdict (IT2: "missing observation → numeric zero" has no code path here).
// `Invalid` is the operator's own contract check: an ill-shaped expectation is a
// contract defect, not a design fact.
import type { UnverifiedReason } from "../enums";

export enum OutcomeKind {
  Satisfied = "satisfied",
  Violated = "violated",
  Unavailable = "unavailable",
  Invalid = "invalid",
}

export type OperatorOutcome =
  // NOTE SIS-1817 KTD11 / ADR-0094:D79 — `uncounted` names the claims that had nothing to judge in this observation.
  // The evaluator intersects it across every scope element and capture an instance judged; a claim counted nowhere
  // makes a passing instance `unverified: subject-missing`. Generic and optional: no earlier operator sets it.
  | { readonly kind: OutcomeKind.Satisfied; readonly expected: unknown; readonly observed: unknown; readonly uncounted?: readonly string[] }
  // NOTE SIS-1820 KTD7 / ADR-0094:D111 — `failed_claims` names the claims this violation failed, as structured data the
  // edit check reads instead of parsing `detail`. Set by the operators with several claims (line, closed outline,
  // accessibility outline); absent means the rule's one claim (ADR-0094:D110). It never changes the verdict.
  | { readonly kind: OutcomeKind.Violated; readonly expected: unknown; readonly observed: unknown; readonly detail?: string; readonly failed_claims?: readonly string[] }
  | { readonly kind: OutcomeKind.Unavailable; readonly reason: UnverifiedReason; readonly detail: string }
  | { readonly kind: OutcomeKind.Invalid; readonly detail: string };

export const satisfied = (expected: unknown, observed: unknown): OperatorOutcome => ({ kind: OutcomeKind.Satisfied, expected, observed });
export const violated = (expected: unknown, observed: unknown, detail?: string, failedClaims?: readonly string[]): OperatorOutcome => ({
  kind: OutcomeKind.Violated,
  expected,
  observed,
  ...(detail === undefined ? {} : { detail }),
  ...(failedClaims === undefined ? {} : { failed_claims: failedClaims }),
});

/**
 * The union of several violations' `failed_claims`, first-seen order (KTD7: a `for_each` merge or several captures
 * name every claim any failing element or capture failed, never only the first's). Undefined when none names any,
 * so a one-claim rule's merged violation stays exactly the shape it always had.
 */
export function unionFailedClaims(lists: readonly (readonly string[] | undefined)[]): readonly string[] | undefined {
  if (lists.every((l) => l === undefined)) return undefined;
  return [...new Set(lists.flatMap((l) => l ?? []))];
}
export const unavailable = (reason: UnverifiedReason, detail: string): OperatorOutcome => ({ kind: OutcomeKind.Unavailable, reason, detail });
export const invalid = (detail: string): OperatorOutcome => ({ kind: OutcomeKind.Invalid, detail });
