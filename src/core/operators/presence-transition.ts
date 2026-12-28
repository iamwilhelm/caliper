import { UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { Snapshot } from "../schema/snapshot-schema";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";

function count(snapshot: Snapshot, semanticId: string): number | undefined {
  return snapshot.subjects.find((subject) => subject.semantic_id === semanticId)?.resolved_count;
}

export function presenceProblem(rule: ResolvedRule): string | undefined {
  const { before_count, after_count } = rule.expected;
  if (rule.subjects.length !== 1 || [before_count, after_count].some(n => n === undefined || !Number.isSafeInteger(n) || n < 0))
    return "presence-transition needs one subject and non-negative integer before_count/after_count";
  return undefined;
}

/** Proves that a named action changed a bound subject's presence across its captured transition. */
export function evaluatePresenceTransition(
  rule: ResolvedRule,
  before: Snapshot,
  after: Snapshot,
): OperatorOutcome {
  const problem = presenceProblem(rule);
  if (problem !== undefined) return invalid(problem);
  const subject = rule.subjects[0]!.semantic_id;
  const { before_count: beforeCount, after_count: afterCount } = rule.expected;
  const observed = { before_count: count(before, subject), after_count: count(after, subject) };
  if (observed.before_count === undefined || observed.after_count === undefined) {
    const side = observed.before_count === undefined ? "before" : "after";
    return unavailable(UnverifiedReason.SubjectMissing, `"${subject}" has no recorded count ${side} the action`);
  }
  const expected = { before_count: beforeCount, after_count: afterCount };
  const holds =
    observed.before_count === beforeCount && observed.after_count === afterCount;
  return holds
    ? satisfied(expected, observed)
    : violated(
        expected,
        observed,
        `${subject} count changed ${observed.before_count}→${observed.after_count}; expected ${beforeCount}→${afterCount}`,
      );
}
