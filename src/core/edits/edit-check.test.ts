import { compileFixture } from "../test-binding";
// proves ADR-0094:D106 (a catch is a fail on the edited page paired with a pass on the correct page; fail on both,
//        unverified-then-fail and fail-then-unverified are not; an edit whose state no instance of its clause is
//        judged in is missed) / ADR-0094:D107 + ADR-0094:D108 (broken precedence: an apply error or an unchanged
//        fingerprint is broken even when an instance fails) / ADR-0094:D110 + ADR-0094:D111 (coverage per rule and
//        claim, once; a line claim failed by a caught edit whose clause the claim does not cite stays uncovered) /
//        ADR-0094:D112 + ADR-0094:D114 (exits: missed, broken or uncovered → failing; invalid → blocking; not-run →
//        clear) / ADR-0094:D29 (the two named controls beside a faithful and a violating case) · plan-0654 U6
// Pure, no browser. Plausible violator rejected: a classifier that counts any `fail` as caught (it would credit an
// instance already red on the correct page).
import { describe, expect, test } from "bun:test";
import { VerifierKind, ViewportClass } from "../enums";
import { RuleDisposition, type RuleVerdictEntry } from "../evaluate/evaluate";
import { decodeRunSummary } from "../schema/run-summary-schema";
import { EditCheckStatus, EditOutcome } from "../schema/edit-check-schema";
import { profileV1, scopeBinding, obligationsFor } from "../test-support";
import { EditCheckVerdict, editCheckOf, editCheckVerdict, EditRunKind, invalidEditCheck, judgedOrBroken, notRunEditCheck, type EditRun } from "./edit-check";
import { EditBodyKind, LoadedEditKind, type EditsFile, type LoadedEdit } from "./edits-schema";
import { RULE_CLAIM } from "./claims";
import { UnverifiedReason } from "../enums";

// One line with two independent claims. An edit attributed to A cannot cover the gap on B.
const obligations = obligationsFor(["T", "A", "B"]);
const dvl = `@dvl 2;
@contract calibration-controls 1 {
  source: X r;
  profile: test-profile 1;
}
@rule title {
  cite: "T" "r";
  fixture: "page";
  in: "default";
  where: "all";
  verify: measure;
  capability: visible-text;
  @text answer { text: "Inbox"; normalize-whitespace: true; }
}
@rule row {
  cite: "A" "r";
  cite: "B" "r";
  fixture: "page";
  in: "default";
  where: "all";
  verify: measure;
  capability: layout-box;
  within: {"subject":"row","count":3};
  @line {
    tolerance: 0;
    parts: icon, name, range;
    in-order: A;
    even-gaps: B;
    unclaimed: on-one-line starts-at gives-way equal nearer-than hides-only-when-not-fit;
  }
}`;
const result = compileFixture(dvl, {
  profile: profileV1(), binding: scopeBinding(),
  obligations: { ...obligations, obligations: obligations.obligations.map(o => ({ ...o, source_revision: "r" })) },
});
if (!result.ok) throw Error(result.error);
const rules = result.value.claims;
test("the compiled edit case has one title decision and a row decision cited by both clauses", () => {
  expect(result.value.problems).toEqual([]);
  expect(result.value.refusals).toEqual([]);
  expect(rules.map(r => [r.rule_id, r.source_obligation_id])).toEqual([["title", "T"], ["row", "A"], ["row", "B"]]);
});

const cell = (viewport: ViewportClass) => ({ surface: "page", state: "default", viewport, consumer: "c" });
const verdict = (rule_id: string, clause: string, viewport: ViewportClass, d: RuleDisposition, failed: readonly string[] = [RULE_CLAIM]): RuleVerdictEntry => {
  const key = { rule_id, source_obligation_id: clause, verifier_kind: VerifierKind.Measure, applicability: cell(viewport) };
  switch (d) {
    case RuleDisposition.Pass:
      return { ...key, disposition: d };
    case RuleDisposition.Fail:
      return { ...key, disposition: d, failed_claims: failed };
    case RuleDisposition.Unverified:
      return { ...key, disposition: d, reason: UnverifiedReason.SubjectMissing };
  }
};
const M = ViewportClass.Mobile;
const runnable = (edit_id: string, clause: string): LoadedEdit => ({ kind: LoadedEditKind.Runnable, edit: { edit_id, cites: { id: clause, revision: "r" }, builds: "b", state: "default", body: { kind: EditBodyKind.Css, css: "x{color:red}" } } });
const fileOf = (edits: readonly LoadedEdit[]): EditsFile => ({ path: "/e.json", sha256: "0".repeat(64), edits });
const judged = (...verdicts: RuleVerdictEntry[]): EditRun => ({ kind: EditRunKind.Judged, verdicts });
const LOADS = { edit_loads: 1, transition_resets: 0, step_resets: 0 };
const check = (edits: readonly LoadedEdit[], runs: readonly EditRun[], correct: readonly RuleVerdictEntry[]) => editCheckOf({ file: fileOf(edits), runs, correct, rules, wall_ms: 5, page_loads: LOADS });

describe("editCheckOf — ADR-0094:D106: a catch is a fail the correct page passes", () => {
  test("faithful case: fail on the edited page, pass on the correct page → caught, naming the instance and its claims", () => {
    const ec = check([runnable("e", "T")], [judged(verdict("title", "T", M, RuleDisposition.Fail))], [verdict("title", "T", M, RuleDisposition.Pass)]);
    expect(ec.entries[0]).toEqual({ edit_id: "e", cites: { id: "T", revision: "r" }, state: "default", outcome: EditOutcome.Caught, failing: [{ rule_id: "title", cites: "T", viewport: M, failed_claims: [RULE_CLAIM] }] });
  });

  test("a broken edit retains its capture failure even when no key could be fingerprinted", () => {
    const collection_failures = [{ state_id: "default", reason: UnverifiedReason.StateUnreachable, detail: "left default" }];
    const run = { ...judgedOrBroken([], [], []), collection_failures };
    expect(check([runnable("e", "T")], [run], []).entries[0]).toMatchObject({ outcome: EditOutcome.Broken, collection_failures });
  });

  test("negative control: fail on both pages, fail over unverified, and unverified over pass are each missed, with both dispositions listed", () => {
    for (const [correct, edited] of [[RuleDisposition.Fail, RuleDisposition.Fail], [RuleDisposition.Unverified, RuleDisposition.Fail], [RuleDisposition.Pass, RuleDisposition.Unverified]] as const) {
      const ec = check([runnable("e", "T")], [judged(verdict("title", "T", M, edited))], [verdict("title", "T", M, correct)]);
      expect(ec.entries[0]!.outcome).toBe(EditOutcome.Missed);
      expect(ec.entries[0]!.judged as unknown).toEqual([{ rule_id: "title", cites: "T", viewport: M, edited: edited as string, correct: correct as string }]);
    }
  });

  test("an edit whose state no instance of its clause is judged in is missed, with no judged instance", () => {
    const ec = check([runnable("e", "T")], [judged()], [verdict("title", "T", M, RuleDisposition.Pass)]);
    expect(ec.entries[0]).toMatchObject({ outcome: EditOutcome.Missed, judged: [] });
  });

  test("an instance of another clause never makes a catch", () => {
    const ec = check([runnable("e", "T")], [judged(verdict("row", "A", M, RuleDisposition.Fail, ["in_order"]))], [verdict("row", "A", M, RuleDisposition.Pass)]);
    expect(ec.entries[0]!.outcome).toBe(EditOutcome.Missed);
  });
});

describe("judgedOrBroken — ADR-0094:D107 / ADR-0094:D108: broken comes before any judgement", () => {
  const failing = [verdict("title", "T", M, RuleDisposition.Fail)];
  test("D29 named control: every after fingerprint equal to its before is broken, even when an instance fails", () => {
    expect(judgedOrBroken([{ before: "a", after: "a" }, { before: "b", after: "b" }], [], failing).kind).toBe(EditRunKind.Broken);
  });
  test("an apply error is broken with the error", () => {
    expect(judgedOrBroken([{ before: "a", after: "z" }], ["boom"], failing)).toEqual({ kind: EditRunKind.Broken, error: "boom" });
  });
  test("no fingerprinted key is broken (fail-closed)", () => {
    expect(judgedOrBroken([], [], failing).kind).toBe(EditRunKind.Broken);
  });
  test("one key changed is enough to judge", () => {
    expect(judgedOrBroken([{ before: "a", after: "a" }, { before: "b", after: "c" }], [], failing)).toEqual({ kind: EditRunKind.Judged, verdicts: failing });
  });
});

describe("editCheckOf — ADR-0094:D110 / ADR-0094:D111: coverage", () => {
  const correct = [verdict("title", "T", M, RuleDisposition.Pass), verdict("row", "A", M, RuleDisposition.Pass), verdict("row", "B", M, RuleDisposition.Pass)];

  test("D29 named control: a claim no edit fails is uncovered, listed once per rule and claim", () => {
    const ec = check([runnable("e", "T")], [judged(verdict("title", "T", M, RuleDisposition.Fail), verdict("title", "T", ViewportClass.Desktop, RuleDisposition.Fail))], [...correct, verdict("title", "T", ViewportClass.Desktop, RuleDisposition.Pass)]);
    expect(ec.uncovered).toEqual([{ rule_id: "row", claim: "in_order" }, { rule_id: "row", claim: "even_gaps" }]);
    expect(ec.counts).toEqual({ caught: 1, missed: 0, broken: 0, uncovered: 2 });
  });

  test("a line claim failed by a caught edit whose clause the claim does not cite stays uncovered", () => {
    // The edit cites A; the A instance fails in_order AND even_gaps, but even_gaps cites only B.
    const ec = check([runnable("e", "A")], [judged(verdict("row", "A", M, RuleDisposition.Fail, ["in_order", "even_gaps"]))], correct);
    expect(ec.entries[0]!.outcome).toBe(EditOutcome.Caught);
    expect(ec.uncovered).toEqual([{ rule_id: "title", claim: RULE_CLAIM }, { rule_id: "row", claim: "even_gaps" }]);
  });

  test("a broken edit covers nothing", () => {
    const ec = check([runnable("e", "T")], [{ kind: EditRunKind.Broken, error: "x" }], correct);
    expect(ec.uncovered.map((u) => u.rule_id)).toContain("title");
    expect(ec.counts.broken).toBe(1);
  });

  test("an edit broken at load keeps its id, citation and state, and its error", () => {
    const ec = check([{ kind: LoadedEditKind.Broken, edit_id: "g", cites: { id: "T", revision: "r" }, state: "ghost", error: "the state ghost is not one the binding declares" }], [{ kind: EditRunKind.Broken, error: "ignored" }], correct);
    expect(ec.entries[0]).toEqual({ edit_id: "g", cites: { id: "T", revision: "r" }, state: "ghost", outcome: EditOutcome.Broken, error: "the state ghost is not one the binding declares" });
  });
});

describe("editCheckVerdict — ADR-0094:D112 / ADR-0094:D114: how the check bears on the exit", () => {
  const correct = [verdict("title", "T", M, RuleDisposition.Pass)];
  test("faithful: every edit caught and every claim covered is clear", () => {
    expect(editCheckVerdict(check([runnable("e", "T")], [judged(verdict("title", "T", M, RuleDisposition.Fail))], correct))).toBe(EditCheckVerdict.Clear);
  });
  test("violating: a missed edit, a broken edit, or an uncovered claim is failing", () => {
    expect(editCheckVerdict(check([runnable("e", "T")], [judged(verdict("title", "T", M, RuleDisposition.Pass))], correct))).toBe(EditCheckVerdict.Failing);
    expect(editCheckVerdict(check([runnable("e", "T")], [{ kind: EditRunKind.Broken, error: "x" }], correct))).toBe(EditCheckVerdict.Failing);
  });
  test("invalid is blocking; not-run is clear (the correct-page run keeps its own exit)", () => {
    expect(editCheckVerdict(invalidEditCheck("/e.json", "", "not JSON"))).toBe(EditCheckVerdict.Blocking);
    expect(editCheckVerdict(notRunEditCheck("/e.json", "", "blocked"))).toBe(EditCheckVerdict.Clear);
    expect(notRunEditCheck("/e.json", "", "blocked").status).toBe(EditCheckStatus.NotRun);
  });
});

describe("the edit check decodes inside a run summary (ADR-0094:D112)", () => {
  test("a summary carrying each status of edit_check decodes, and an excess member is refused", () => {
    const base = { head: { commit: "0".repeat(40), dirty: false }, inputs: { contract_version: "1", binding_version: "b", profile_version: "1", obligation_list_ref: "o" }, served: { asset_identity: { js: "", css: "", source_commit: "0".repeat(40), source_diff_sha256: "0".repeat(64) } }, fixtures: [], captures: [], rows: [], matrix: { entries: [], healthy_not_passing: [], build_identities: [], fixture_hashes_by_class: {}, inconsistent: [] }, run_diagnostics: [], reconciliation: { obligations_in: 0, rows_out: 0, missing: [], unlisted: [] }, costs: { captures: 0, wall_ms: 0, files: 1, bytes: 0, page_loads: { state_matrix: 0, transition_resets: 0, step_resets: 0 } }, budget: { capture_ms: null, run_ms: null, ok: true } };
    const ran = check([runnable("e", "T")], [judged(verdict("title", "T", M, RuleDisposition.Fail))], [verdict("title", "T", M, RuleDisposition.Pass)]);
    const broken = check([runnable("e", "T")], [{ kind: EditRunKind.Broken, error: "unreachable",
      collection_failures: [{ state_id: "default", reason: UnverifiedReason.StateUnreachable, detail: "wrong state" }] }], []);
    for (const ec of [ran, broken, invalidEditCheck("/e.json", "", "not JSON"), notRunEditCheck("/e.json", "", "blocked")]) {
      const decoded = decodeRunSummary(JSON.parse(JSON.stringify({ ...base, edit_check: ec })));
      if (!decoded.ok) throw new Error(JSON.stringify(decoded.error));
    }
    expect(decodeRunSummary(JSON.parse(JSON.stringify({ ...base, edit_check: { ...ran, extra: 1 } }))).ok).toBe(false);
  });
});
