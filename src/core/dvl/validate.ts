// NOTE ADR-0094 D2/D3 / R6 / R11 / R13 — validation runs BEFORE any DOM is touched
// (R15). Problems are scoped to the rule that carries them so one bad rule
// terminates as its own `unverified` row while its siblings still evaluate
// (IT4). Conflicts are detected on RESOLVED expectations (a role_ref and the
// literal it resolves to are not a conflict) and apply to all participants.
import { complementaryOutlines } from "../text/compatible";
import { declaredStates, scopeOf } from "../scope/scope";
import { OperatorId, UnverifiedReason } from "../enums";
import { canonicalJson } from "../identity";
import { CUSTOM_PROPERTY, customPropertyMap, customPropertyProblem } from "../operators/computed-style";
import { OPERATIONS, operandProblem, lookupOperator, type RuleFormDefinition } from "../operators/registry";
import { resolveExpected, type ResolvedRule } from "../profile/profile-resolve";
import type { ClaimSpec } from "./operands";
import type { Profile } from "../schema/profile-schema";

export type ContractProblem =
  | { readonly kind: UnverifiedReason.ConflictingExpectations; readonly rule_ids: readonly string[]; readonly key: string; readonly message: string }
  | { readonly kind: UnverifiedReason.UnknownOperator; readonly rule_id: string; readonly id: string; readonly version: string }
  | { readonly kind: UnverifiedReason.ContractInvalid; readonly rule_id?: string; readonly role?: string; readonly message: string };

/** One (subject, property, applicability) key two rules must not disagree on, and what they are compared on under it. */
type ConflictPair = { readonly key: string; readonly comparable: string };

/** What two rules under one key are compared on: the expectation without its measurement name, `value` optionally narrowed. */
function comparable(rule: ResolvedRule, value: unknown = rule.expected.value): string {
  const { measurement: _m, ...rest } = rule.expected;
  return canonicalJson(value === rule.expected.value ? rest : { ...rest, value });
}

/**
 * The keys a rule claims. NOTE SIS-1769 KTD11 / ADR-0094:D17, D2 — a computed-style rule's
 * `custom_property` map claims one key PER NAME, compared on that name's expectation: two rules reading
 * `--a` and `--b` on one subject do not disagree, while `{--a, --b}` and `{--b}` are compared on `--b`.
 * The rule's other keys keep today's key and comparison; a rule without `custom_property` yields
 * exactly today's single pair.
 */
function conflictKeys(rule: ResolvedRule): ConflictPair[] {
  const subjects = rule.subjects
    .map((s) => s.semantic_id)
    .sort()
    .join("|");
  // NOTE SIS-1817 KTD5 — a scoped rule is judged per scope element and an unscoped one over the whole capture, so the
  // two never state conflicting expectations; the scope joins the key only when it is written, so every legacy key is
  // unchanged.
  const { fixture_id, consumer, transition } = rule.applicability;
  const states = transition ? undefined : declaredStates(rule);
  const scope = scopeOf(rule.applicability);
  const app = canonicalJson({
    fixture_id,
    consumer,
    transition,
    scope: { ...scope, layouts: [...scope.layouts].sort() },
    states: states && states !== "all" ? [...states].sort() : states,
    within: rule.for_each?.subject,
  });
  switch (rule.operator.id) {
    case OperatorId.NumericRange:
      return [{ key: `${rule.operator.id}:${String(rule.expected.measurement)}:${subjects}:${app}`, comparable: comparable(rule) }];
    case OperatorId.ComputedStyle: {
      const value = rule.expected.value;
      const bag = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
      if (bag === undefined || !(CUSTOM_PROPERTY in bag)) {
        const props = bag !== undefined ? Object.keys(bag).sort().join(",") : "";
        return [{ key: `${rule.operator.id}:${props}:${subjects}:${app}`, comparable: comparable(rule) }];
      }
      // A malformed map is this rule's own contract defect (the operator rejects it, KTD6): it claims no
      // key, so it cannot drag a valid sibling into a conflict.
      const { [CUSTOM_PROPERTY]: raw, ...others } = bag;
      const pairs: ConflictPair[] = [];
      if (Object.keys(others).length > 0)
        pairs.push({ key: `${rule.operator.id}:${Object.keys(others).sort().join(",")}:${subjects}:${app}`, comparable: comparable(rule, others) });
      const map = customPropertyMap(bag);
      if (map === undefined || customPropertyProblem(raw) !== undefined) return pairs;
      for (const [name, want] of Object.entries(map)) {
        pairs.push({ key: `${rule.operator.id}:custom_property:${name}:${subjects}:${app}`, comparable: canonicalJson(want) });
      }
      return pairs;
    }
    case OperatorId.ElementState: {
      const keys = Object.keys(rule.expected);
      return keys.length === 1 ? [{ key: `${rule.operator.id}:${keys[0]}:${subjects}:${app}`, comparable: comparable(rule) }] : [];
    }
    case OperatorId.NamedRegionText:
      return [{ key: `${rule.operator.id}:text:${subjects}:${app}`, comparable: comparable(rule) }];
    case OperatorId.SpatialRelation:
      return [{ key: `${rule.operator.id}:${JSON.stringify(rule.expected.relation)}:${app}`, comparable: comparable(rule) }];
    case OperatorId.StableGeometry:
      return [
        { key: `${rule.operator.id}:${[...(rule.expected.stable_fields ?? [])].sort().join(",")}:${subjects}:${app}`, comparable: comparable(rule) },
      ];
    // NOTE SIS-1819 plan-0652 U1 — a text-form rule writes `subjects: []`, so its key names the region its body is
    // OF: two instances stating different outlines (or equalities, or accessibility outlines) of one region for one
    // clause conflict, while an outline and an equality of the same region are different claims and do not. The
    // clause joins the key because a region's text is what each clause quotes of it: two clauses may each list the
    // parts they name, and a refused sibling on another clause must not drag a valid outline into a conflict.
    case OperatorId.ClosedOutline:
      return [
        {
          key: `${rule.operator.id}:outline:${String(rule.expected.outline?.["of"])}:${rule.source_obligation_id ?? ""}:${app}`,
          comparable: comparable(rule),
        },
      ];
    case OperatorId.RegionEquality:
      return [
        {
          key: `${rule.operator.id}:equality:${String(rule.expected.equality?.["of"])}:${rule.source_obligation_id ?? ""}:${app}`,
          comparable: comparable(rule),
        },
      ];
    case OperatorId.AccessibilityOutline:
      return [
        {
          key: `${rule.operator.id}:aria_outline:${String(rule.expected.aria_outline?.["of"])}:${rule.source_obligation_id ?? ""}:${app}`,
          comparable: comparable(rule),
        },
      ];
    default:
      return [];
  }
}

export function validateClaim(
  rule: ClaimSpec,
  profile: Profile,
  forms: readonly RuleFormDefinition[],
): { problems: ContractProblem[]; resolved?: ResolvedRule } {
  const problems: ContractProblem[] = [];
  const op = lookupOperator(rule.operator, forms);
  if (!op.ok) problems.push({ kind: UnverifiedReason.UnknownOperator, rule_id: rule.rule_id, id: rule.operator.id, version: rule.operator.version });
  // A subject ID selects one cardinality within this claim. Sharing the DOM
  // read cannot make a second declaration of that ID an independent witness.
  const subjects = new Set<string>();
  for (const { semantic_id } of rule.subjects) {
    if (subjects.has(semantic_id)) {
      problems.push({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, message: `duplicate subject "${semantic_id}"` });
      break;
    }
    subjects.add(semantic_id);
  }
  const resolved = resolveExpected(rule, profile);
  if (!resolved.ok) {
    problems.push({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, role: resolved.error.role, message: resolved.error.message });
    return { problems };
  }
  const e = resolved.value.expected;
  if (e.tolerance !== undefined && !(e.tolerance >= 0)) {
    problems.push({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, message: "tolerance must be non-negative" });
  }
  // SIS-1815 / ADR-0094:D47 — an out-of-range rotation expectation terminates its own rule here, before
  // conflict detection, so a valid sibling rotation rule on the same subject still evaluates.
  const detail = operandProblem(resolved.value);
  if (detail !== undefined) problems.push({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, message: detail });
  if (Object.hasOwn(OPERATIONS, rule.operator.id) && OPERATIONS[rule.operator.id as OperatorId].geometry) {
    if (e.coordinate_frame === undefined)
      problems.push({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, message: "geometry rules must name a coordinate_frame" });
    if (e.tolerance === undefined)
      problems.push({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, message: "geometry rules must state a tolerance (exact = 0)" });
  }
  return { problems, resolved: resolved.value };
}

export function conflicts(resolvedRules: readonly ResolvedRule[]): ContractProblem[] {
  const problems: ContractProblem[] = [];
  const byKey = new Map<string, { readonly rule: ResolvedRule; readonly comparable: string }[]>();
  for (const rule of resolvedRules) {
    for (const pair of conflictKeys(rule)) {
      const claims = byKey.get(pair.key) ?? [];
      claims.push({ rule, comparable: pair.comparable });
      byKey.set(pair.key, claims);
    }
  }
  for (const [key, claims] of byKey) {
    const distinct = new Map(claims.map((c) => [c.comparable, c.rule]));
    if (distinct.size <= 1) continue;
    if (complementaryOutlines([...distinct.values()])) continue;
    if (distinct.size === 2 && complementary([...distinct.values()])) continue;
    const ids = [...new Set(claims.map((c) => c.rule.rule_id))];
    problems.push({
      kind: UnverifiedReason.ConflictingExpectations,
      rule_ids: ids,
      key,
      message: `rules ${ids.join(", ")} bind the same subject/property/applicability to incompatible expectations`,
    });
  }
  return problems;
}

// A bound on a single numeric style can use the same interval check as
// rendered geometry. A style bag constraining multiple properties still
// needs an exact match. A custom property can only hold text or a text set.
function interval(rule: ResolvedRule): ResolvedRule["expected"] | undefined {
  const expected = rule.expected;
  if (rule.operator.id === OperatorId.NumericRange) return expected;
  if (rule.operator.id !== OperatorId.ComputedStyle) return;
  const bag = expected.value;
  if (!bag || typeof bag !== "object" || Array.isArray(bag) || Object.keys(bag).length !== 1 || CUSTOM_PROPERTY in bag) return;
  const bound: unknown = Object.values(bag)[0];
  if (!bound || typeof bound !== "object" || Object.keys(bound).length !== 1) return;
  if ("min" in bound && typeof bound.min === "number") return { min: bound.min, tolerance: expected.tolerance ?? 0 };
  if ("max" in bound && typeof bound.max === "number") return { max: bound.max, tolerance: expected.tolerance ?? 0 };
}

// Two independent, opposing limits may delimit an interval. A second,
// different definition of the same bound is still a conflict.
function complementary(rules: ResolvedRule[]) {
  const bounds = rules.map(interval);
  const low = bounds.find(b => b && b.max === undefined);
  const high = bounds.find(b => b && b.min === undefined);
  if (typeof low?.min !== "number" || typeof high?.max !== "number") return false;
  const a = low.min - (low.tolerance ?? 0);
  const b = high.max + (high.tolerance ?? 0);
  return a < b || (a === b && !low.min_exclusive && !high.max_exclusive);
}
