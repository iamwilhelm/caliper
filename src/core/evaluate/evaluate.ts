// NOTE ADR-0094 D5 / I4 — the pure orchestration S1→terminal. Instances are
// enumerated from the OBLIGATION LIST × its verifier kinds, never from the
// contract's rules (iterating rules is how an omitted obligation vanishes — F1/
// IT10). Every instance reaches exactly one terminal disposition; nothing is
// skipped: no rule → subject-missing; kind outside the mechanical vocabulary →
// capability-unsupported (routed to design_review / the perceptual packet);
// unknown operator, conflict, missing binding or state, viewport mismatch,
// envelope gap, stale manifest — each its own typed reason. The evaluator reads
// no clock and has no channel for prior runs (R49): `run_id` is a parameter and
// there is no `prior_runs` input.
import { CardinalityKind, EvidenceState, FreshnessDecision, type Layout, ObservationCapability, OperatorId, UnverifiedReason, VerifierKind, ViewportClass, WidthWord } from "../enums";
import { resolveFixtureValues } from "../text/fixture-values";
import { minimumCapabilities, primarySnapshotOf, ruleFixtureReads, ruleSubjectsOf, type OperatorObservation, type RuleFormDefinition } from "../operators/registry";
import { isSameAsRule, sameAsStateOf } from "../operators/same-as";
import { OutcomeKind, type OperatorOutcome } from "../operators/outcome";
import { RULE_CLAIM } from "../edits/claims";
import type { ResolvedRule } from "../profile/profile-resolve";
import { UNBOUND_CONTROL_PREFIX } from "./reconcile";
import { err, ok, type Result } from "../result";
import { SetupStepKind, type Binding } from "../schema/binding-schema";
import type { ClaimSpec, TransitionRef } from "../dvl/operands";
import type { FreshnessDecisionRecord } from "../schema/manifest-schema";
import type { RowApplicability } from "../schema/ledger-row-schema";
import type { Obligation, ObligationList } from "../schema/obligations-schema";
import type { TriggerRecord } from "../schema/run-result-schema";
import type { Snapshot, TransitionCapture } from "../schema/snapshot-schema";
import { DEFAULT_TEXT_SIZE_PX, defaultViewportOf, effectiveWords, layoutOfWidth, layoutsOfRow, MOBILE_BREAKPOINT_PX, needsOf, rowClassesOf, rowLabelOf, ruleStatesOf, scopeOf, viewportName, type CaptureKey, type Need, type Scope, type Viewport } from "../scope/scope";
import { execution } from "../dvl/execute";
import { citationDiagnostics, readInputs, requestedClaims, type CompiledClaim, type Program } from "../dvl/program";
import { countedSubjectsOf, scopedOutcome } from "../each/for-each";
import { KeyProblem, matchKeys, recordsFor, type FixtureTables } from "../each/keys";
import type { ContractProblem } from "../dvl/validate";
import { RefusalScope } from "../validate/refusal";
import { decideOutcome, type OrdinaryState, type OutcomeDecision } from "./classify";
import {
  createPending,
  toCollecting,
  toEvaluating,
  toFail,
  toPass,
  toUnverified,
  toValidating,
  ruleSha256Of,
  type CollectingInstance,
  type Diagnostic,
  type Evidence,
  type EvaluatingInstance,
  type RuleCounts,
  type TerminalExtra,
  type TerminalInstance,
  type ValidatingInstance,
} from "./instance";

export type { TriggerRecord };

export type EvaluateInput = {
  readonly run_id: string;
  readonly engine_version: string;
  readonly program: Program;
  readonly document_revision?: string;
  readonly binding: Binding;
  readonly obligations: ObligationList;
  readonly snapshots: readonly Snapshot[];
  readonly transitions: readonly TransitionCapture[];
  /** Matrix subset requested by the caller. Absent keeps direct evaluator callers' full obligation expansion. */
  readonly requested_states?: readonly string[];
  /** The one document a `--url` / `--fixture` run is pinned to; when set, rules' `fixture_id`s are labels and fixture custody does not apply. */
  readonly pinned_document?: string;
  readonly requested_viewport_classes?: readonly ViewportClass[];
  /** Every viewport the run was asked to capture. A rule of one class is judged at each of that class's; absent (a direct caller) = at each one captured. */
  readonly requested_viewports?: readonly Viewport[];
  readonly freshness?: readonly FreshnessDecisionRecord[];
  /** Why a state has no snapshot (readiness timeout, unconfirmed state, action failure): the rule's row carries THAT reason, not a generic "snapshot missing". */
  readonly collection_failures?: readonly CollectionFailure[];
  /** SIS-1341 — this run's own record of which declared fault triggers were applied, per state (KTD2). Never a prior run's. */
  readonly trigger_records?: readonly TriggerRecord[];
  /**
   * SIS-1817 KTD8 / ADR-0094:D81 — the fixtures' records, per fixture id (a capture's `manifest_ref.fixture_id`), per
   * table. A fixture absent here has no records: a keyed scope reports `key:records-unavailable`, never "no record".
   */
  readonly fixture_tables?: FixtureTables;
};

/** `text_size_px` names the size a capture failed at (absent = 16, ADR-0094:D54): it lands only on captures at that size. */
export type CollectionFailure = { readonly state_id: string; readonly reason: UnverifiedReason; readonly detail: string; readonly text_size_px?: number };

/** ADR-0094:D106's three dispositions of one rule instance on one row cell. */
export enum RuleDisposition {
  Pass = "pass",
  Fail = "fail",
  Unverified = "unverified",
}

/**
 * NOTE SIS-1820 KTD7 / KTD9 — one rule instance's verdict on one row cell, before the row folds it away. The edit check
 * reads these, not rows: a row aggregates several rule instances, so reading rows would credit a catch to a sibling
 * rule that cites another clause. Pairing an edit-run verdict with the correct-page one keys on rule id, clause,
 * verifier kind and the cell's state and viewport. A fail carries the claims it failed (ADR-0094:D111); an
 * unverified verdict its reason.
 */
export type RuleVerdictEntry = { readonly rule_id: string; readonly source_obligation_id: string; readonly verifier_kind: VerifierKind; readonly applicability: RowApplicability } & (
  | { readonly disposition: RuleDisposition.Pass }
  | { readonly disposition: RuleDisposition.Fail; readonly detail?: string; readonly failed_claims: readonly string[] }
  | { readonly disposition: RuleDisposition.Unverified; readonly detail?: string; readonly reason: UnverifiedReason }
);

export type EvaluateOutput = { readonly instances: TerminalInstance[]; readonly diagnostics: Diagnostic[]; readonly rule_verdicts: readonly RuleVerdictEntry[] };

export type BlockingEvaluation = { readonly code: string; readonly message: string };

/** Verifier kinds the initial vocabulary can decide mechanically; the rest are routed. */
const MECHANICAL_KINDS: ReadonlySet<VerifierKind> = new Set([VerifierKind.Measure, VerifierKind.Browser]);

// NOTE SIS-1816 — the breakpoint lives in the scope projection (`scope.ts`), the one reader of the layout words;
// it is re-exported here for this module's existing importers.
export { MOBILE_BREAKPOINT_PX };

export function viewportClassOf(width: number): ViewportClass {
  return width < MOBILE_BREAKPOINT_PX ? ViewportClass.Mobile : ViewportClass.Desktop;
}

type RuleFailure = { readonly reason: UnverifiedReason; readonly diagnostics: readonly Diagnostic[]; readonly evidence_state?: EvidenceState };

// NOTE SIS-1817 KTD11 — a pass carries the claims that had nothing to judge in it (`uncounted`); the claims left
// uncounted across every capture an instance judged make it `subject-missing` instead of a vacuous pass.
type RuleVerdict =
  | { readonly kind: "pass"; readonly evidence: Evidence; readonly snapshot_refs: readonly string[]; readonly uncounted?: readonly string[] }
  // SIS-1820 KTD7 — `failed_claims` is the operator's, or the rule's one claim (ADR-0094:D110) when it names none.
  | { readonly kind: "fail"; readonly evidence: Evidence; readonly snapshot_refs: readonly string[]; readonly detail: string; readonly failed_claims: readonly string[] }
  | { readonly kind: "unverified"; readonly failure: RuleFailure };

function freshnessFor(input: EvaluateInput, manifestId: string, obligationId: string): FreshnessDecisionRecord | undefined {
  return input.freshness?.find((d) => d.manifest_id === manifestId && d.affected_obligation_ids.includes(obligationId));
}

function evidenceStateOf(decision: FreshnessDecisionRecord | undefined): EvidenceState {
  if (decision === undefined) return EvidenceState.Current;
  switch (decision.decision) {
    case FreshnessDecision.Fresh:
      return EvidenceState.Current;
    case FreshnessDecision.Stale:
      return EvidenceState.Stale;
    case FreshnessDecision.Invalidated:
      return EvidenceState.Invalidated;
  }
}

function problemsFor(problems: readonly ContractProblem[], ruleId: string): ContractProblem[] {
  return problems.filter((p) => ("rule_id" in p && p.rule_id === ruleId) || ("rule_ids" in p && p.rule_ids.includes(ruleId)));
}

function problemMessage(p: ContractProblem): string {
  switch (p.kind) {
    case UnverifiedReason.ConflictingExpectations:
      return p.message;
    case UnverifiedReason.UnknownOperator:
      return `operator ${p.id}@${p.version} is not in the closed registry`;
    case UnverifiedReason.ContractInvalid:
      return p.message;
  }
}

/** A capture's text size; absent reads as 16, because no earlier collector changed the size (KTD10). */
const textSizeOf = (s: Snapshot): number => s.environment.text_size_px ?? DEFAULT_TEXT_SIZE_PX;

/** A capture's name in evidence and diagnostics: `WxH`, with `@<n>px` at a text size other than 16. */
const keyName = (viewport: Viewport, text_size_px: number): string => `${viewportName(viewport)}${text_size_px === DEFAULT_TEXT_SIZE_PX ? "" : `@${text_size_px}px`}`;

/** One judged observation: the capture (or before/after pair) a rule reads, keyed as its evidence names it. */
type Located = {
  readonly observation: OperatorObservation;
  readonly refs: readonly string[];
  /** `WxH`, `WxH@<n>px` off 16, prefixed `<state>:` when the rule is judged in more than one state. */
  readonly key: string;
  readonly viewport: Viewport;
  readonly text_size_px: number;
  /** Every snapshot the claim consumes, including both sides of a transition or paired comparison. */
  readonly snapshots: readonly Snapshot[];
};

/** One capture's outcome of locating a rule's observation; a needed capture with no snapshot is a failure, never left out. */
type Sighting = Result<Located, RuleFailure>;

/**
 * KTD16 — the states a rule is judged in on one row. Under a multi-state obligation a row is one of its state words,
 * and the rule is judged in that state only; under a single-state obligation the rule is judged in every state it
 * names (a source word such as `rendered` is the row's label, the binding state the rule names is what is observed).
 */
function judgedStates(rule: ClaimSpec, obligation: Obligation, cell: RowApplicability, binding: Binding): readonly string[] {
  return statesOf(obligation).length > 1 ? [cell.state] : ruleStatesOf(rule, binding);
}

// A shared check can name any document opened by its states. Resolve "all"
// against the full binding, even when the run requested just one state.
// An unrelated fixture remains a sibling.
function stateFixture(rule: ClaimSpec, state: string, binding: Binding): string {
  const { fixture_id, transition } = rule.applicability;
  if (transition || !rule.applicability.states) return fixture_id;
  const target = (id: string) => binding.states.find(s => s.state_id === id)?.setup.find(step => step.kind === SetupStepKind.Navigate)?.fixture_id;
  const fixture = target(state);
  if (!fixture || fixture === fixture_id) return fixture_id;
  const states = ruleStatesOf(rule, binding);
  return states.includes(state) && states.some(id => target(id) === fixture_id) ? fixture : fixture_id;
}

/**
 * The failure a missing capture at `size` carries: the collector's failure for that state and size, else for the
 * state at any size, else none (the caller's generic missing-capture reason). An absent failure size reads as 16.
 */
function failureFor(input: EvaluateInput, stateKey: string, size: number): CollectionFailure | undefined {
  const forState = (input.collection_failures ?? []).filter((f) => f.state_id === stateKey);
  return forState.find((f) => (f.text_size_px ?? DEFAULT_TEXT_SIZE_PX) === size) ?? forState[0];
}

/** What one rule instance reads on one row: its range (KTD4: the rule's ∩ the clause's ∩ the row's layouts) and its need (KTD9). */
type Reading = { readonly scope: Scope; readonly range: readonly Layout[]; readonly need: Need; readonly label: ViewportClass };

function readingOf(rule: ClaimSpec, obligation: Obligation, cell: RowApplicability, input: EvaluateInput): Reading {
  const scope = effectiveWords(scopeOf(rule.applicability), scopeOf(obligation.applicability));
  const range = layoutsOfRow(cell.viewport).filter((l) => scope.layouts.includes(l));
  return { scope, range, need: needsOf(scope, cell.viewport, input.program, input.requested_viewports ?? []), label: rowLabelOf(scopeOf(rule.applicability)) };
}

/**
 * NOTE SIS-1816 KTD11 / ADR-0094:D32 / ADR-0094:D55 / ADR-0094:D26 — ONE sighting enumerator. A rule instance is
 * judged in EVERY capture of its judged states inside its range, at every text size captured there (an "and" over
 * captures: until this leaf an `any` rule read only the first capture, so a defect at another width passed). Then
 * every capture its need names that the run did not take is a failed sighting, carrying the collector's reason for
 * that state and size: `by-layout` and `by-width` need every key (the requested widths in range included, D26), while
 * `independent` closes on any one capture in range. Text size never moves a capture's layout (ADR-0094:D56).
 */
function stateSightings(rule: ResolvedRule, state: string, prefix: string, reading: Reading, input: EvaluateInput): readonly Sighting[] {
  const fixture = stateFixture(rule, state, input.binding);
  const candidates = preferFixture(input.snapshots.filter((s) => s.state_id === state), (s) => input.pinned_document !== undefined || s.manifest_ref.fixture_id === fixture);
  const missing = (size: number, at: string): RuleFailure => {
    const failure = failureFor(input, state, size);
    return failure !== undefined
      ? { reason: failure.reason, diagnostics: [{ code: `collect:${failure.reason}`, message: `${failure.detail}${at}` }] }
      : { reason: UnverifiedReason.StateUnreachable, diagnostics: [{ code: "snapshot-missing", message: `no snapshot for state "${state}"${at}` }] };
  };
  if (candidates.length === 0) return [err(missing(DEFAULT_TEXT_SIZE_PX, ""))];
  const inRange = candidates.filter((s) => reading.range.includes(layoutOfWidth(s.environment.viewport.w)));
  if (inRange.length === 0) {
    // NOTE ADR-0094:D101 — a state confirmed at its arrival size but not at another (the resize remounted what its
    // confirmation names) has snapshots only outside this row's range, and the collector's failure for it. A needed
    // capture whose size carries that failure is the failed cell, so its rows read the failure (state-unreachable),
    // not a viewport mismatch; a row no requested capture answers is still a mismatch.
    // NOTE SIS-1818 / ADR-0094:D72 — the same holds for a state whose captures in this row's range all FAILED (a
    // scroll that cannot be held at the narrower width): a missing capture with the collector's reason. The match is
    // by size, so a row whose size recorded no failure still reads viewport-mismatch, as before.
    const failedSizes = new Set((input.collection_failures ?? []).filter((f) => f.state_id === state).map((f) => f.text_size_px ?? DEFAULT_TEXT_SIZE_PX));
    const failedKeys = reading.need.keys.filter((k) => failedSizes.has(k.text_size_px));
    if (failedKeys.length > 0) return failedKeys.map((k): Sighting => err(missing(k.text_size_px, ` at ${prefix}${keyName(k.viewport, k.text_size_px)}`)));
    return [err(mismatchOf(reading, candidates[0]!))];
  }
  const seen = new Map<string, Snapshot>();
  for (const s of inRange) {
    const key = keyName(s.environment.viewport, textSizeOf(s));
    if (!seen.has(key)) seen.set(key, s);
  }
  const located = [...seen.entries()].map(([key, s]): Sighting => ok({ observation: { kind: "single", snapshot: s }, refs: [s.snapshot_id], key: `${prefix}${key}`, viewport: s.environment.viewport, text_size_px: textSizeOf(s), snapshots: [s] }));
  return [...located, ...unmetKeys(reading, seen, new Set([...seen.values()].map(textSizeOf))).map((k): Sighting => err(missing(k.text_size_px, ` at ${prefix}${keyName(k.viewport, k.text_size_px)}`)))];
}

/** The same enumeration over a transition's captures, keyed by the after-snapshot's viewport and size. */
function transitionSightings(rule: ResolvedRule, t: TransitionRef, reading: Reading, input: EvaluateInput): readonly Sighting[] {
  const declared = input.transitions.filter((c) => c.action_id === t.action_id && c.before.state_id === t.from && c.after.state_id === t.to);
  const captures = preferFixture(declared, (c) => input.pinned_document !== undefined || (c.before.manifest_ref.fixture_id === rule.applicability.fixture_id && c.after.manifest_ref.fixture_id === rule.applicability.fixture_id));
  const missing = (size: number, at: string): RuleFailure => {
    const failure = failureFor(input, `${t.from}|${t.action_id}`, size);
    return failure !== undefined
      ? { reason: failure.reason, diagnostics: [{ code: `transition:${failure.reason}`, message: `${failure.detail}${at}` }] }
      : { reason: UnverifiedReason.StateUnreachable, diagnostics: [{ code: "transition-missing", message: `no completed capture for ${t.from} —${t.action_id}→ ${t.to}${at}` }] };
  };
  const first = captures[0];
  if (first === undefined) return [err(missing(DEFAULT_TEXT_SIZE_PX, ""))];
  const inRange = (s: Snapshot): boolean => reading.range.includes(layoutOfWidth(s.environment.viewport.w));
  const matching = captures.filter((c) => inRange(c.after));
  if (matching.length === 0) return [err(mismatchOf(reading, inRange(first.before) ? first.after : first.before))];
  const seen = new Map<string, TransitionCapture>();
  for (const c of matching) {
    const key = keyName(c.after.environment.viewport, textSizeOf(c.after));
    if (!seen.has(key)) seen.set(key, c);
  }
  const located = [...seen.entries()].map(([key, { before, after }]): Sighting => {
    // A no-op action may produce identical pixels and hashes. It still needs
    // two distinct captures at the same dimensions, even for a self-transition.
    if (before === after) return err(missing(textSizeOf(after), ` at ${key}: the same snapshot was used twice`));
    if (!inRange(before)) return err(mismatchOf(reading, before));
    const from = keyName(before.environment.viewport, textSizeOf(before));
    if (key !== from) return err({
      reason: UnverifiedReason.ViewportMismatch,
      diagnostics: [{ code: "transition-size-mismatch", message: `action "${t.action_id}" was captured at ${from} before and ${key} after` }],
    });
    return ok({ observation: { kind: "transition", before, after }, refs: [before.snapshot_id, after.snapshot_id], key, viewport: after.environment.viewport, text_size_px: textSizeOf(after), snapshots: [before, after] });
  });
  return [...located, ...unmetKeys(reading, seen, new Set([...seen.values()].map((c) => textSizeOf(c.after)))).map((k): Sighting => err(missing(k.text_size_px, ` at ${keyName(k.viewport, k.text_size_px)}`)))];
}

/**
 * The needed keys no capture answered. Under `independent` width any one width in range answers a size, so a size is
 * unmet only when no capture at any width in range was taken at it.
 * NOTE review i-evs1 (ADR-0094:D55, D57): `independent` width still asks for every size a `by-size` word lists. Returning
 * nothing under `independent` let a rule pass on its 16 captures alone when a listed size was never captured.
 */
function unmetKeys(reading: Reading, seen: ReadonlyMap<string, unknown>, seenSizes: ReadonlySet<number>): readonly CaptureKey[] {
  if (reading.scope.width !== WidthWord.Independent) return reading.need.keys.filter((k) => !seen.has(keyName(k.viewport, k.text_size_px)));
  // Review i-irr6: loop the asked sizes, not the keys — with no widths list and no requested viewport in range there
  // are no keys, and a size no capture answered must still be unmet (named at the row's first layout's default width).
  const fallback = reading.range[0];
  return reading.need.sizes
    .filter((size) => !seenSizes.has(size))
    .flatMap((size): CaptureKey[] => {
      const key = reading.need.keys.find((k) => k.text_size_px === size);
      if (key !== undefined) return [key];
      return fallback === undefined ? [] : [{ viewport: defaultViewportOf(fallback), text_size_px: size }];
    });
}

function mismatchOf(reading: Reading, s: Snapshot): RuleFailure {
  const { w, h } = s.environment.viewport;
  return { reason: UnverifiedReason.ViewportMismatch, diagnostics: [{ code: "viewport-mismatch", message: `rule applies to ${reading.label}; confirmed viewport ${w}×${h} is ${viewportClassOf(w)}` }] };
}

/**
 * NOTE SIS-1818 KTD10 / ADR-0094:D73 — a same-as sighting pairs the rule's capture with the OTHER state's capture at
 * the same key (width × height × text size, never the viewport class: two widths of one class are two captures), from
 * the same run, chosen with the same fixture preference. With no such capture the sighting is the failure the engine
 * gives any missing capture of that state and size. The pair names both snapshots, so the instance's counts name both
 * states (ADR-0094:D61). A rule whose bag names no other state stays single, and the operator calls it invalid.
 */
function pairedSighting(rule: ResolvedRule, sighting: Sighting, input: EvaluateInput): Sighting {
  if (!sighting.ok || sighting.value.observation.kind !== "single") return sighting;
  const other = sameAsStateOf(rule);
  if (other === undefined) return sighting;
  const own = sighting.value;
  const mine = sighting.value.observation.snapshot;
  const key = keyName(own.viewport, own.text_size_px);
  const candidates = preferFixture(input.snapshots.filter((s) => s.state_id === other), (s) => input.pinned_document !== undefined || s.manifest_ref.fixture_id === rule.applicability.fixture_id);
  const partner = candidates.find((s) => keyName(s.environment.viewport, textSizeOf(s)) === key);
  if (partner === undefined) {
    const failure = failureFor(input, other, own.text_size_px);
    const at = ` at ${key}, the capture "${mine.state_id}" is compared with`;
    return err(failure !== undefined
      ? { reason: failure.reason, diagnostics: [{ code: `collect:${failure.reason}`, message: `${failure.detail}${at}` }] }
      : { reason: UnverifiedReason.StateUnreachable, diagnostics: [{ code: "snapshot-missing", message: `no snapshot for state "${other}"${at}` }] });
  }
  return ok({ ...own, observation: { kind: "paired", snapshot: mine, other: partner }, refs: [...own.refs, partner.snapshot_id], snapshots: [...own.snapshots, partner] });
}

/** Every observation a rule instance reads on one row: a transition's captures, or each judged state's (KTD16). */
function observe(rule: ResolvedRule, obligation: Obligation, cell: RowApplicability, reading: Reading, input: EvaluateInput): readonly [Sighting, ...Sighting[]] {
  const t = rule.applicability.transition;
  const states = t === undefined ? judgedStates(rule, obligation, cell, input.binding) : [];
  const own = t !== undefined ? transitionSightings(rule, t, reading, input) : states.flatMap((state) => stateSightings(rule, state, states.length > 1 ? `${state}:` : "", reading, input));
  const sightings = t === undefined && isSameAsRule(rule) ? own.map((sighting) => pairedSighting(rule, sighting, input)) : own;
  const [head, ...rest] = sightings;
  // A rule that names no state (`states: []`, which the load hook refuses) has nothing to observe; a direct caller
  // that skipped the hook still gets a row that says so, never a crash or a pass.
  if (head === undefined) return [err({ reason: UnverifiedReason.ContractInvalid, diagnostics: [{ code: "states:empty", message: `rule ${rule.rule_id} names no state to be judged in` }] })];
  return [head, ...rest];
}

// NOTE SIS-1817 KTD3 — the evidence's count reads the rule's form's subjects (`ruleSubjectsOf`), as every generic
// check does: a line rule writes `subjects: []`, and reading that list would make every line pass refused as a judged
// zero. For every other form the list is `rule.subjects`, unchanged.
function resolvedCountFor(rule: ResolvedRule, observation: OperatorObservation, forms: readonly RuleFormDefinition[]): { count: number; cardinality: ClaimSpec["subjects"][number]["cardinality"] } {
  const first = ruleSubjectsOf(rule, forms)[0];
  const snap = primarySnapshotOf(observation);
  const found = first === undefined ? undefined : snap.subjects.find((s) => s.semantic_id === first.semantic_id);
  return { count: found?.resolved_count ?? 0, cardinality: first?.cardinality ?? { kind: CardinalityKind.One } };
}

/**
 * KTD12 / ADR-0094:D61 — what a rule instance was judged over, from the captures it actually read. The subjects are
 * the rule's form's (SIS-1817 KTD3) plus its scope subject, whose count is the scope elements judged (ADR-0094:D75).
 */
function countsOf(rule: ClaimSpec, obligation: Obligation, sightings: readonly Sighting[], forms: readonly RuleFormDefinition[]): RuleCounts {
  const located = sightings.flatMap((s) => (s.ok ? [s.value] : []));
  const snapshots = located.flatMap((l) => l.snapshots);
  const fewest = (semanticId: string): number => (snapshots.length === 0 ? 0 : Math.min(...snapshots.map((s) => s.subjects.find((x) => x.semantic_id === semanticId)?.resolved_count ?? 0)));
  return {
    rule_id: rule.rule_id,
    ...(rule.source_revision !== obligation.source_revision && { source_revision: rule.source_revision }),
    states: new Set(snapshots.map((s) => s.state_id)).size,
    widths: new Set(located.map((l) => l.viewport.w)).size,
    text_sizes: new Set(located.map((l) => l.text_size_px)).size,
    elements: Object.fromEntries(countedSubjectsOf(rule, forms).map((s) => [s.semantic_id, fewest(s.semantic_id)])),
  };
}

function ruleVerdictEntry(rule: ClaimSpec, obligation: Obligation, kind: VerifierKind, cell: RowApplicability, verdict: RuleVerdict): RuleVerdictEntry {
  const key = { rule_id: rule.rule_id, source_obligation_id: obligation.source_obligation_id, verifier_kind: kind, applicability: cell };
  switch (verdict.kind) {
    case "pass":
      return { ...key, disposition: RuleDisposition.Pass };
    case "fail":
      return { ...key, disposition: RuleDisposition.Fail, failed_claims: verdict.failed_claims, ...(verdict.detail && { detail: verdict.detail }) };
    case "unverified":
      return { ...key, disposition: RuleDisposition.Unverified, reason: verdict.failure.reason,
        ...(verdict.failure.diagnostics[0] && { detail: verdict.failure.diagnostics[0].message }) };
  }
}

/** One rule's verdict on one row, and what it was judged over when it reached the captures. */
type RuleJudgement = { readonly verdict: RuleVerdict; readonly counts?: RuleCounts };

function judgeRule(rule: CompiledClaim, obligation: Obligation, cell: RowApplicability, reading: Reading, input: EvaluateInput, problems: readonly ContractProblem[], execute: ReturnType<typeof execution>): RuleJudgement {
  const mine = problemsFor(problems, rule.rule_id);
  if (mine.length > 0) {
    const first = mine[0]!;
    const { start, end, path } = rule.span;
    const lines = start === end ? `line ${start}` : `lines ${start}–${end}`;
    const prefix = start > 0 ? `DVL ${path ? path + ": " : ""}${lines} (${rule.rule_id}) — ` : "";
    const diagnostics = mine.map(p => ({ code: p.kind, message: prefix + problemMessage(p) }));
    return { verdict: { kind: "unverified", failure: { reason: first.kind, diagnostics } } };
  }
  const binding = input.binding;
  if (binding.consumer_id !== rule.applicability.consumer) {
    return { verdict: { kind: "unverified", failure: { reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "binding-consumer", message: `binding ${binding.binding_id} is for consumer "${binding.consumer_id}", rule targets "${rule.applicability.consumer}" — no binding for this consumer` }] } } };
  }
  const forms = input.program.forms;
  const unbound = countedSubjectsOf(rule, forms).filter((s) => !binding.subjects.some((b) => b.semantic_id === s.semantic_id));
  if (unbound.length > 0) {
    return { verdict: { kind: "unverified", failure: { reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "binding-subject", message: `no binding for subject(s) ${unbound.map((s) => s.semantic_id).join(", ")}` }] } } };
  }
  const neededStates = rule.applicability.transition !== undefined ? [rule.applicability.transition.from, rule.applicability.transition.to] : judgedStates(rule, obligation, cell, binding);
  const undeclared = neededStates.filter((st) => !binding.states.some((b) => b.state_id === st));
  if (undeclared.length > 0) {
    return { verdict: { kind: "unverified", failure: { reason: UnverifiedReason.StateUnreachable, diagnostics: [{ code: "binding-state", message: `binding declares no setup for state(s) ${undeclared.join(", ")}` }] } } };
  }
  const sightings = observe(rule, obligation, cell, reading, input);
  const verdicts = sightings.map((sighting) => (sighting.ok ? judgeSighting(rule, obligation, input, execute, sighting.value) : { kind: "unverified" as const, failure: sighting.error }));
  return { verdict: countedVerdict(acrossSightings(sightings, verdicts)), counts: countsOf(rule, obligation, sightings, forms) };
}

/**
 * SIS-1817 KTD11 / ADR-0094:D79 — a claim counted in no scope element of any capture the instance judged has proved
 * nothing: a pass that still carries one is `unverified: subject-missing`, naming it (D28's reason for a zero).
 */
function countedVerdict(verdict: RuleVerdict): RuleVerdict {
  if (verdict.kind !== "pass" || verdict.uncounted === undefined || verdict.uncounted.length === 0) return verdict;
  return { kind: "unverified", failure: { reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "claim-uncounted", message: `claim(s) ${verdict.uncounted.join(", ")} had nothing to judge in any scope element of any capture (ADR-0094:D79)` }] } };
}

/** An after-only assertion still uses the before side for membership and counts. */
function missingCapability(program: Program, rule: CompiledClaim, observation: OperatorObservation, snapshot: Snapshot) {
  const envelope = snapshot.capability_envelope;
  if (observation.kind === "transition" && observation.before === snapshot) {
    const countsOnly = readInputs(program, rule.instruction)
      .every(r => r.side !== "before" || r.field === "resolved_count" || r.field === "scope");
    if (countsOnly) return envelope.includes(ObservationCapability.Presence) ? undefined : ObservationCapability.Presence;
  }
  if (!envelope.includes(rule.capability_required)) return rule.capability_required;
  return minimumCapabilities(rule).find(cap => !envelope.includes(cap));
}

/** One rule on one observation. */
function judgeSighting(rule: CompiledClaim, obligation: Obligation, input: EvaluateInput, execute: ReturnType<typeof execution>, located: Located): RuleVerdict {
  for (const snapshot of located.snapshots) {
    const required = missingCapability(input.program, rule, located.observation, snapshot);
    if (required !== undefined) {
      return { kind: "unverified", failure: { reason: UnverifiedReason.CapabilityUnsupported, diagnostics: [{ code: "envelope", message: `rule requires ${required}; the collector's envelope does not establish it for "${snapshot.state_id}"` }] } };
    }
    const decision = freshnessFor(input, snapshot.manifest_ref.manifest_id, obligation.source_obligation_id);
    const evidenceState = evidenceStateOf(decision);
    if (evidenceState !== EvidenceState.Current) {
      return { kind: "unverified", failure: { reason: UnverifiedReason.StaleArtifact, evidence_state: evidenceState, diagnostics: [{ code: "freshness", message: `SIS-1344 decision ${decision?.decision ?? "?"}: ${decision?.reason ?? ""}` }] } };
    }
  }
  // SIS-1817 KTD5 — a `for_each` rule is judged once per scope element through one projection; any other rule takes
  // the operator directly, exactly as before.
  const snap = primarySnapshotOf(located.observation);
  // NOTE SIS-1819 KTD9 / ADR-0094:D93 — a form's `{ fixture }` reads resolve once per capture, from the capture's own
  // fixture, and reach the operator beside the observation; under for_each every scope element sees the same values.
  const fixtureReads = ruleFixtureReads(rule, input.program.forms);
  const fixtureValues = fixtureReads.length === 0 ? undefined : resolveFixtureValues(fixtureReads, input.fixture_tables, snap.manifest_ref.fixture_id);
  if (fixtureValues !== undefined && !fixtureValues.ok) {
    const o = fixtureValues.error;
    return { kind: "unverified", failure: { reason: o.kind === OutcomeKind.Unavailable ? o.reason : UnverifiedReason.ContractInvalid, diagnostics: [{ code: "operator", message: o.kind === OutcomeKind.Unavailable || o.kind === OutcomeKind.Invalid ? o.detail : "" }] } };
  }
  const judged = (obs: OperatorObservation) => execute(rule, fixtureValues === undefined ? obs : { ...obs, fixture_values: fixtureValues.value });
  const outcome: OperatorOutcome = scopedOutcome(rule, located.observation, judged, { binding: input.binding, forms: input.program.forms, ...(input.fixture_tables === undefined ? {} : { fixture_tables: input.fixture_tables }) });
  const { count, cardinality } = resolvedCountFor(rule, located.observation, input.program.forms);
  const evidence = (expected: unknown, observed: unknown): Evidence => ({
    manifest_ref: snap.manifest_ref,
    evidence_state: EvidenceState.Current,
    snapshot_refs: located.refs,
    expected,
    observed,
    unit: typeof rule.expected.unit === "string" ? rule.expected.unit : "",
    tolerance: typeof rule.expected.tolerance === "number" ? rule.expected.tolerance : 0,
    resolved_count: count,
    cardinality,
  });
  switch (outcome.kind) {
    case OutcomeKind.Satisfied:
      return { kind: "pass", evidence: evidence(outcome.expected, outcome.observed), snapshot_refs: located.refs, ...(outcome.uncounted !== undefined && outcome.uncounted.length > 0 ? { uncounted: outcome.uncounted } : {}) };
    case OutcomeKind.Violated:
      return { kind: "fail", evidence: evidence(outcome.expected, outcome.observed), snapshot_refs: located.refs, detail: outcome.detail ?? "", failed_claims: outcome.failed_claims ?? [RULE_CLAIM] };
    case OutcomeKind.Unavailable:
      return { kind: "unverified", failure: { reason: outcome.reason, diagnostics: [{ code: "operator", message: outcome.detail }] } };
    case OutcomeKind.Invalid:
      return { kind: "unverified", failure: { reason: UnverifiedReason.ContractInvalid, diagnostics: [{ code: "operator-invalid", message: outcome.detail }] } };
  }
}

/**
 * One rule's verdicts over several captures → one verdict, in D26's order: a violation anywhere decides (as it does
 * among a row's rules), else an unjudged capture does, else it holds at all of them. One sighting is passed through
 * unchanged, so a row judged on one capture has the evidence it always had (ADR-0094:D27); with more, the
 * observations are keyed by capture and every snapshot is named.
 */
function acrossSightings(sightings: readonly Sighting[], verdicts: readonly RuleVerdict[]): RuleVerdict {
  const only = verdicts[0];
  if (only === undefined) throw new Error("acrossSightings: no sightings");
  if (verdicts.length === 1) return only;
  const judged: { readonly v: Extract<RuleVerdict, { kind: "pass" | "fail" }>; readonly key: string }[] = [];
  const unjudged: RuleFailure[] = [];
  for (const [i, v] of verdicts.entries()) {
    const sighting = sightings[i]!;
    if (v.kind !== "unverified") judged.push({ v, key: sighting.ok ? sighting.value.key : "" });
    // A sighting that failed says its own capture (`missing`, `mismatch`); an observation the operator could not judge does not.
    else unjudged.push(sighting.ok ? { ...v.failure, diagnostics: v.failure.diagnostics.map((d) => ({ ...d, message: `${sighting.value.key}: ${d.message}` })) } : v.failure);
  }
  if (unjudged[0] !== undefined && !judged.some((j) => j.v.kind === "fail")) return { kind: "unverified", failure: unjudged[0] };
  const deciding = judged.find((j) => j.v.kind === "fail") ?? judged[0]!;
  const refs = [...new Set(judged.flatMap((j) => j.v.snapshot_refs))];
  const evidence: Evidence = { ...deciding.v.evidence, observed: Object.fromEntries(judged.map((j) => [j.key, j.v.evidence.observed])), snapshot_refs: refs };
  if (deciding.v.kind === "pass") {
    // KTD11 — a claim stays uncounted only when it was uncounted in every judged capture.
    const lists = judged.map((j) => (j.v.kind === "pass" ? (j.v.uncounted ?? []) : []));
    const uncounted = (lists[0] ?? []).filter((c) => lists.every((l) => l.includes(c)));
    return { kind: "pass", evidence, snapshot_refs: refs, ...(uncounted.length > 0 ? { uncounted } : {}) };
  }
  const detail = judged.flatMap((j) => (j.v.kind === "fail" ? [`${j.key}: ${j.v.detail}`] : [])).join("; ");
  // SIS-1820 KTD7 — every claim any failing capture failed, never only the deciding capture's.
  const failed_claims = [...new Set(judged.flatMap((j) => (j.v.kind === "fail" ? j.v.failed_claims : [])))];
  return { kind: "fail", evidence, snapshot_refs: refs, detail, failed_claims };
}

/**
 * The ordinary aggregation of a row's rule verdicts, BEFORE terminal construction, so an outcome
 * decision (SIS-1341 KTD4) can interpose without duplicating fail-dominates-unverified.
 */
type Judged =
  | { readonly kind: "unverified"; readonly from: CollectingInstance; readonly reason: UnverifiedReason; readonly diagnostics: readonly Diagnostic[]; readonly evidence_state?: EvidenceState; readonly extra: TerminalExtra }
  | { readonly kind: "fail"; readonly e: EvaluatingInstance; readonly merged: Evidence; readonly limitationsPrefix: string; readonly extra: TerminalExtra }
  | { readonly kind: "pass"; readonly e: EvaluatingInstance; readonly merged: Evidence; readonly extra: TerminalExtra };

/**
 * NOTE SIS-1816 U6 / ADR-0094:D61 / ADR-0094:PA-11 — a judged set of zero is never a pass (ADR-0094:D28): a row whose
 * rules all held, but where a subject the rule does not declare `absent` resolved zero elements in some judged
 * capture, is `subject-missing`. A zero that comes from a MISSING capture never reaches here: that rule's verdict is
 * already `unverified` with the collector's reason, which the row keeps.
 * NOTE A `presence-transition` rule's claim IS its subjects' counts (`expected: { before_count, after_count }`), so a
 * zero it reads is that claim, judged by the operator, exactly as zero is the claim of a subject declared `absent`.
 * Counting it as a missing subject moved 14 of master's passing mermaid rows (c37, c40, c44, c26) to `subject-missing`
 * in the D27 regression. Every other operator, transitions included, still has its zero checked here.
 */
function judgedZeroes(rules: readonly ResolvedRule[], judgements: readonly RuleJudgement[], forms: readonly RuleFormDefinition[]): readonly string[] {
  return judgements.flatMap((j, i) => {
    const counts = j.counts;
    if (counts === undefined || rules[i]!.operator.id === OperatorId.PresenceTransition) return [];
    return countedSubjectsOf(rules[i]!, forms).filter((s) => s.cardinality.kind !== CardinalityKind.Absent && counts.elements[s.semantic_id] === 0).map((s) => `${counts.rule_id}/${s.semantic_id}`);
  });
}

function judge(v: ValidatingInstance, rules: readonly ResolvedRule[], judgements: readonly RuleJudgement[], forms: readonly RuleFormDefinition[]): Judged {
  const first = rules[0];
  if (first === undefined) throw new Error("judge: no rules");
  const verdicts = judgements.map((j) => j.verdict);
  const counts = judgements.flatMap((j) => (j.counts === undefined ? [] : [j.counts]));
  const counted: TerminalExtra = counts.length > 0 ? { counts } : {};
  // Per-rule outcomes travel with the aggregate so a reader sees WHICH rule decided the row.
  const perRule: Diagnostic[] = verdicts.map((x, i) => {
    const id = rules[i]?.rule_id ?? `rule-${i}`;
    switch (x.kind) {
      case "pass":
        return { code: `rule:${id}`, message: "satisfied" };
      case "fail":
        return { code: `rule:${id}`, message: `violated: ${x.detail}` };
      case "unverified":
        return { code: `rule:${id}`, message: `unverified (${x.failure.reason}): ${x.failure.diagnostics.map((d) => d.message).join("; ")}` };
    }
  });
  const unverified = verdicts.find((x): x is Extract<RuleVerdict, { kind: "unverified" }> => x.kind === "unverified");
  // The row's `rule` is the rule that DECIDED it: the first violated rule when any rule failed
  // (a reader of `verifier.rule_id` must see the failing rule, not merely the first declared one).
  const firstFailingIdx = verdicts.findIndex((x) => x.kind === "fail");
  const c = toCollecting(v, { rule: firstFailingIdx >= 0 ? rules[firstFailingIdx]! : first });
  // A conclusively violated rule decides the row even when a sibling rule could not be judged:
  // hiding an established defect behind an incomplete sibling would let the defect survive
  // the row's unverified→pass transition once the sibling is repaired. The incomplete
  // sibling stays visible in the per-rule diagnostics.
  const anyFail = verdicts.some((x) => x.kind === "fail");
  if (unverified !== undefined && !anyFail) {
    return { kind: "unverified", from: c, reason: unverified.failure.reason, diagnostics: [...unverified.failure.diagnostics, ...(rules.length > 1 ? perRule : [])], ...(unverified.failure.evidence_state !== undefined ? { evidence_state: unverified.failure.evidence_state } : {}), extra: counted };
  }
  const judgedIdx = verdicts.map((x, i) => (x.kind === "unverified" ? -1 : i)).filter((i) => i >= 0);
  const judged = judgedIdx.map((i) => verdicts[i] as Extract<RuleVerdict, { kind: "pass" | "fail" }>);
  const judgedRules = judgedIdx.map((i) => rules[i]!);
  const refs = [...new Set(judged.flatMap((j) => j.snapshot_refs))];
  const e: EvaluatingInstance = toEvaluating(c, { snapshot_refs: refs });
  const single = judged.length === 1 ? judged[0]! : undefined;
  const merged: Evidence =
    single !== undefined
      ? single.evidence
      : {
          ...judged[0]!.evidence,
          expected: Object.fromEntries(judged.map((j, i) => [judgedRules[i]!.rule_id, j.evidence.expected])),
          observed: Object.fromEntries(judged.map((j, i) => [judgedRules[i]!.rule_id, j.evidence.observed])),
          snapshot_refs: refs,
        };
  const failingIds = judged.map((j, i) => (j.kind === "fail" ? judgedRules[i]!.rule_id : undefined)).filter((x): x is string => x !== undefined);
  if (failingIds.length > 0) {
    const extra: TerminalExtra = { ...counted, failing_rule_ids: failingIds };
    if (rules.length === 1) return { kind: "fail", e, merged, limitationsPrefix: "", extra };
    const unjudged = unverified === undefined ? "" : ` Unjudged sibling rule(s): ${verdicts.map((x, i) => (x.kind === "unverified" ? rules[i]!.rule_id : undefined)).filter((x) => x !== undefined).join(", ")}.`;
    return { kind: "fail", e, merged, limitationsPrefix: `Failing rule(s): ${failingIds.join(", ")}.${unjudged} `, extra };
  }
  const zeroes = judgedZeroes(rules, judgements, forms);
  if (zeroes.length > 0) {
    return { kind: "unverified", from: c, reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "subject-missing:judged-zero", message: `subject(s) ${zeroes.join(", ")} resolved zero elements in a judged capture; a judged set of zero is never a pass (ADR-0094:D61)` }], extra: counted };
  }
  return { kind: "pass", e, merged, extra: counted };
}

/** The terminal for a judged row; an outcome row's annotation (`extra`) rides with the row's own counts. */
function construct(judged: Judged, extra?: TerminalExtra): TerminalInstance {
  const all: TerminalExtra = { ...judged.extra, ...extra };
  switch (judged.kind) {
    case "unverified":
      return toUnverified(judged.from, judged.reason, judged.diagnostics, { ...(judged.evidence_state !== undefined ? { evidence_state: judged.evidence_state } : {}), ...all });
    case "fail": {
      const failed = toFail(judged.e, judged.merged, all);
      return judged.limitationsPrefix === "" ? failed : Object.freeze({ ...failed, limitations: `${judged.limitationsPrefix}${failed.limitations}` });
    }
    case "pass": {
      const pass = toPass(judged.e, judged.merged, all);
      if (pass.ok) return pass.value;
      return toUnverified(judged.e, pass.error.reason, [{ code: "pass-refused", message: pass.error.detail }], all);
    }
  }
}

function terminate(v: ValidatingInstance, rules: readonly ResolvedRule[], judgements: readonly RuleJudgement[], forms: readonly RuleFormDefinition[]): TerminalInstance {
  return construct(judge(v, rules, judgements, forms));
}

/** SIS-1324: stamp the rule-granular reuse key — what this verdict read — onto the terminal. */
function withRuleSha256(v: ValidatingInstance, rules: readonly ResolvedRule[], t: TerminalInstance): TerminalInstance {
  return Object.freeze({ ...t, rule_sha256: ruleSha256Of(v, rules) });
}

/** An operator's `expected`/`observed` is `unknown` by schema; only an object can take the outcome's extra keys. */
function recordOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : undefined;
}

const OUTCOME_LIMITATIONS = "Observed figure structure, faces and served-asset delivery are not proof of legibility, perception, or accessibility; those are separate rendered/perceptual rows.";

function withOutcomeLimitations(t: TerminalInstance): TerminalInstance {
  return Object.freeze({ ...t, limitations: `${t.limitations} ${OUTCOME_LIMITATIONS}` });
}

/**
 * SIS-1341 KTD4 — an outcome-matrix row: judge the rules as usual, then let the classification
 * decide whether the ordinary disposition stands (annotated), is overridden to a typed unverified
 * (contaminated-state / trigger-unrecorded / closing-evidence-missing / contract-invalid), or is
 * overridden to a tagged fail (ambient / trigger-ineffective). A tagged fail that the rules did
 * not already establish is constructed from the state's snapshot itself, so "the error face was
 * observed" is a disposition with evidence, never a diagnostic on an unverified row.
 */
function terminateOutcome(v: ValidatingInstance, rules: readonly ResolvedRule[], judgements: readonly RuleJudgement[], obligation: Obligation, input: EvaluateInput): TerminalInstance {
  const outcome = obligation.outcome!;
  const judged = judge(v, rules, judgements, input.program.forms);
  const ordinary: OrdinaryState = judged.kind;
  // NOTE SIS-1816 KTD11 — the row's own captures, as its rules are judged on: every capture of its state inside the
  // row's range (the row's layouts ∩ the clause's where words), at every size — an `any` row is no longer read on
  // its first capture only. A row whose range was not captured keeps the state's first snapshot, whose error face it
  // may not hide.
  const taken = input.snapshots.filter((s) => s.state_id === outcome.expected_outcome.state);
  const range = layoutsOfRow(v.applicability.viewport).filter((l) => scopeOf(obligation.applicability).layouts.includes(l));
  const own = taken.filter((s) => range.includes(layoutOfWidth(s.environment.viewport.w)));
  const observed: readonly (Snapshot | undefined)[] = own.length === 0 ? [taken[0]] : own;
  const decided = observed.map((snapshot) => ({ snapshot, decision: decideOutcome(ordinary, { obligation, outcome, binding: input.binding, snapshot, trigger_records: input.trigger_records ?? [], rules }) }));
  const worst = (kind: OutcomeDecision["kind"]) => decided.find((d) => d.decision.kind === kind);
  const { snapshot, decision } = worst("fail") ?? worst("unverified") ?? decided[0]!;
  // A fail the classifier made over rules that held names no failing rule; the rules' own failures keep theirs.
  const extra: TerminalExtra = { outcome: decision.annotation, outcome_evidence: decision.evidence, failing_rule_ids: judged.kind === "fail" ? (judged.extra.failing_rule_ids ?? []) : [] };
  switch (decision.kind) {
    case "keep":
      return withOutcomeLimitations(construct(judged, extra));
    case "unverified": {
      const from = judged.kind === "unverified" ? judged.from : judged.e;
      return withOutcomeLimitations(toUnverified(from, decision.reason, decision.diagnostics, { ...judged.extra, ...extra }));
    }
    case "fail": {
      if (judged.kind !== "unverified") {
        // Splice the outcome's expectation and observation into the rule's evidence BEFORE the
        // instance is built, so the terminal constructor is the only place a fail instance is made.
        const ev = judged.merged;
        const expected = ev.expected !== undefined && recordOf(ev.expected) !== undefined ? { ...recordOf(ev.expected), outcome: decision.expected } : decision.expected;
        const merged: Evidence = { ...ev, expected, observed: { ...recordOf(ev.observed), ...decision.observed } };
        return withOutcomeLimitations(construct({ kind: "fail", e: judged.e, merged, limitationsPrefix: judged.kind === "fail" ? judged.limitationsPrefix : "", extra: judged.extra }, extra));
      }
      // No rule reached a verdict (e.g. the contract forgot the declared-absent rule): the
      // snapshot under the expected state is the observation that establishes the failure.
      if (snapshot === undefined) return withOutcomeLimitations(toUnverified(judged.from, judged.reason, judged.diagnostics, { ...judged.extra, ...extra }));
      const e = toEvaluating(judged.from, { snapshot_refs: [snapshot.snapshot_id] });
      const evidence: Evidence = {
        manifest_ref: snapshot.manifest_ref,
        evidence_state: EvidenceState.Current,
        snapshot_refs: [snapshot.snapshot_id],
        expected: decision.expected,
        observed: decision.observed,
        unit: "count",
        tolerance: 0,
        resolved_count: 1,
        cardinality: { kind: CardinalityKind.Absent },
      };
      const failed = toFail(e, evidence, { ...judged.extra, ...extra });
      return withOutcomeLimitations(Object.freeze({ ...failed, limitations: `${decision.diagnostics.map((d) => d.message).join(" ")} ${failed.limitations}` }));
    }
  }
}

/** A source-approved non-applicability is transported, never evaluated — and it needs no producer, so the
 *  producer-unavailable path terminates it identically (closed accounting cannot depend on which path ran). */
export function transportedInstance(v: ValidatingInstance, obligation: Obligation): TerminalInstance | undefined {
  if (obligation.not_applicable === undefined) return undefined;
  return toUnverified(v, UnverifiedReason.CapabilityUnsupported, [{ code: "not-applicable", message: `source-approved non-applicability transported, not evaluated: ${obligation.not_applicable.rationale}` }], {
    not_applicable: obligation.not_applicable,
    limitations: `Transported not-applicable (authority: ${obligation.not_applicable.authority}); never counted as a pass.`,
  });
}

/** The state words an obligation is listed at (`default,pressed` → two), trimmed and de-duplicated; an outcome entry is one state. */
export function statesOf(obligation: Obligation): readonly string[] {
  if (obligation.outcome !== undefined) return [obligation.applicability.state];
  const words = obligation.applicability.state.split(",").map((w) => w.trim()).filter((w) => w.length > 0);
  return words.length === 0 ? [obligation.applicability.state] : [...new Set(words)];
}

/** The classes an obligation is listed at (`both` → mobile + desktop; `any` and a single class → itself). */
export function classesOf(viewport: ViewportClass): readonly ViewportClass[] {
  return viewport === ViewportClass.Both ? [ViewportClass.Mobile, ViewportClass.Desktop] : [viewport];
}

/**
 * NOTE SIS-1816 KTD3 — a row's applicability is the obligation's surface, state word and consumer with its row
 * LABEL; the obligation's where/width words stay on the obligation. For a legacy obligation this is exactly the
 * applicability it always carried.
 */
function rowApplicability(obligation: Obligation, state: string, viewport: ViewportClass): RowApplicability {
  const o = obligation.applicability;
  return { surface: o.surface, state, viewport, consumer: o.consumer };
}

/** A routed or transported row is not split per layout: it carries the obligation's one label. */
export function routedApplicability(obligation: Obligation): RowApplicability {
  return rowApplicability(obligation, obligation.applicability.state, rowLabelOf(scopeOf(obligation.applicability)));
}

type RequestedScope = Pick<EvaluateInput, "binding" | "requested_states" | "requested_viewport_classes">;

function instanceScope(obligation: Obligation, input?: RequestedScope) {
  const states = statesOf(obligation);
  // Binding state ids can be subset directly. Source-only words (for example
  // `widget-clicked` mapped to binding state `focused` downstream) must remain:
  // this project-agnostic engine does not own the source register's aliases.
  const requestedStates = input?.requested_states === undefined || states.length === 1
    ? states
    : states.filter((state) => !input.binding.states.some((bindingState) => bindingState.state_id === state) || input.requested_states!.includes(state));
  // Only an obligation of several rows (`both`) expands into matrix cells. A fixed-class obligation keeps its
  // one cell even when the caller captured another class so it terminates with
  // the established `viewport-mismatch` row instead of disappearing.
  const obligationClasses = rowClassesOf(obligation.applicability);
  const requestedClasses = input?.requested_viewport_classes === undefined || obligationClasses.length < 2
    ? obligationClasses
    : obligationClasses.filter((viewport) => input.requested_viewport_classes!.includes(viewport));
  return { states, requestedStates, obligationClasses, requestedClasses };
}

/** Explicit focus can limit a run. A contract's default matrix must leave every
 * ledger row visible, including those with no matching rule yet. */
export function matrixOmission(obligations: ObligationList, input: RequestedScope) {
  for (const obligation of obligations.obligations) {
    if (obligation.not_applicable) continue;
    // A review route supplies its own witnesses. It cannot replace a mechanical
    // check on the same obligation, which still needs the listed binding states.
    const mechanical = obligation.verifier_kinds.some(kind => MECHANICAL_KINDS.has(kind));
    const routed = !mechanical && obligations.review_evidence_routes?.some(r => r.obligation_id === obligation.source_obligation_id);
    const { states, requestedStates, obligationClasses, requestedClasses } = instanceScope(obligation, input);
    const state = states.find(id => !requestedStates.includes(id));
    if (!routed && state !== undefined) return "entry " + state + " for " + obligation.source_obligation_id;
    const layout = obligationClasses.find(id => !requestedClasses.includes(id));
    if (layout !== undefined) return "layout " + layout + " for " + obligation.source_obligation_id;
  }
  return undefined;
}

/** One judged instance per (state word × class) of a mechanical obligation. */
export function obligationCells(obligation: Obligation, kind: VerifierKind, input?: RequestedScope): readonly RowApplicability[] {
  if (!MECHANICAL_KINDS.has(kind) || obligation.not_applicable !== undefined) return [routedApplicability(obligation)];
  const { requestedStates, requestedClasses } = instanceScope(obligation, input);
  const cells: RowApplicability[] = [];
  for (const state of requestedStates) for (const viewport of requestedClasses) cells.push(rowApplicability(obligation, state, viewport));
  return cells;
}

/**
 * Whether a rule speaks to a cell: a multi-state obligation's rule belongs to the state it names; a
 * transition rule belongs to the state it starts FROM (SIS-1323 r5: a `rendered → scroll → scrolled`
 * capture is the rendered face's evidence, never the error face's); a class-scoped rule belongs to its class.
 */
function ruleAddressesCell(rule: ClaimSpec, cell: RowApplicability, obligation: Obligation, binding: Binding): boolean {
  // KTD16 — a listed or `all` rule addresses each cell whose state it includes.
  if (statesOf(obligation).length > 1) {
    const ruleStates = rule.applicability.transition !== undefined ? [rule.applicability.transition.from] : ruleStatesOf(rule, binding);
    if (!ruleStates.includes(cell.state)) return false;
  }
  // Only a `both` obligation is split by class; a single-class obligation keeps every rule so a
  // class-mismatched rule still terminates as `viewport-mismatch` (R25), never as "no rule". A rule whose words
  // name no layout (a shape the load hook refused) stays on every row, so its refusal is what the rows show.
  const ruleLayouts = scopeOf(rule.applicability).layouts;
  if (rowClassesOf(obligation.applicability).length > 1 && ruleLayouts.length > 0) {
    return layoutsOfRow(cell.viewport).some((l) => ruleLayouts.includes(l));
  }
  return true;
}

/** One rule instance on one row of an obligation, and the states it is judged in there (none for a transition rule). */
export type RowInstance = { readonly rule: CompiledClaim; readonly row: ViewportClass; readonly states: readonly string[] };

/**
 * NOTE SIS-1816 KTD9 — every rule instance `evaluate` may judge on each row of `obligation`, selected exactly as the
 * evaluator selects them (a mechanical kind the obligation lists, a rule citing the obligation at that kind, the row's
 * state and layouts), with the states each is judged in. The capture planner reads this so the planner and the
 * evaluator agree on which instance is judged where. The evaluator's run-time narrowing (fixture preference, the
 * requested states and classes) only removes instances from this set, so a plan built from it is never short of a
 * capture an instance needs; at worst it plans one an excluded sibling would have needed.
 */
export function rowInstances(obligation: Obligation, program: Program, binding: Binding): readonly RowInstance[] {
  if (obligation.not_applicable !== undefined) return [];
  const out: RowInstance[] = [];
  for (const kind of obligation.verifier_kinds) {
    if (!MECHANICAL_KINDS.has(kind)) continue;
    for (const state of statesOf(obligation)) {
      for (const row of rowClassesOf(obligation.applicability)) {
        const cell = rowApplicability(obligation, state, row);
        for (const rule of program.claims) {
          if (rule.source_obligation_id !== obligation.source_obligation_id || rule.verifier_kind !== kind || !ruleAddressesCell(rule, cell, obligation, binding)) continue;
          out.push({ rule, row, states: rule.applicability.transition === undefined ? judgedStates(rule, obligation, cell, binding) : [] });
        }
      }
    }
  }
  return out;
}

/**
 * NOTE Fixture identity is a PREFERENCE among siblings, never a gate. A shared product contract may
 * carry rules for several fixtures that implement the same source obligation (SIS-1319: the foundation
 * and the temporal fixtures both answer DSB-9200:C5); the capture manifest, not the obligation id, says
 * which fixture produced the evidence, so when any sibling addresses the captured fixture only those
 * siblings are kept and a sibling fixture's subjects are never demanded of this capture. When NONE
 * does, every sibling stays: a rule's `fixture_id` is the fixture it was transcribed against, and the
 * calibration and outcome packs deliberately run that one rule set across mutated fixtures
 * (`faithful` rules judging `fake-worker`, `missing-asset`, `stub-edges` — CRH-0035's healthy /
 * induced-fault / invalid-input matrix). A hard gate turned every one of those rows into `no-rule`
 * (13 engine tests, SIS-1319 re-review). The same preference selects the observation in `observe`.
 */
function preferFixture<T>(items: readonly T[], onFixture: (item: T) => boolean): readonly T[] {
  const matching = items.filter(onFixture);
  return matching.length > 0 ? matching : items;
}

/**
 * A rule addresses the captured fixture when a capture of its state (or transition) carries that
 * fixture's manifest. When collection produced NO capture of that state or transition at all, the
 * rule is retained: its missing evidence must stay visible as the existing typed collection failure
 * (`transition-missing` / `snapshot-missing`), never rewritten as a no-rule failure and never hidden
 * behind a captured sibling (a snapshot rule beside a transition rule on the same fixture).
 * (SIS-1319 landing: this is the predicate `preferFixture` ranks siblings by — the 1318 pinned-document
 * custody below and the 1319 preference compose; neither alone passed both leaves' engine tests.)
 */
function ruleAddressesCapturedFixture(rule: ClaimSpec, input: EvaluateInput): boolean {
  const app = rule.applicability;
  const states = ruleStatesOf(rule, input.binding);
  // The captures this rule would be judged on. With none, the rule is RETAINED whatever its fixture, so
  // the typed collection failure (state-unreachable, transition-missing) stays visible instead of being
  // rewritten as a no-rule failure.
  const relevant = app.transition !== undefined
    ? input.transitions
        .filter((capture) => capture.action_id === app.transition!.action_id && capture.before.state_id === app.transition!.from && capture.after.state_id === app.transition!.to)
        .flatMap((capture) => (capture.before.manifest_ref.fixture_id === capture.after.manifest_ref.fixture_id ? [capture.after.manifest_ref.fixture_id === app.fixture_id] : []))
    : input.snapshots.filter((snapshot) => states.includes(snapshot.state_id))
        .map((snapshot) => snapshot.manifest_ref.fixture_id === stateFixture(rule, snapshot.state_id, input.binding));
  if (relevant.length === 0) return true;
  // A run pinned to ONE document (`--url` / `--fixture`): every state's navigate step names that document
  // (see `targetFor` in run-command), so the capture cannot confirm a rule's `fixture_id` on its own.
  // Custody then follows what the BINDING knows (cross-model round 7, SIS-1318 landing):
  //   - a pinned document the binding never navigates to is a CASE label (the calibration `small` /
  //     `oversized` variants of one served page): every rule is judged on it, as always;
  //   - a pinned document the binding does navigate to is a real fixture: a rule for a sibling fixture
  //     the binding also navigates to is excluded (it would demand that sibling's subjects of this
  //     document, or certify them for a fixture never loaded), while a label the binding never
  //     navigates to (the calibration `stable`) is still judged here.
  if (input.pinned_document !== undefined) {
    const known = new Set(input.binding.states.flatMap((state) => state.setup.filter((step) => step.kind === SetupStepKind.Navigate).map((step) => (step as { fixture_id: string }).fixture_id)));
    if (!known.has(input.pinned_document)) return true;
    return app.fixture_id === input.pinned_document || !known.has(app.fixture_id);
  }
  return relevant.includes(true);
}

function applicabilityMismatch(rule: ResolvedRule, obligation: Obligation, reading: Reading, binding: Binding): { reason: UnverifiedReason; message: string } | undefined {
  const r = rule.applicability;
  const o = obligation.applicability;
  if (r.consumer !== o.consumer) return { reason: UnverifiedReason.ContractInvalid, message: `rule ${rule.rule_id} addresses consumer "${r.consumer}"; the obligation applies to "${o.consumer}"` };
  // KTD4 — an instance's range is the overlap of the rule's and the clause's where words on this row; an empty overlap
  // keeps today's `viewport-mismatch`.
  if (reading.range.length === 0) return { reason: UnverifiedReason.ViewportMismatch, message: `rule ${rule.rule_id} applies at viewport "${reading.label}"; the obligation is listed at "${rowLabelOf(scopeOf(o))}" — evidence from one viewport cannot close an obligation listed at another` };
  // NOTE SIS-1367 #1 — an outcome entry is judged AND classified on one state's snapshot. A rule
  // observed on another state (or on a transition) would let fault-state verdicts sit under a
  // healthy classification whose closing asset came from the clean snapshot.
  if (obligation.outcome !== undefined) {
    if (r.transition !== undefined) return { reason: UnverifiedReason.ContractInvalid, message: `rule ${rule.rule_id} is a transition rule; an outcome entry is judged on the single snapshot of state "${o.state}"` };
    // KTD16 — the rule's resolved states must be exactly the entry's one state.
    const ruleStates = ruleStatesOf(rule, binding);
    if (ruleStates.length !== 1 || ruleStates[0] !== o.state) return { reason: UnverifiedReason.ContractInvalid, message: `rule ${rule.rule_id} is judged on state "${ruleStates.join(", ")}"; outcome entry ${obligation.source_obligation_id} is classified on state "${o.state}" — one state per entry (applicability-mismatch)` };
  }
  return undefined;
}

/**
 * NOTE SIS-1817 KTD9 / KTD12 / ADR-0094:D81 — every keyed binding subject is matched in every capture where it resolved,
 * and each problem is a run diagnostic naming the subject, the element and the key. None skips the element: only a
 * rule that reads its record is left unjudged there (the projection decides that). Reported once per (subject,
 * problem, key), and records-unavailable once per (subject, fixture), so a run at nine widths reports one shared key
 * once. Readiness reads no diagnostic; the rows carry the consequence.
 */
function keyDiagnostics(input: EvaluateInput): Diagnostic[] {
  const out = new Map<string, Diagnostic>();
  const captures = [...input.snapshots, ...input.transitions.flatMap((t) => [t.before, t.after])];
  for (const subject of input.binding.subjects) {
    const key = subject.key;
    if (key === undefined) continue;
    for (const snap of captures) {
      const observed = snap.subjects.find((s) => s.semantic_id === subject.semantic_id);
      if (observed === undefined || observed.elements.length === 0) continue;
      const fixture = snap.manifest_ref.fixture_id;
      const records = recordsFor(input.fixture_tables, fixture, key);
      if (records === undefined) {
        const id = `${subject.semantic_id}|${KeyProblem.RecordsUnavailable}|${fixture}`;
        if (!out.has(id)) out.set(id, { code: KeyProblem.RecordsUnavailable, message: `subject "${subject.semantic_id}": fixture "${fixture}" gave the run no records of table "${key.table}", so no element's record can be read` });
      }
      for (const r of matchKeys(subject.semantic_id, observed.elements, records, key).reports) {
        const id = `${r.subject}|${r.problem}|${r.key ?? `#${r.position}`}`;
        if (!out.has(id)) out.set(id, { code: r.problem, message: r.message });
      }
    }
  }
  return [...out.values()];
}

export function evaluate(input: EvaluateInput): Result<EvaluateOutput, BlockingEvaluation> {
  const diagnostics: Diagnostic[] = [];
  const { program } = input;
  const loadProblems = program.refusals;
  const blockedAtLoad = loadProblems.filter((p) => p.scope === RefusalScope.Contract);
  if (blockedAtLoad[0] !== undefined) return err({ code: blockedAtLoad[0].code, message: blockedAtLoad.map((p) => p.message).join("; ") });
  // NOTE SIS-1816 KTD5/KTD6 — citations and validation are resolved at compile time.
  // Every refused claim still reaches its own rows. Each evaluation owns one execution
  // context, so an edit run cannot reuse observations from the clean run.
  const execute = execution(program);
  const refusedAtLoad: readonly ContractProblem[] = loadProblems.flatMap((p) => (p.scope === RefusalScope.Rule ? [{ kind: UnverifiedReason.ContractInvalid, rule_id: p.rule_id, message: `${p.code}: ${p.message}` }] : []));
  const problems: readonly ContractProblem[] = [...program.problems, ...refusedAtLoad];
  /** Every fixture the run loaded, from its snapshot and transition manifests. */
  const runFixtures = new Set<string>([...input.snapshots.map((snap) => snap.manifest_ref.fixture_id), ...input.transitions.flatMap((capture) => [capture.before.manifest_ref.fixture_id, capture.after.manifest_ref.fixture_id])]);
  // A run pinned to ONE document (`--url` / `--fixture`) captures every state under that document's id, so a
  // rule for a label the binding never navigates to (the calibration `stable`) is "in the run" there exactly
  // as `ruleAddressesCapturedFixture` reads it — judged on the pinned document (SIS-1318 landing, cross-model
  // round 7); the fixture preference below must not drop it first (SIS-1319 landing).
  const navigated = new Set(input.binding.states.flatMap((state) => state.setup.filter((step) => step.kind === SetupStepKind.Navigate).map((step) => (step as { fixture_id: string }).fixture_id)));
  const inRun = (rule: ClaimSpec): boolean => {
    const { fixture_id, states } = rule.applicability;
    if (runFixtures.has(fixture_id)) return true;
    if (input.pinned_document !== undefined) return !navigated.has(fixture_id);
    return states !== undefined && ruleStatesOf(rule, input.binding).some(state => runFixtures.has(stateFixture(rule, state, input.binding)));
  };
  const requested = requestedClaims(input.obligations);
  diagnostics.push(...citationDiagnostics(program, input.obligations));
  // NOTE SIS-1816 ADR-0094:D60 — a refused declaration with no citation has no
  // claim to carry its defect. Keep the compiler's diagnostic on the run instead.
  for (const p of loadProblems) {
    if (p.scope === RefusalScope.Rule && !program.claims.some((r) => r.rule_id === p.rule_id)) diagnostics.push({ code: `contract-invalid:${p.code}`, message: p.message });
  }
  for (const p of problems) if (!("rule_id" in p) && !("rule_ids" in p)) diagnostics.push({ code: "contract-invalid", message: p.message });

  const instances: TerminalInstance[] = [];
  const ruleVerdicts: RuleVerdictEntry[] = [];
  // NOTE SIS-1318 review (cross-model round 6) — a rule that no cell ever consumed is a check that
  // silently vanished: its (fixture, state) pair is one no capture loads (`broken` on the valid fixture),
  // its state is not a word of its obligation, or its fixture was never requested. Every consumed rule
  // is recorded here and the leftovers are named in the run diagnostics — a contract author reads
  // `rule-never-evaluated` instead of believing a green row covered the rule.
  const consumedRules = new Set<CompiledClaim>();
  for (const obligation of input.obligations.obligations) {
    for (const kind of obligation.verifier_kinds) {
      // NOTE ADR-0092 D2 / R3 — one run closes a `both` obligation per class and a multi-state
      // (`default,pressed`) obligation per state word, so the ledger holds one row per
      // obligation × kind × state × class (spec-0423 §5.1) and no cross-run merge exists. Routed and
      // transported kinds keep the obligation's own applicability (one row each — they are not
      // judged on a snapshot). An outcome entry is classified on exactly one state (SIS-1367 #1).
      const cells = obligationCells(obligation, kind, input);
      for (const cell of cells) {
      const pending = createPending({
        run_id: input.run_id,
        source_obligation_id: obligation.source_obligation_id,
        source_revision: obligation.source_revision,
        complete_meaning: obligation.complete_meaning,
        verifier_kind: kind,
        applicability: cell,
      });
      const v = toValidating(pending);
      const transported = transportedInstance(v, obligation);
      if (transported !== undefined) {
        instances.push(withRuleSha256(v, [], transported));
        continue;
      }
      // A row that no rule or producer judged still carries its matrix CLASS (never a tag): the
      // matrix reader keys on it, and a classless routed/no-rule row would vanish from
      // `healthy_not_passing` (SIS-1367 #5). `decideOutcome` is not consulted for these.
      const classed: TerminalExtra = obligation.outcome !== undefined ? { outcome: { outcome_class: obligation.outcome.outcome_class } } : {};
      if (!MECHANICAL_KINDS.has(kind)) {
        instances.push(
          toUnverified(v, UnverifiedReason.CapabilityUnsupported, [{ code: "routed", message: `${kind} evidence is outside the mechanical vocabulary; routed to design_review / the perceptual packet` }], {
            limitations: `${kind} verification is not decidable by geometry or computed style; this row awaits the routed producer.`,
            ...classed,
          }),
        );
        continue;
      }
      // NOTE SIS-1319 landing — a product contract is the UNION of every leaf's rules on one consumer, so an
      // obligation's siblings now include rules transcribed against fixtures this run never loaded at all
      // (the reveal leaf's `uncommitted` rows beside the temporal leaf's `default` rows under C1). A rule
      // whose fixture is nowhere in the run is not a sibling of this run when any sibling's fixture is —
      // its state was never captured, so the per-state preference below could not tell it apart and its
      // subjects were demanded of a binding that never declared them. When NO sibling's fixture is in the
      // run (the calibration and outcome packs judge mutated fixtures with the `faithful` rule set), every
      // sibling stays, exactly as before.
      const rulesForKind = preferFixture(
        preferFixture(
          program.claims.filter((r) => r.source_obligation_id === obligation.source_obligation_id && r.verifier_kind === kind && ruleAddressesCell(r, cell, obligation, input.binding)),
          inRun,
        ),
        (r) => ruleAddressesCapturedFixture(r, input),
      );
      if (rulesForKind.length === 0) {
        if (obligation.unsupported_by_engine !== undefined) {
          const u = obligation.unsupported_by_engine;
          instances.push(
            toUnverified(v, UnverifiedReason.CapabilityUnsupported, [{ code: "unsupported-by-engine", message: u.limitation }, ...u.supporting_evidence.map((s) => ({ code: "supporting-evidence", message: `${s} (supporting evidence, not acceptance evidence for this obligation)` }))], {
              limitations: `${u.limitation}. Supporting (not acceptance) evidence: ${u.supporting_evidence.join(", ") || "none"}.`,
              ...classed,
            }),
          );
        } else {
          instances.push(toUnverified(v, UnverifiedReason.SubjectMissing, [{ code: "no-rule", message: `no rule in contract ${input.binding.contract_id} covers ${obligation.source_obligation_id} (${kind})` }], classed));
        }
        continue;
      }
      for (const r of rulesForKind) consumedRules.add(r);
      // A rule may only close an obligation whose consumer and viewport it actually addresses —
      // otherwise a mobile calibration observation could be transcribed as desktop production
      // conformance under the obligation's own applicability.
      const judgements = rulesForKind.map((r): RuleJudgement => {
        const reading = readingOf(r, obligation, cell, input);
        // ADR-0094:D60 — a rule the load hook refused reads `contract-invalid` before anything else is asked of it:
        // its words may be the very defect (no `where`), so its range cannot turn its rows into a mismatch.
        const mismatch = problemsFor(refusedAtLoad, r.rule_id).length > 0 ? undefined : applicabilityMismatch(r, obligation, reading, input.binding);
        if (mismatch !== undefined) return { verdict: { kind: "unverified", failure: { reason: mismatch.reason, diagnostics: [{ code: "applicability-mismatch", message: mismatch.message }] } } };
        return judgeRule(r, obligation, cell, reading, input, problems, execute);
      });
      // SIS-1820 KTD7 — from the SAME judgements the row folds, so an entry can never disagree with its row.
      for (const [i, j] of judgements.entries()) ruleVerdicts.push(ruleVerdictEntry(rulesForKind[i]!, obligation, kind, cell, j.verdict));
      // Moving a declaration or reordering an unrelated read does not change the claim.
      // Only the resolved evidence belongs on the terminal and in its reuse hash.
      const resolvedRules = rulesForKind.map(({ instruction: _instruction, span: _span, ...rule }) => rule);
      const terminal = obligation.outcome !== undefined ? terminateOutcome(v, resolvedRules, judgements, obligation, input) : terminate(v, resolvedRules, judgements, input.program.forms);
      instances.push(withRuleSha256(v, resolvedRules, terminal));
      }
    }
  }

  // A listed obligation's rule that no cell consumed: its state is not one of the obligation's words, or
  // its (fixture, state) pair is one no capture in this run loaded. Named, never silently dropped.
  // A rule for a fixture this run never loaded is expected (a shared product contract carries every
  // consumer's rules); the defect is a rule for a LOADED fixture that no cell reached.
  const loadedFixtures = new Set(input.snapshots.map((s) => s.manifest_ref.fixture_id));
  for (const r of program.claims) {
    if (!requested(r) || consumedRules.has(r) || !loadedFixtures.has(r.applicability.fixture_id)) continue;
    const app = r.applicability;
    const states = ruleStatesOf(r, input.binding);
    const where = app.transition !== undefined ? `transition ${app.transition.from} →(${app.transition.action_id})→ ${app.transition.to}` : states.length === 1 ? `state "${states[0]}"` : `states "${states.join(", ")}"`;
    diagnostics.push({ code: "rule-never-evaluated", message: `rule ${r.rule_id} (${r.source_obligation_id}, ${r.verifier_kind}) was consumed by no row: fixture "${app.fixture_id}" at ${where} matches no cell this run judged — the obligation's state words, the requested states, or the fixture the state loads do not include it` });
  }

  // R21 — unbound native controls inside the governed surface need disposition; they cannot hide.
  const seen = new Set<string>();
  for (const s of input.snapshots) {
    for (const u of s.unbound_native_controls) {
      // One disposition row per control, not per state it was seen in.
      const key = u.locator;
      if (seen.has(key)) continue;
      seen.add(key);
      const pending = createPending({
        run_id: input.run_id,
        source_obligation_id: `${UNBOUND_CONTROL_PREFIX}${u.locator}`,
        source_revision: input.document_revision ?? input.obligations.obligations[0]?.source_revision ?? "unknown",
        complete_meaning: `Unbound native control <${u.tag}> "${u.text_content}" at ${u.locator} inside the governed surface requires disposition (bind it, exclude it with authority, or repair it).`,
        verifier_kind: VerifierKind.Measure,
        applicability: { surface: input.binding.native_control_inventory.scope_locator, state: s.state_id, viewport: viewportClassOf(s.environment.viewport.w), consumer: input.binding.consumer_id },
      });
      instances.push(
        toUnverified(toValidating(pending), UnverifiedReason.SubjectMissing, [{ code: "unbound-native-control", message: `<${u.tag}> "${u.text_content}" (${u.rect.width}×${u.rect.height} css-px) at ${u.locator} is not bound to any declared control subject — disposition required` }], {
          limitations: "An unbound native control is not evidence of a design defect; it is an unaccounted subject that blocks a fully-passing surface until dispositioned.",
        }),
      );
    }
  }

  diagnostics.push(...keyDiagnostics(input));
  return ok({ instances, diagnostics, rule_verdicts: ruleVerdicts });
}
