// NOTE SIS-1820 U6 / ADR-0094:D106–D113 — the edit check's pure core: what each edit's run came to, and the summary's
// `edit_check` built from those results and the correct-page run's per-rule verdicts. Nothing here touches a page.
//
// Two readings carry the design:
// - A catch is a rule instance of the edit's clause that FAILS on the edited page and PASSES on the correct page
//   (ADR-0094:D106), paired by rule, clause, verifier kind and row cell (KTD9). An instance that already fails, or is
//   unverified, on the correct page cannot catch anything: the edit did not cause its failure.
// - Coverage is counted in claims of the rule as written (ADR-0094:D110), over every rule with an instance the
//   correct-page run judged, whatever its disposition there (KTD9). So a rule red or unverified on the correct page
//   stays in the check, and its claims read uncovered: it was never tested.
import { RuleDisposition, type CollectionFailure, type RuleVerdictEntry } from "../evaluate/evaluate";
import type { ClaimSpec } from "../dvl/operands";
import { EditCheckStatus, EditDisposition, EditOutcome, type EditCheck, type EditEntry, type EditPageLoads, type UncoveredClaim } from "../schema/edit-check-schema";
import { claimsOf, lineCitesOf } from "./claims";
import { LoadedEditKind, type EditsFile, type RunnableEdit } from "./edits-schema";

/** One capture key of S with the page's fingerprint before and after the edit (ADR-0094:D108). */
export type EditFingerprint = { readonly before: string; readonly after: string };

export enum EditRunKind {
  /** The edit is broken (ADR-0094:D107): it never reached a judgement. */
  Broken = "broken",
  /** The edit ran on its own load and its clause's instances were judged on the edited page. */
  Judged = "judged",
}
export type EditRun = { readonly collection_failures?: readonly CollectionFailure[] } & (
  | { readonly kind: EditRunKind.Broken; readonly error: string }
  | { readonly kind: EditRunKind.Judged; readonly verdicts: readonly RuleVerdictEntry[] }
);

/**
 * ADR-0094:D107, D108 — an edit that ran is broken when an apply failed anywhere it was applied, or when it changed
 * nothing: every after fingerprint equals the one taken before it. With no key fingerprinted at all there is no
 * evidence the edit changed anything, so that is broken too (fail-closed, as a fingerprint collision is, KTD12).
 */
export function judgedOrBroken(fingerprints: readonly EditFingerprint[], applyErrors: readonly string[], verdicts: readonly RuleVerdictEntry[]): EditRun {
  if (applyErrors.length > 0) return { kind: EditRunKind.Broken, error: applyErrors.join("; ") };
  if (fingerprints.length === 0) return { kind: EditRunKind.Broken, error: "the edit's state was captured at no key, so no fingerprint shows whether the edit changed the page" };
  if (fingerprints.every((f) => f.before === f.after)) return { kind: EditRunKind.Broken, error: `the edit changed nothing on the page: the fingerprint at each of its ${fingerprints.length} capture key(s) is the same before and after it (ADR-0094:D108)` };
  return { kind: EditRunKind.Judged, verdicts };
}

const cellKey = (v: RuleVerdictEntry): string => `${v.rule_id}\u0000${v.source_obligation_id}\u0000${v.verifier_kind}\u0000${v.applicability.state}\u0000${v.applicability.viewport}`;

function dispositionOf(d: RuleDisposition): EditDisposition {
  switch (d) {
    case RuleDisposition.Pass:
      return EditDisposition.Pass;
    case RuleDisposition.Fail:
      return EditDisposition.Fail;
    case RuleDisposition.Unverified:
      return EditDisposition.Unverified;
  }
}

/** A catch: the edited page's fail paired with the correct page's pass, with the claims the instance failed. */
type Catch = { readonly verdict: RuleVerdictEntry; readonly failed_claims: readonly string[] };

type Classified = { readonly entry: EditEntry; readonly catches: readonly Catch[] };

function classify(edit: RunnableEdit, run: EditRun, correct: ReadonlyMap<string, RuleVerdictEntry>): Classified {
  const head = {
    edit_id: edit.edit_id, cites: { id: edit.cites.id, revision: edit.cites.revision }, state: edit.state,
    ...(run.collection_failures && { collection_failures: [...run.collection_failures] }),
  };
  if (run.kind === EditRunKind.Broken) return { entry: { ...head, outcome: EditOutcome.Broken, error: run.error }, catches: [] };
  // Only the instances of the edit's clause count (ADR-0094:D106), whatever else the evaluation produced.
  const mine = run.verdicts.filter((v) => v.source_obligation_id === edit.cites.id && (!edit.boundary_rules || edit.boundary_rules.includes(v.rule_id)));
  const catches = mine.flatMap((v): Catch[] => (v.disposition === RuleDisposition.Fail && correct.get(cellKey(v))?.disposition === RuleDisposition.Pass ? [{ verdict: v, failed_claims: v.failed_claims }] : []));
  if (catches.length > 0) {
    const failing = catches.map((c) => ({ rule_id: c.verdict.rule_id, cites: edit.cites.id, viewport: c.verdict.applicability.viewport, failed_claims: [...c.failed_claims] }));
    return { entry: { ...head, outcome: EditOutcome.Caught, failing }, catches };
  }
  // A missed edit lists each judged instance on both pages; an instance with no correct-page partner was never judged
  // there, which reads as unverified. An edit whose state no instance of its clause is judged in lists none.
  const judged = mine.map((v) => ({ rule_id: v.rule_id, cites: edit.cites.id, viewport: v.applicability.viewport, edited: dispositionOf(v.disposition), correct: dispositionOf(correct.get(cellKey(v))?.disposition ?? RuleDisposition.Unverified) }));
  return { entry: { ...head, outcome: EditOutcome.Missed, judged }, catches: [] };
}

export type EditCheckInput = {
  readonly file: EditsFile;
  /** One per element of `file.edits`, in file order; an edit broken at load has its load error here. */
  readonly runs: readonly EditRun[];
  /** The correct-page run's per-rule verdicts (`EvaluateOutput.rule_verdicts`). */
  readonly correct: readonly RuleVerdictEntry[];
  /** The contract's rules after expansion, in contract order: each rule id's claims are read from its first rule. */
  readonly rules: readonly ClaimSpec[];
  readonly wall_ms: number;
  readonly page_loads: EditPageLoads;
};

const countsOf = (entries: readonly EditEntry[], uncovered: readonly UncoveredClaim[]): EditCheck["counts"] => ({
  caught: entries.filter((e) => e.outcome === EditOutcome.Caught).length,
  missed: entries.filter((e) => e.outcome === EditOutcome.Missed).length,
  broken: entries.filter((e) => e.outcome === EditOutcome.Broken).length,
  uncovered: uncovered.length,
});

/** ADR-0094:D112 — the `edit_check` of a run that enumerated its edits file and judged it against the correct page. */
export function editCheckOf(input: EditCheckInput): EditCheck {
  const correct = new Map(input.correct.map((v) => [cellKey(v), v]));
  const classified = input.file.edits.map((loaded, i): Classified => {
    if (loaded.kind === LoadedEditKind.Broken) return { entry: { edit_id: loaded.edit_id, cites: loaded.cites, state: loaded.state, outcome: EditOutcome.Broken, error: loaded.error }, catches: [] };
    return classify(loaded.edit, input.runs[i] ?? { kind: EditRunKind.Broken, error: "the edit did not run" }, correct);
  });

  // ADR-0094:D111 — a claim is covered by a caught edit that fails it in an instance of the edit's clause that passes
  // on the correct page (every catch already is one); a line claim must also cite that clause.
  const firstRule = new Map<string, ClaimSpec>();
  for (const r of input.rules) if (!firstRule.has(r.rule_id)) firstRule.set(r.rule_id, r);
  const covered = new Set<string>();
  input.file.edits.forEach((loaded, i) => {
    if (loaded.kind !== LoadedEditKind.Runnable) return;
    const clause = loaded.edit.cites.id;
    for (const c of classified[i]!.catches) {
      const rule = firstRule.get(c.verdict.rule_id);
      const lineCites = rule === undefined ? undefined : lineCitesOf(rule);
      for (const claim of c.failed_claims) {
        const cites = lineCites?.get(claim);
        if (cites !== undefined && !cites.includes(clause)) continue;
        covered.add(`${c.verdict.rule_id}\u0000${claim}`);
      }
    }
  });
  // Every rule the correct-page run judged, once per rule and claim (ADR-0094:D110), in contract order.
  const judgedRules = new Set(input.correct.map((v) => v.rule_id));
  const uncovered: UncoveredClaim[] = [...firstRule.values()].filter((r) => judgedRules.has(r.rule_id)).flatMap((r) => claimsOf(r).filter((claim) => !covered.has(`${r.rule_id}\u0000${claim}`)).map((claim) => ({ rule_id: r.rule_id, claim })));

  const entries = classified.map((c) => c.entry);
  return { path: input.file.path, sha256: input.file.sha256, status: EditCheckStatus.Ran, entries, uncovered, counts: countsOf(entries, uncovered), wall_ms: input.wall_ms, page_loads: input.page_loads };
}

const NO_LOADS: EditPageLoads = { edit_loads: 0, transition_resets: 0, step_resets: 0 };

/** ADR-0094:D104 — an edits file that cannot be enumerated: no entry ran, and the diagnostic names the problem. */
export function invalidEditCheck(path: string, sha256: string, diagnostic: string): EditCheck {
  return { path, sha256, status: EditCheckStatus.Invalid, diagnostic, entries: [], uncovered: [], counts: countsOf([], []), wall_ms: 0, page_loads: NO_LOADS };
}

/** ADR-0094:D114 — the correct-page run was blocked or unavailable, so no edit ran; the diagnostic is that run's reason. */
export function notRunEditCheck(path: string, sha256: string, reason: string): EditCheck {
  return { path, sha256, status: EditCheckStatus.NotRun, diagnostic: reason, entries: [], uncovered: [], counts: countsOf([], []), wall_ms: 0, page_loads: NO_LOADS };
}

/** Report the full set of outstanding claims without claiming any catches. */
export function deferredMechanicalCheck(file: EditsFile, correct: EditCheckInput["correct"], rules: EditCheckInput["rules"]): EditCheck {
  const pending = editCheckOf({ file: { ...file, edits: [] }, runs: [], correct, rules, wall_ms: 0, page_loads: NO_LOADS });
  return { ...pending, status: EditCheckStatus.NotRun, diagnostic: "Fix clean rule failures or missing evidence, then rerun all mechanical checks." };
}

export enum EditCheckVerdict {
  /** Nothing in the edit check changes the run's exit. */
  Clear = "clear",
  /** A missed or broken edit, or an uncovered claim: exit 1, as a failing row (ADR-0094:D112). */
  Failing = "failing",
  /** The file could not be enumerated: exit 2, as a blocking run diagnostic (ADR-0094:D112). */
  Blocking = "blocking",
}

/** How an edit check bears on the run's exit (KTD14). A `not-run` check leaves the correct-page run's exit (D114). */
export function editCheckVerdict(check: EditCheck): EditCheckVerdict {
  switch (check.status) {
    case EditCheckStatus.Invalid:
      return EditCheckVerdict.Blocking;
    case EditCheckStatus.NotRun:
      return EditCheckVerdict.Clear;
    case EditCheckStatus.Ran:
      return check.counts.missed + check.counts.broken + check.counts.uncovered > 0 ? EditCheckVerdict.Failing : EditCheckVerdict.Clear;
  }
}

/** The printed counts line (ADR-0094:D112), with the edit run's loads after the counts (ADR-0094:D113). */
export function editCheckLine(check: EditCheck): string {
  const { caught, missed, broken, uncovered } = check.counts;
  const { edit_loads, transition_resets, step_resets } = check.page_loads;
  const why = check.diagnostic === undefined ? "" : ` (${check.diagnostic})`;
  return `edit check ${check.status}${why}: ${caught} caught · ${missed} missed · ${broken} broken · ${uncovered} uncovered · loads edit_loads ${edit_loads} + transition_resets ${transition_resets} + step_resets ${step_resets} · ${check.wall_ms} ms`;
}
