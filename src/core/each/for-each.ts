// NOTE SIS-1817 KTD5 / KTD6 / KTD7 / ADR-0094:D75 / ADR-0094:D76 / ADR-0094:D83 — ONE scoped projection judges every
// rule form once per scope element, and the operators do not change. For a capture it returns either a capture-level
// outcome (membership not recorded, zero scope elements, a count other than the rule's, a nested scope element) or
// one scoped observation per scope element: the scope subject holds only that element, and every other subject holds
// only the elements whose recorded membership lists it, with `resolved_count` set to match. A subject's cardinality
// then applies inside each scope element, because `resolveElements` reads the scoped count. The per-element outcomes
// fold as D75 says: any failing element fails, else any unjudged one leaves the capture unjudged, else it holds, and
// a failure names every failing element (by key when the scope is keyed, else by 1-based position in document
// order), so a gap is never folded into a pass (ADR-0094:D5).
import { CardinalityKind, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import { ruleRecordReads, ruleSubjectsOf, type OperatorObservation, type RecordValues, type RuleFormDefinition, type ScopePresence } from "../operators/registry";
import { invalid, OutcomeKind, satisfied, unavailable, unionFailedClaims, violated, type OperatorOutcome } from "../operators/outcome";
import { err, ok, type Result } from "../result";
import type { Binding, SubjectKey } from "../schema/binding-schema";
import type { ClaimSpec, RuleSubject } from "../dvl/operands";
import type { ObservedElement, Snapshot } from "../schema/snapshot-schema";
import { elementKeyOf, matchKeys, MatchKind, readPath, recordsFor, type FixtureTables } from "./keys";

/**
 * What the projection needs beyond the rule and the capture: the binding (is the scope keyed?), the form set (which
 * subjects and record paths a form reads) and the fixture records a record read resolves against (KTD8).
 */
export type ScopeContext = { readonly binding: Binding; readonly forms: readonly RuleFormDefinition[]; readonly fixture_tables?: FixtureTables };

export enum ScopedKind {
  /** The capture is decided before any scope element is judged. */
  Capture = "capture",
  /** One judgement per scope element (or per before/after pair). */
  Elements = "elements",
}

export enum ScopeElementKind {
  /** The operator judges this scoped observation. */
  Observe = "observe",
  /** The element's outcome is already known (an unpaired key), and the operator is not called. */
  Decided = "decided",
}

export type ScopeElementJudgement =
  | { readonly kind: ScopeElementKind.Observe; readonly name: string; readonly observation: OperatorObservation }
  | { readonly kind: ScopeElementKind.Decided; readonly name: string; readonly outcome: OperatorOutcome };

export type ScopedObservations =
  | { readonly kind: ScopedKind.Capture; readonly outcome: OperatorOutcome }
  | { readonly kind: ScopedKind.Elements; readonly elements: readonly [ScopeElementJudgement, ...ScopeElementJudgement[]] };

/**
 * The subjects a rule's generic checks read (binding, counts, judged zero): its form's subjects plus its scope
 * subject, which D61's counts report as the number of scope elements judged (ADR-0094:D75).
 */
export function countedSubjectsOf(rule: ClaimSpec, forms: readonly RuleFormDefinition[]): readonly RuleSubject[] {
  const own = ruleSubjectsOf(rule, forms);
  const scope = rule.for_each?.subject;
  if (scope === undefined || own.some((s) => s.semantic_id === scope)) return own;
  return [...own, { semantic_id: scope, cardinality: { kind: CardinalityKind.AtLeastOne } }];
}

/** The scope's elements in one capture, checked for recorded membership and nesting; a failure decides the capture. */
type ScopeSide = { readonly snapshot: Snapshot; readonly elements: readonly ObservedElement[] };

function sideOf(snapshot: Snapshot, scopeId: string, subjectIds: ReadonlySet<string>, count: number): Result<ScopeSide, OperatorOutcome> {
  const scope = snapshot.subjects.find((s) => s.semantic_id === scopeId);
  if (scope === undefined) return err(unavailable(UnverifiedReason.SubjectMissing, `scope subject "${scopeId}" is not in the snapshot`));
  if (scope.elements.length !== scope.resolved_count) return err(unavailable(UnverifiedReason.SubjectMissing, `scope "${scopeId}" reports ${scope.resolved_count} matches but carries ${scope.elements.length} element payloads (incomplete observation)`));
  // D61's reason for a zero: a capture with no scope element is never a vacuous pass.
  if (scope.elements.length === 0) return err(unavailable(UnverifiedReason.SubjectMissing, `scope "${scopeId}" resolved 0 elements in this capture; a judged set of zero is never a pass (ADR-0094:D61)`));
  const checked = snapshot.subjects.filter((s) => s.semantic_id === scopeId || subjectIds.has(s.semantic_id));
  const incomplete = checked.filter((s) => s.elements.length !== s.resolved_count).map((s) => s.semantic_id);
  if (incomplete.length > 0) return err(unavailable(UnverifiedReason.SubjectMissing, `subject(s) ${incomplete.join(", ")} carry fewer element payloads than matches (incomplete observation)`));
  // KTD4 — a snapshot that recorded no membership (an older collector, or a run whose rules named no scope) is not
  // recorded; reading it as "every element is in every scope element" would judge what was never seen.
  const unrecorded = checked.filter((s) => s.elements.some((e) => e.scopes?.[scopeId] === undefined)).map((s) => s.semantic_id);
  if (unrecorded.length > 0) return err(unavailable(UnverifiedReason.SubjectMissing, `the snapshot records no membership in scope "${scopeId}" for ${unrecorded.join(", ")} (collector "5" records it for the scopes a run's rules name)`));
  // ADR-0094:D76 — the count is checked in every capture, before any scope element is judged.
  if (scope.elements.length !== count) return err(violated({ scope: scopeId, count }, { scope: scopeId, count: scope.elements.length }, `scope "${scopeId}" holds ${scope.elements.length} elements in this capture; the rule names count ${count} (ADR-0094:D76)`));
  // A scope element lists itself; any other index means it sits inside another element of its own scope.
  const nested = scope.elements.flatMap((e, i) => ((e.scopes?.[scopeId] ?? []).some((j) => j !== i) ? [i + 1] : []));
  if (nested.length > 0) return err(unavailable(UnverifiedReason.SubjectAmbiguous, `scope "${scopeId}" element(s) #${nested.join(", #")} sit inside another element of the same scope; nested scopes are not ruled (ADR-0094:D75)`));
  return ok({ snapshot, elements: scope.elements });
}

/** The capture as scope element `i` sees it: that element alone, and only what its recorded membership contains. */
function project(snapshot: Snapshot, scopeId: string, i: number): Snapshot {
  return {
    ...snapshot,
    subjects: snapshot.subjects.map((sub) => {
      const elements = sub.semantic_id === scopeId ? sub.elements.slice(i, i + 1) : sub.elements.filter((e) => e.scopes?.[scopeId]?.includes(i) === true);
      return { ...sub, resolved_count: elements.length, elements };
    }),
  };
}

/**
 * SIS-1817 U6 / ADR-0094:D76 — per rule subject, how many scope elements of this capture hold at least one of its
 * elements. A line part marked "where it shows" names this number, and its scoped observation (one scope element)
 * cannot count it, so the projection does, once per capture, and hands it to every scope element.
 */
function presenceOf(side: ScopeSide, scopeId: string, subjectIds: ReadonlySet<string>): ScopePresence {
  return Object.fromEntries(
    side.snapshot.subjects
      .filter((s) => subjectIds.has(s.semantic_id) && s.semantic_id !== scopeId)
      .map((s) => [s.semantic_id, side.elements.filter((_, i) => s.elements.some((e) => e.scopes?.[scopeId]?.includes(i) === true)).length]),
  );
}

/** How a failure names a scope element: by its key when the scope is keyed and it has one, else by 1-based position. */
function nameOf(scopeId: string, el: ObservedElement, i: number, keyed: boolean): string {
  const key = keyed ? elementKeyOf(el) : undefined;
  return key !== undefined ? `${scopeId} "${key}"` : `${scopeId} #${i + 1}`;
}

function nonEmpty<T>(items: readonly T[]): readonly [T, ...T[]] | undefined {
  const [head, ...rest] = items;
  return head === undefined ? undefined : [head, ...rest];
}

/** How an unpaired element's detail names the two captures: "before"/"after" for a transition, the two states for same-as. */
type PairLabels = { readonly first: string; readonly second: string };

/**
 * ADR-0094:D83 (transitions) / ADR-0094:D117 (same-as) — each element of the first capture is paired with the second
 * capture's element of the same key when the scope is keyed, else with the element at its position. A key on one side
 * only leaves that pair `subject-missing`; a key two elements of either side share leaves it `subject-ambiguous`.
 * `observe` builds the judgement of one pair (first index i, second index j), so each form decides which side its
 * record reads and presence come from.
 */
function pairs(first: ScopeSide, second: ScopeSide, scopeId: string, keyed: boolean, labels: PairLabels, observe: (name: string, i: number, j: number) => ScopeElementJudgement): readonly ScopeElementJudgement[] {
  if (!keyed) return first.elements.map((el, i) => observe(nameOf(scopeId, el, i, false), i, i));
  const positions = (side: ScopeSide): Map<string, number[]> => {
    const out = new Map<string, number[]>();
    side.elements.forEach((el, i) => {
      const key = elementKeyOf(el);
      if (key !== undefined) out.set(key, [...(out.get(key) ?? []), i]);
    });
    return out;
  };
  const was = positions(first);
  const is = positions(second);
  const decided = (name: string, reason: UnverifiedReason, detail: string): ScopeElementJudgement => ({ kind: ScopeElementKind.Decided, name, outcome: unavailable(reason, `${name}: ${detail}`) });
  const judged = first.elements.map((el, i): ScopeElementJudgement => {
    const name = nameOf(scopeId, el, i, true);
    const key = elementKeyOf(el);
    if (key === undefined) return decided(name, UnverifiedReason.SubjectMissing, `carries no key in the ${labels.first} capture, so it pairs with no ${labels.second} element`);
    const there = is.get(key) ?? [];
    if ((was.get(key) ?? []).length > 1 || there.length > 1) return decided(name, UnverifiedReason.SubjectAmbiguous, `key "${key}" is shared by two elements of one capture (ADR-0094:D83)`);
    const j = there[0];
    if (j === undefined) return decided(name, UnverifiedReason.SubjectMissing, `key "${key}" is absent from the ${labels.second} capture (ADR-0094:D83)`);
    return observe(name, i, j);
  });
  const arrived = second.elements.flatMap((el, j): ScopeElementJudgement[] => {
    const key = elementKeyOf(el);
    if (key !== undefined && was.has(key)) return [];
    const name = nameOf(scopeId, el, j, true);
    return [decided(name, UnverifiedReason.SubjectMissing, key === undefined ? `carries no key in the ${labels.second} capture, so it pairs with no ${labels.first} element` : `key "${key}" is absent from the ${labels.first} capture (ADR-0094:D83)`)];
  });
  return [...judged, ...arrived];
}

/** A pair's judgement: decided by its failed record read, else the operator observes `build`'s projection. */
function observeWith(read: RecordRead | undefined, name: string, presence: ScopePresence, build: (extra: { readonly scope_presence: ScopePresence; readonly record_values?: RecordValues }) => OperatorObservation): ScopeElementJudgement {
  if (read !== undefined && !read.ok) return { kind: ScopeElementKind.Decided, name, outcome: read.outcome };
  return { kind: ScopeElementKind.Observe, name, observation: build({ scope_presence: presence, ...(read === undefined ? {} : { record_values: read.values }) }) };
}

/**
 * NOTE SIS-1817 KTD9 / ADR-0094:D82 — the values a form reads from each scope element's OWN record, resolved here so
 * the operator never sees a record it was not matched with. An element with no record, or whose key matches none, is
 * `subject-missing`; a key shared by two elements or two records is `subject-ambiguous`; a path that does not resolve
 * is `subject-missing`. Each is that element's outcome, and the operator is not called for it.
 */
type RecordRead = { readonly ok: true; readonly values: RecordValues } | { readonly ok: false; readonly outcome: OperatorOutcome };

function recordReadsOf(side: ScopeSide, scopeId: string, key: SubjectKey, paths: readonly (readonly string[])[], tables: FixtureTables | undefined): readonly RecordRead[] {
  const matching = matchKeys(scopeId, side.elements, recordsFor(tables, side.snapshot.manifest_ref.fixture_id, key), key);
  return matching.matches.map((m): RecordRead => {
    switch (m.kind) {
      case MatchKind.Missing:
        return { ok: false, outcome: unavailable(UnverifiedReason.SubjectMissing, `its record cannot be read: ${m.detail} (ADR-0094:D82)`) };
      case MatchKind.Ambiguous:
        return { ok: false, outcome: unavailable(UnverifiedReason.SubjectAmbiguous, `its record cannot be read: ${m.detail} (ADR-0094:D82)`) };
      case MatchKind.Matched: {
        const values: Record<string, unknown> = {};
        for (const path of paths) {
          const read = readPath(m.record, path);
          if (!read.ok) return { ok: false, outcome: unavailable(UnverifiedReason.SubjectMissing, `the record path ${path.join(".")} does not resolve in key "${m.key}"'s record: ${read.error.detail} (ADR-0094:D82)`) };
          values[path.join(".")] = read.value;
        }
        return { ok: true, values };
      }
    }
  });
}

/** The scoped observations of one capture (or before/after pair) for a `for_each` rule, or the capture's own outcome. */
export function scopedObservations(rule: ResolvedRule, observation: OperatorObservation, ctx: ScopeContext): ScopedObservations {
  const each = rule.for_each;
  if (each === undefined) return { kind: ScopedKind.Elements, elements: [{ kind: ScopeElementKind.Observe, name: "", observation }] };
  const count = each.count;
  // The load hook refuses these; a direct caller that skipped it still gets a contract defect, never a judgement.
  if (count === undefined || !Number.isInteger(count) || count <= 0) return { kind: ScopedKind.Capture, outcome: invalid(`rule ${rule.rule_id}: for_each.count must be a positive integer (ADR-0094:D76)`) };
  const scopeId = each.subject;
  const key = ctx.binding.subjects.find((s) => s.semantic_id === scopeId)?.key;
  const keyed = key !== undefined;
  const paths = ruleRecordReads(rule, ctx.forms);
  // The load hook refuses a record read over an unkeyed scope; a direct caller that skipped it gets the same defect.
  if (paths.length > 0 && key === undefined) return { kind: ScopedKind.Capture, outcome: invalid(`rule ${rule.rule_id} reads its scope element's record, and scope "${scopeId}" declares no key (ADR-0094:D82)`) };
  const reads = (side: ScopeSide): readonly RecordRead[] | undefined => (paths.length === 0 || key === undefined ? undefined : recordReadsOf(side, scopeId, key, paths, ctx.fixture_tables));
  const subjectIds = new Set(ruleSubjectsOf(rule, ctx.forms).map((s) => s.semantic_id));
  const capture = (outcome: OperatorOutcome): ScopedObservations => ({ kind: ScopedKind.Capture, outcome });
  if (observation.kind === "single") {
    const side = sideOf(observation.snapshot, scopeId, subjectIds, count);
    if (!side.ok) return capture(side.error);
    const read = reads(side.value);
    const presence = presenceOf(side.value, scopeId, subjectIds);
    const elements = side.value.elements.map((el, i): ScopeElementJudgement => {
      const name = nameOf(scopeId, el, i, keyed);
      const r = read?.[i];
      if (r !== undefined && !r.ok) return { kind: ScopeElementKind.Decided, name, outcome: r.outcome };
      return { kind: ScopeElementKind.Observe, name, observation: { kind: "single", snapshot: project(side.value.snapshot, scopeId, i), scope_presence: presence, ...(r === undefined ? {} : { record_values: r.values }) } };
    });
    return { kind: ScopedKind.Elements, elements: nonEmpty(elements)! };
  }
  // ADR-0094:D83 / ADR-0094:D117 — the count is checked in both captures; a failure in either decides the capture
  // (fail first).
  const decideCapture = (a: Result<ScopeSide, OperatorOutcome>, b: Result<ScopeSide, OperatorOutcome>): ScopedObservations => {
    const failures = [a, b].flatMap((s) => (s.ok ? [] : [s.error]));
    return capture(failures.find((o) => o.kind === OutcomeKind.Violated) ?? failures[0]!);
  };
  const noPairs = (): ScopedObservations => capture(unavailable(UnverifiedReason.SubjectMissing, `scope "${scopeId}" paired no elements`));
  if (observation.kind === "paired") {
    // NOTE SIS-1820 review finding i-3nnr / ADR-0094:D117 — a same-as rule may carry `for_each` like any form (D75),
    // so both captures are scoped and their elements paired as D83 pairs a transition's: by key when the scope is
    // keyed, by document position otherwise. Each pair is then one D73 capture pair. Pairing by key, not position, is
    // what lets reordered rows pass; refusing the rule as invalid (the merge-time stopgap) left a valid contract
    // unjudgeable. An unpaired key is unverified, never a pass on half the evidence. Record reads and marked-part
    // presence come from the rule's own state's capture, the one the rule judges.
    const own = sideOf(observation.snapshot, scopeId, subjectIds, count);
    const other = sideOf(observation.other, scopeId, subjectIds, count);
    if (!own.ok || !other.ok) return decideCapture(own, other);
    const read = reads(own.value);
    const presence = presenceOf(own.value, scopeId, subjectIds);
    const ownSnap = own.value.snapshot;
    const otherSnap = other.value.snapshot;
    const judged = nonEmpty(
      pairs(own.value, other.value, scopeId, keyed, { first: "own-state", second: "other-state" }, (name, i, j) =>
        observeWith(read?.[i], name, presence, (extra) => ({ kind: "paired", snapshot: project(ownSnap, scopeId, i), other: project(otherSnap, scopeId, j), ...extra })),
      ),
    );
    return judged === undefined ? noPairs() : { kind: ScopedKind.Elements, elements: judged };
  }
  const before = sideOf(observation.before, scopeId, subjectIds, count);
  const after = sideOf(observation.after, scopeId, subjectIds, count);
  if (!before.ok || !after.ok) return decideCapture(before, after);
  // A transition form's record read (and a marked part's presence) resolves against the after capture, the one it
  // judges after the action.
  const read = reads(after.value);
  const presence = presenceOf(after.value, scopeId, subjectIds);
  const beforeSnap = before.value.snapshot;
  const afterSnap = after.value.snapshot;
  const judged = nonEmpty(
    pairs(before.value, after.value, scopeId, keyed, { first: "before", second: "after" }, (name, i, j) =>
      observeWith(read?.[j], name, presence, (extra) => ({ kind: "transition", before: project(beforeSnap, scopeId, i), after: project(afterSnap, scopeId, j), ...extra })),
    ),
  );
  return judged === undefined ? noPairs() : { kind: ScopedKind.Elements, elements: judged };
}

/** Names folded into an outcome's evidence: each element's observation, keyed by its name. */
const byName = (judged: readonly { readonly name: string; readonly outcome: OperatorOutcome }[], pick: (o: OperatorOutcome) => unknown): Record<string, unknown> => Object.fromEntries(judged.map((j) => [j.name, pick(j.outcome)]));

/**
 * D75's fold over one capture's scope elements. A failure names every failing element, never only the first, and its
 * observed value holds only the failing elements, so a reader sees which rows broke. A pass intersects `uncounted`
 * (KTD11): a claim stays uncounted only when no element counted it.
 */
export function foldScoped(judged: readonly [{ readonly name: string; readonly outcome: OperatorOutcome }, ...{ readonly name: string; readonly outcome: OperatorOutcome }[]]): OperatorOutcome {
  const failing = judged.filter((j) => j.outcome.kind === OutcomeKind.Violated);
  const firstFailing = failing[0];
  if (firstFailing !== undefined && firstFailing.outcome.kind === OutcomeKind.Violated) {
    const detail = failing.map((j) => `${j.name}: ${j.outcome.kind === OutcomeKind.Violated ? (j.outcome.detail ?? "violated") : ""}`).join("; ");
    // SIS-1820 KTD7 — the merged violation names every claim any failing element failed, never only the first's.
    const failedClaims = unionFailedClaims(failing.map((j) => (j.outcome.kind === OutcomeKind.Violated ? j.outcome.failed_claims : undefined)));
    return violated(firstFailing.outcome.expected, byName(failing, (o) => (o.kind === OutcomeKind.Violated ? o.observed : undefined)), detail, failedClaims);
  }
  const unjudged = judged.find((j) => j.outcome.kind === OutcomeKind.Unavailable || j.outcome.kind === OutcomeKind.Invalid);
  if (unjudged !== undefined) {
    const o = unjudged.outcome;
    if (o.kind === OutcomeKind.Invalid) return invalid(`${unjudged.name}: ${o.detail}`);
    if (o.kind === OutcomeKind.Unavailable) return unavailable(o.reason, o.detail.startsWith(unjudged.name) ? o.detail : `${unjudged.name}: ${o.detail}`);
  }
  const [first] = judged;
  if (judged.length === 1 && first.name === "") return first.outcome;
  const passed = satisfied(first.outcome.kind === OutcomeKind.Satisfied ? first.outcome.expected : undefined, byName(judged, (o) => (o.kind === OutcomeKind.Satisfied ? o.observed : undefined)));
  const uncounted = intersectUncounted(judged.map((j) => j.outcome));
  return uncounted.length === 0 ? passed : { ...passed, uncounted } as OperatorOutcome;
}

/** The claims no outcome counted: the intersection of every satisfied outcome's `uncounted` (absent counts all). */
export function intersectUncounted(outcomes: readonly OperatorOutcome[]): readonly string[] {
  const lists = outcomes.map((o) => (o.kind === OutcomeKind.Satisfied ? (o.uncounted ?? []) : []));
  const [head, ...rest] = lists;
  if (head === undefined) return [];
  return head.filter((claim) => rest.every((l) => l.includes(claim)));
}

/** Each scope element gets its own observation, including when several citations share a computation. */
export function scopedOutcome(rule: ResolvedRule, observation: OperatorObservation, execute: (observation: OperatorObservation) => OperatorOutcome, ctx: ScopeContext): OperatorOutcome {
  if (rule.for_each === undefined) return execute(observation);
  const scoped = scopedObservations(rule, observation, ctx);
  switch (scoped.kind) {
    case ScopedKind.Capture:
      return scoped.outcome;
    case ScopedKind.Elements: {
      const [head, ...rest] = scoped.elements.map((e) => ({
        name: e.name,
        outcome: e.kind === ScopeElementKind.Observe ? execute(e.observation) : e.outcome,
      }));
      return foldScoped([head!, ...rest]);
    }
  }
}
