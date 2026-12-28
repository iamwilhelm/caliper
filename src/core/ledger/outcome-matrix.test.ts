// proves SIS-1341:AC5 (R24: no substitution in the ledger; R26: no competing gate) / SIS-1341:P-legacy-1 / ADR-0094:C-legacy-5 (closed accounting: unusable evidence cannot become a pass; I8)
//        R4 / I4 (§8.8: rows of one matrix share build identity and fixture hash) / IT2 / IT9 / AC12 (core half) / AC13 (I8 scan) / KTD4
// `outcomeMatrixView(runs)` is a READER over ledger rows from several runs (one run per state): per matrix
// entry it selects the row from the run whose requested state is the entry's expected state and reports
// `healthy_not_passing` — the field a consumer must read before crediting any fault row. It carries no
// overall/summary/score/ready field; §8.8 inconsistency is reported by naming rows, not by deciding.
// Plausible violators: a consumer that reads `status === pass` on ANY row (the fault pass "covers" the
// healthy fail — IT2); a view with an `overall` or `conformant` field (IT9); one that merges rows from two
// build shas into one matrix without saying so.
import { describe, expect, test } from "bun:test";
import { FailureTag, InstanceState, Integration, OutcomeClass, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { evaluate } from "../evaluate/evaluate";
import type { EvaluateInput } from "../evaluate/evaluate";
import { RowStatus } from "../schema/ledger-row-schema";
import type { LedgerRow } from "../schema/ledger-row-schema";
import type { ManifestRef } from "../schema/manifest-schema";
import {
  WORKER_REV,
  D2_FAULT_ID,
  D2_HEALTHY_ID,
  D2_INVALID_ID,
  D2_TIMEOUT_ID,
  INVALID_FIXTURE_HASH_TEST,
  manifestRef,
  outcomeObligation,
  programFor,
  type TestClaim,
  triggerRecord,
  WORKER_OUTCOMES_STATES as STATES,
  workerOutcomesBinding,
  workerOutcomesClaims,
  workerOutcomesObligations,
  workerOutcomesSnapshot,
} from "../test-support";
import { toLedgerRow } from "./ledger-translate";
import type { LedgerContext } from "./ledger-translate";
import { outcomeMatrixView } from "./outcome-matrix";

type Run = { readonly rows: LedgerRow[]; readonly run_state: string; readonly manifest: ManifestRef };

/** One CLI-shaped run: evaluate the matrix against ONE state's snapshot and translate every instance. */
function runFor(state: string, overrides: Partial<Omit<EvaluateInput, "program">> & { claims?: readonly TestClaim[]; face?: "rendered" | "error" | "invalid"; build_sha?: string } = {}): Run {
  const { run_id = `run-${state}`, face, build_sha, claims = workerOutcomesClaims(), binding = workerOutcomesBinding(), obligations = workerOutcomesObligations(), ...rest } = overrides;
  const snapshot = workerOutcomesSnapshot(state, { ...(face === undefined ? {} : { face }), ...(build_sha === undefined ? {} : { build_sha }), snapshot_id: "s-" + state.replace(/[^a-z]/g, "").padEnd(62, "e").slice(0, 62) });
  const isFault = state === STATES.rejection || state === STATES.timeout;
  const out = evaluate({
    run_id,
    engine_version: "0.1.0",
    program: programFor(claims, { binding, obligations }),
    binding,
    obligations,
    snapshots: [snapshot],
    transitions: [],
    trigger_records: isFault ? [triggerRecord({ state_id: state, trigger_id: state === STATES.timeout ? "stall" : "reject" })] : [],
    ...rest,
  });
  if (!out.ok) throw new Error(`evaluate blocked: ${JSON.stringify(out.error)}`);
  const ctx: LedgerContext = {
    run_id,
    command_or_session: `caliper run --state ${state}`,
    engine_version: "0.1.0",
    collector_version: "1",
    profile_version: "1",
    build_sha: snapshot.manifest_ref.build_sha,
    artifact_revision: "1",
    fixture: { fixture_id: snapshot.manifest_ref.fixture_id, content_hash: snapshot.manifest_ref.fixture_hash },
    artifact_paths: [],
    integration: Integration.Unverified,
  };
  return { rows: out.value.instances.map((i) => toLedgerRow(i, ctx)), run_state: state, manifest: snapshot.manifest_ref };
}

const healthyPass = () => runFor(STATES.healthy);
const healthyFail = () => runFor(STATES.healthy, { face: "error" });
const faultPass = () => runFor(STATES.rejection);
const timeoutPass = () => runFor(STATES.timeout);
const invalidPass = () => runFor(STATES.invalid);
const entry = (view: ReturnType<typeof outcomeMatrixView>, id: string) => view.entries.find((e) => e.source_obligation_id === id)!;

describe("outcome-matrix — one row per entry, selected from the run of its expected state (KTD4)", () => {
  test("the full faithful matrix (four runs) reports four entries, each from its own run, all pass, healthy_not_passing empty", () => {
    const view = outcomeMatrixView([healthyPass(), faultPass(), timeoutPass(), invalidPass()]);
    expect(view.entries.map((e) => [e.source_obligation_id, e.outcome_class, e.status]).sort()).toEqual(
      [
        [D2_HEALTHY_ID, OutcomeClass.Healthy, RowStatus.Pass],
        [D2_FAULT_ID, OutcomeClass.InducedFault, RowStatus.Pass],
        [D2_TIMEOUT_ID, OutcomeClass.InducedFault, RowStatus.Pass],
        [D2_INVALID_ID, OutcomeClass.InvalidInput, RowStatus.Pass],
      ].sort(),
    );
    expect(entry(view, D2_HEALTHY_ID).run_id).toBe(`run-${STATES.healthy}`);
    expect(entry(view, D2_FAULT_ID).run_id).toBe(`run-${STATES.rejection}`);
    expect(view.healthy_not_passing).toEqual([]);
    expect(view.inconsistent).toEqual([]);
    expect(view.build_identities).toEqual([manifestRef().build_sha]);
  });

  test("a fault entry's row is taken from the FAULT run even though the healthy run also carries a (state-unreachable) T6 row", () => {
    const view = outcomeMatrixView([healthyPass(), faultPass()]);
    const t6 = entry(view, D2_FAULT_ID);
    expect(t6.status).toBe(RowStatus.Pass);
    expect(t6.run_id).toBe(`run-${STATES.rejection}`);
    expect(t6.instance_id).toBe(faultPass().rows.find((r) => r.contract.source_obligation_id === D2_FAULT_ID)!.engine.instance_id);
  });

  test("an entry whose state was never run is reported with status unverified: state-unreachable from whichever run listed it — never omitted", () => {
    const view = outcomeMatrixView([healthyPass(), faultPass()]);
    const ac7 = entry(view, D2_INVALID_ID);
    expect(ac7).toBeDefined();
    expect(ac7.status).toBe(RowStatus.Unverified);
    expect(ac7.unverified_reason).toBe(UnverifiedReason.StateUnreachable);
  });
});

describe("outcome-matrix — IT2 / R24 / AC12: a fault-row pass never satisfies the healthy promise", () => {
  test("healthy FAIL (ambient) + fault PASS → healthy_not_passing names the healthy entry; the fault entry still reads pass on its own row", () => {
    const view = outcomeMatrixView([healthyFail(), faultPass()]);
    expect(view.healthy_not_passing).toEqual([D2_HEALTHY_ID]);
    expect(entry(view, D2_HEALTHY_ID).status).toBe(RowStatus.Fail);
    expect(entry(view, D2_HEALTHY_ID).failure_tag).toBe(FailureTag.Ambient);
    expect(entry(view, D2_FAULT_ID).status).toBe(RowStatus.Pass);
  });

  test("healthy MISSING (no healthy run at all) + fault PASS → healthy_not_passing names the healthy entry", () => {
    const view = outcomeMatrixView([faultPass()]);
    expect(view.healthy_not_passing).toEqual([D2_HEALTHY_ID]);
  });

  test("healthy UNVERIFIED (closing evidence missing) + fault PASS → healthy_not_passing names it; unverified is not pass", () => {
    const view = outcomeMatrixView([runFor(STATES.healthy, { snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [] })] }), faultPass()]);
    expect(view.healthy_not_passing).toEqual([D2_HEALTHY_ID]);
    expect(entry(view, D2_HEALTHY_ID).unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
  });

  test("negative control: healthy PASS + fault PASS → healthy_not_passing is empty", () => {
    expect(outcomeMatrixView([healthyPass(), faultPass()]).healthy_not_passing).toEqual([]);
  });

  test("the plausible violator is rejected by construction: no field of the view is true when ANY row passes — a consumer must read healthy_not_passing", () => {
    const view = outcomeMatrixView([healthyFail(), faultPass()]);
    const flat = JSON.stringify(view);
    expect(view.entries.some((e) => e.status === RowStatus.Pass)).toBe(true);
    expect(flat).not.toMatch(/"(overall|conformant|ready|ok|passed|success)":\s*true/);
  });
});

describe("outcome-matrix — §8.8 / I4: build identity and fixture hash across the matrix", () => {
  // Regression: adversarial review of PR #591 F-2 — keyed by source id alone, a passing `measure` row hid its
  // sibling's unverified `browser` row and healthy_not_passing came back empty.
  test("F-2: an obligation with TWO verifier kinds yields two entries; a passing measure row does not hide an unverified browser row — healthy_not_passing names the obligation", () => {
    const twoKinds = workerOutcomesObligations({}, [
      outcomeObligation("healthy", { verifier_kinds: [VerifierKind.Measure, VerifierKind.Browser] }),
      outcomeObligation("induced-fault"),
      outcomeObligation("induced-timeout"),
      outcomeObligation("invalid-input"),
    ]);
    const view = outcomeMatrixView([runFor(STATES.healthy, { obligations: twoKinds }), faultPass()]);
    const t5 = view.entries.filter((e) => e.source_obligation_id === D2_HEALTHY_ID);
    expect(t5.map((e) => e.verifier_kind).sort()).toEqual([VerifierKind.Browser, VerifierKind.Measure]);
    expect(t5.find((e) => e.verifier_kind === VerifierKind.Measure)?.status).toBe(RowStatus.Pass);
    expect(t5.find((e) => e.verifier_kind === VerifierKind.Browser)?.status).toBe(RowStatus.Unverified);
    expect(view.healthy_not_passing).toContain(D2_HEALTHY_ID);
  });

  test("F-2: two runs of the SAME state for one (id, kind) are a conflict — both rows are kept and `inconsistent` names the key; the later one never silently wins", () => {
    const view = outcomeMatrixView([healthyPass(), runFor(STATES.healthy, { run_id: "run-healthy-again", face: "error" }), faultPass()]);
    const t5 = view.entries.filter((e) => e.source_obligation_id === D2_HEALTHY_ID);
    expect(t5.map((e) => e.status).sort()).toEqual([RowStatus.Fail, RowStatus.Pass]);
    expect(view.inconsistent.some((s) => s.startsWith(`${D2_HEALTHY_ID}|${VerifierKind.Measure}`))).toBe(true);
    expect(view.healthy_not_passing).toContain(D2_HEALTHY_ID);
  });

  test("rows from two build shas → inconsistent names both rows and build_identities lists both", () => {
    const other = "b".repeat(40);
    const view = outcomeMatrixView([healthyPass(), runFor(STATES.rejection, { build_sha: other })]);
    expect([...view.build_identities].sort()).toEqual([manifestRef().build_sha, other].sort());
    expect(view.inconsistent.length).toBeGreaterThanOrEqual(2);
    expect(view.inconsistent.join(" ")).toContain(D2_HEALTHY_ID);
    expect(view.inconsistent.join(" ")).toContain(D2_FAULT_ID);
  });

  test("fixture_hashes_by_class: healthy and induced-fault share the authored hash; invalid-input carries the invalid variant's hash", () => {
    const view = outcomeMatrixView([healthyPass(), faultPass(), invalidPass()]);
    expect(view.fixture_hashes_by_class[OutcomeClass.Healthy]).toEqual([manifestRef().fixture_hash]);
    expect(view.fixture_hashes_by_class[OutcomeClass.InducedFault]).toEqual([manifestRef().fixture_hash]);
    expect(view.fixture_hashes_by_class[OutcomeClass.InvalidInput]).toEqual([INVALID_FIXTURE_HASH_TEST]);
    expect(view.inconsistent).toEqual([]);
  });

  test("healthy and induced-fault rows on DIFFERENT authored fixture hashes → inconsistent (the control is not a control of that source)", () => {
    const drifted = workerOutcomesSnapshot(STATES.rejection, { snapshot_id: "s-" + "k".repeat(62) });
    const snap = { ...drifted, manifest_ref: { ...drifted.manifest_ref, fixture_hash: "c".repeat(64) } };
    const view = outcomeMatrixView([healthyPass(), runFor(STATES.rejection, { snapshots: [snap] })]);
    expect(view.inconsistent.join(" ")).toContain(D2_FAULT_ID);
  });
});

describe("outcome-matrix — I8 / IT9 / R26: a reader, not a gate", () => {
  test("no key anywhere in the view matches score|percent|summary|total_pass|pass_rate|pass_count|passed|overall|conformant|^ready$|stale|fresh", () => {
    const keys: string[] = [];
    JSON.parse(JSON.stringify(outcomeMatrixView([healthyPass(), faultPass(), timeoutPass(), invalidPass()])), (k, v) => {
      keys.push(k);
      return v;
    });
    expect(keys.filter((k) => /score|percent|summary|total_pass|pass_rate|pass_count|passed|overall|conformant|^ready$|stale|fresh/i.test(k))).toEqual([]);
  });

  test("type level: `overall`, `conformant`, `ready` are not assignable to the view", () => {
    const view = outcomeMatrixView([healthyPass()]);
    // @ts-expect-error the matrix view has no overall field (IT9 / R30)
    const withOverall: typeof view = { ...view, overall: "pass" };
    // @ts-expect-error the matrix view has no readiness field (C-B / I8)
    const withReady: typeof view = { ...view, ready: true };
    expect([withOverall, withReady].length).toBe(2);
  });

  test("the view is a pure function of its rows: the same runs twice → deep-equal views", () => {
    expect(outcomeMatrixView([healthyPass(), faultPass()])).toEqual(outcomeMatrixView([healthyPass(), faultPass()]));
  });

  test("the view never re-decides a row: statuses and tags are copied from the rows verbatim", () => {
    const fail = healthyFail();
    const row = fail.rows.find((r) => r.contract.source_obligation_id === D2_HEALTHY_ID)!;
    const e = entry(outcomeMatrixView([fail]), D2_HEALTHY_ID);
    expect(e.status).toBe(row.status);
    expect(row.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(e.failure_tag).toBe(FailureTag.Ambient);
    expect(e.instance_id).toBe(row.engine.instance_id);
    expect(row.status).toBe(InstanceState.Fail);
  });
});

// ---------------------------------------------------------------------------------------------
// SIS-1367 #4 — cross-model adversarial review of PR #591: the join keyed by (id, kind) alone let a
// healthy pass from consumer A stand as the control of consumer B's fault run. These FAILED on master.
describe("SIS-1367 #4 — the healthy control must share the fault row's complete context", () => {
  /** The same matrix authored for a second consumer (binding, obligations and rules all re-addressed). */
  function consumerRun(consumer: string, state: string) {
    const rules = workerOutcomesClaims().map((r) => ({ ...r, applicability: { ...r.applicability, consumer } }));
    const obligations = workerOutcomesObligations({}, workerOutcomesObligations().obligations.map((o) => ({ ...o, applicability: { ...o.applicability, consumer } })));
    return runFor(state, { run_id: `run-${consumer}-${state}`, binding: workerOutcomesBinding({ consumer_id: consumer }), claims: rules, obligations });
  }

  test("consumer A's healthy PASS + consumer B's fault PASS → B's healthy placeholder is NOT replaced: healthy_not_passing names the healthy entry and `inconsistent` names the cross-consumer join", () => {
    const view = outcomeMatrixView([healthyPass(), consumerRun("consumer-b", STATES.rejection)]);
    expect(view.healthy_not_passing).toContain(D2_HEALTHY_ID);
    expect(view.inconsistent.some((s) => s.includes(D2_HEALTHY_ID) && /consumer/.test(s))).toBe(true);
    const t5 = view.entries.filter((e) => e.source_obligation_id === D2_HEALTHY_ID);
    expect(t5.map((e) => e.consumer).sort()).toEqual(["consumer-b", "worker-outcomes"]);
  });

  test("a healthy pass at ANOTHER source revision does not control this fault row", () => {
    const other = workerOutcomesObligations({}, workerOutcomesObligations().obligations.map((o) => ({ ...o, source_revision: "WORKER spec-0400 @ 0000000" })));
    const view = outcomeMatrixView([runFor(STATES.healthy, { obligations: other }), faultPass()]);
    expect(view.healthy_not_passing).toContain(D2_HEALTHY_ID);
    expect(view.inconsistent.some((s) => s.includes(D2_HEALTHY_ID) && /revision/.test(s))).toBe(true);
  });

  test("every entry carries its consumer, surface, viewport and source revision so a consumer can audit the control context", () => {
    const view = outcomeMatrixView([healthyPass(), faultPass()]);
    for (const e of view.entries) expect({ id: e.source_obligation_id, consumer: e.consumer, surface: e.surface, viewport: e.viewport, source_revision: e.source_revision }).toEqual({ id: e.source_obligation_id, consumer: "worker-outcomes", surface: "diagram-block", viewport: e.viewport, source_revision: e.source_revision });
  });

  test("negative control: the faithful matrix (one consumer, one revision) still has empty healthy_not_passing and inconsistent", () => {
    const view = outcomeMatrixView([healthyPass(), faultPass(), timeoutPass(), invalidPass()]);
    expect(view.healthy_not_passing).toEqual([]);
    expect(view.inconsistent).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// proves ADR-0094:D23 / ADR-0094:D24 / ADR-0094:D25 (ADR-0094:PA-6) / SIS-1772:AC-a–AC-d, AC-f / SIS-1772:L-1, L-2 / KTD3
// SIS-1772 — an induced-fault entry's healthy control is present only when an entry with the control's OWN id
// exists in the fault entry's consumer, surface and viewport class (ADR-0094:D23). The fault entry's source
// revision is not part of that lookup: each entry's revision is the revision of its own claim. The revision
// stays in the entry key and in the one-context `inconsistent` check (ADR-0094:D24).
// Plausible violators: the unchanged lookup that also matches the fault entry's revision (a control from another
// document is never found — V7); a lookup by id alone (V1) or by id and consumer only (V2); no
// healthy_control_ref check at all (V6); keeping the revision when both ids share a document prefix (V5); a
// special case for PRD-0095:R78 or any fixed id (V4 — no fixture here uses R78).
//
// NOTE test_writer — the context negatives use the LIVE run shape (`live`): each run keeps only the rows of its
// own state, as the CLI splits one run's rows before the matrix reads them. With runFor's full rows the fault run
// carries its own state-unreachable placeholder of the control inside the fault context, the healthy-entry branch
// names the control through that placeholder, and the negatives would pass on V1 and V6. Each negative also
// asserts that the control's own entry PASSES (or does not exist), so naming it can only come from the lookup.

/** The claim a fault entry's healthy_control_ref names: its id and the revision its own wording was frozen from. */
type Control = { readonly id: string; readonly revision: string };
type RunOverrides = NonNullable<Parameters<typeof runFor>[1]>;

/** Today's pairing: the control is the fault entry's own document at the fault entry's own revision. */
const ONE_REVISION: Control = { id: D2_HEALTHY_ID, revision: WORKER_REV };
/** One document prefix, but the control's claim was frozen from another amendment (ADR-0094:D24's last sentence). */
const SAME_DOCUMENT_OTHER_REVISION: Control = { id: D2_HEALTHY_ID, revision: "WORKER spec-0400 amendment @ 7c1d2e9" };
/** A control from another document, at that document's revision (the SIS-1760 shape, with ids other than PRD-0095:R78). */
const OTHER_DOCUMENT: Control = { id: "PRD-0412:R3", revision: "PRD-0412 amendment 2026-10-02" };

/** The worker-outcomes matrix with its healthy entry re-addressed to `control`; both fault entries name it as their control. */
function pairedObligations(control: Control) {
  return workerOutcomesObligations({}, [
    outcomeObligation("healthy", { source_obligation_id: control.id, source_revision: control.revision, complete_meaning: `${control.id} — the healthy control the worker-outcomes fault rows cite (SIS-1772)` }),
    outcomeObligation("induced-fault", { outcome: { healthy_control_ref: control.id } }),
    outcomeObligation("induced-timeout", { outcome: { healthy_control_ref: control.id } }),
    outcomeObligation("invalid-input"),
  ]);
}

/** The worker-outcomes contract whose healthy rules address `control` at the control's own revision. */
function pairedClaims(control: Control) {
  return workerOutcomesClaims().map((r) => (r.source_obligation_id === D2_HEALTHY_ID ? { ...r, source_obligation_id: control.id, source_revision: control.revision } : r));
}

/** One run of `state`, evaluated against the paired list (every instance translated, as runFor returns it). */
const pairedRun = (control: Control, state: string, overrides: RunOverrides = {}): Run => runFor(state, { obligations: pairedObligations(control), claims: pairedClaims(control), ...overrides });

/** The live run shape: only the rows of the run's own state reach the matrix. */
const live = (run: Run): Run => ({ ...run, rows: run.rows.filter((r) => r.applicability.state === run.run_state) });

/** Move one obligation's rows to another consumer or surface. The matrix reads only rows, so this is the whole context change. */
function readdressed(run: Run, id: string, applicability: Partial<Pick<LedgerRow["applicability"], "consumer" | "surface">>): Run {
  return { ...run, rows: run.rows.map((r) => (r.contract.source_obligation_id === id ? { ...r, applicability: { ...r.applicability, ...applicability } } : r)) };
}

/** One copy of each of the obligation's rows per viewport class, each copy with its own instance id. */
function atViewports(run: Run, id: string, classes: readonly ViewportClass[]): Run {
  return {
    ...run,
    rows: run.rows.flatMap((r) => (r.contract.source_obligation_id === id ? classes.map((viewport) => ({ ...r, applicability: { ...r.applicability, viewport }, engine: { ...r.engine, instance_id: `${r.engine.instance_id}@${viewport}` } })) : [r])),
  };
}

const entriesOf = (view: ReturnType<typeof outcomeMatrixView>, id: string) => view.entries.filter((e) => e.source_obligation_id === id);

/** The two pairings ADR-0094:D23 newly credits: the lookup no longer reads the fault entry's revision. */
const RELAXED: readonly (readonly [string, Control])[] = [
  ["another document", OTHER_DOCUMENT],
  ["same document, another revision", SAME_DOCUMENT_OTHER_REVISION],
];
/** Today's pairing and the cross-document one: the context the lookup KEEPS must hold for both. */
const KEPT_CONTEXT: readonly (readonly [string, Control])[] = [
  ["one revision", ONE_REVISION],
  ["another document", OTHER_DOCUMENT],
];

describe("SIS-1772 — ADR-0094:D23 / SIS-1772:AC-a: a control is found by its own id, whatever revision its own claim carries", () => {
  test.each(RELAXED)("%s: control PASS + both fault entries PASS (live run shape) → healthy_not_passing and inconsistent are empty; each entry keeps its own revision", (_label, control) => {
    const view = outcomeMatrixView([STATES.healthy, STATES.rejection, STATES.timeout].map((s) => live(pairedRun(control, s))));
    expect(entriesOf(view, control.id).map((e) => [e.outcome_class, e.status, e.source_revision])).toEqual([[OutcomeClass.Healthy, RowStatus.Pass, control.revision]]);
    expect(entry(view, D2_FAULT_ID)).toMatchObject({ status: RowStatus.Pass, healthy_control_ref: control.id, source_revision: WORKER_REV });
    expect(entry(view, D2_TIMEOUT_ID)).toMatchObject({ status: RowStatus.Pass, healthy_control_ref: control.id, source_revision: WORKER_REV });
    expect(view.healthy_not_passing).toEqual([]);
    expect(view.inconsistent).toEqual([]);
  });

  test("another document: the same pair in the all-instances run shape (four runs) → healthy_not_passing and inconsistent are empty", () => {
    const view = outcomeMatrixView([STATES.healthy, STATES.rejection, STATES.timeout, STATES.invalid].map((s) => pairedRun(OTHER_DOCUMENT, s)));
    expect(entriesOf(view, OTHER_DOCUMENT.id).map((e) => [e.status, e.source_revision, e.run_id])).toEqual([[RowStatus.Pass, OTHER_DOCUMENT.revision, `run-${STATES.healthy}`]]);
    expect(view.healthy_not_passing).toEqual([]);
    expect(view.inconsistent).toEqual([]);
  });

  test("negative control (ADR-0094:D24 — same-document pairs at one revision keep today's result): the live one-revision pair → healthy_not_passing and inconsistent are empty", () => {
    const view = outcomeMatrixView([STATES.healthy, STATES.rejection, STATES.timeout].map((s) => live(pairedRun(ONE_REVISION, s))));
    expect(view.healthy_not_passing).toEqual([]);
    expect(view.inconsistent).toEqual([]);
  });
});

describe("SIS-1772 — ADR-0094:D23 / SIS-1772:AC-b / CRH-0035: a present control that does not pass still withholds the fault credit", () => {
  test.each(RELAXED)("%s: control FAIL (ambient error face) + fault PASS → healthy_not_passing names the control", (_label, control) => {
    const view = outcomeMatrixView([live(pairedRun(control, STATES.healthy, { face: "error" })), live(pairedRun(control, STATES.rejection))]);
    expect(entry(view, control.id)).toMatchObject({ status: RowStatus.Fail, failure_tag: FailureTag.Ambient, source_revision: control.revision });
    expect(entry(view, D2_FAULT_ID).status).toBe(RowStatus.Pass);
    expect(view.healthy_not_passing).toEqual([control.id]);
  });

  test.each(RELAXED)("%s: control UNVERIFIED (closing evidence missing) + fault PASS → healthy_not_passing names the control", (_label, control) => {
    const view = outcomeMatrixView([live(pairedRun(control, STATES.healthy, { snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [] })] })), live(pairedRun(control, STATES.rejection))]);
    expect(entry(view, control.id)).toMatchObject({ status: RowStatus.Unverified, unverified_reason: UnverifiedReason.ClosingEvidenceMissing });
    expect(view.healthy_not_passing).toEqual([control.id]);
  });
});

describe("SIS-1772 — ADR-0094:D23 / SIS-1772:AC-c, AC-d, AC-f / SIS-1367 #4: the control must exist in the fault entry's own consumer, surface and viewport class", () => {
  test.each(KEPT_CONTEXT)("%s: the control's rows pass only for ANOTHER consumer → not credited; healthy_not_passing names the control", (_label, control) => {
    const view = outcomeMatrixView([readdressed(live(pairedRun(control, STATES.healthy)), control.id, { consumer: "consumer-b" }), live(pairedRun(control, STATES.rejection))]);
    expect(entriesOf(view, control.id).map((e) => [e.status, e.consumer])).toEqual([[RowStatus.Pass, "consumer-b"]]);
    expect(entry(view, D2_FAULT_ID)).toMatchObject({ status: RowStatus.Pass, consumer: "worker-outcomes" });
    expect(view.healthy_not_passing).toEqual([control.id]);
  });

  test.each(KEPT_CONTEXT)("%s: the control's rows pass only on ANOTHER surface → not credited; healthy_not_passing names the control", (_label, control) => {
    const view = outcomeMatrixView([readdressed(live(pairedRun(control, STATES.healthy)), control.id, { surface: "diagram-block-preview" }), live(pairedRun(control, STATES.rejection))]);
    expect(entriesOf(view, control.id).map((e) => [e.status, e.surface])).toEqual([[RowStatus.Pass, "diagram-block-preview"]]);
    expect(entry(view, D2_FAULT_ID)).toMatchObject({ status: RowStatus.Pass, surface: "diagram-block" });
    expect(view.healthy_not_passing).toEqual([control.id]);
  });

  test.each(KEPT_CONTEXT)("%s: SIS-1772:L-2 — the control has no row anywhere (live shape: no placeholder) → healthy_not_passing names the control", (_label, control) => {
    const view = outcomeMatrixView([live(pairedRun(control, STATES.rejection))]);
    expect(entriesOf(view, control.id)).toEqual([]);
    expect(entry(view, D2_FAULT_ID).status).toBe(RowStatus.Pass);
    expect(view.healthy_not_passing).toEqual([control.id]);
  });

  test.each(KEPT_CONTEXT)("%s: positive control — fault rows at mobile and desktop, control rows passing at both classes → healthy_not_passing and inconsistent are empty", (_label, control) => {
    const both = [ViewportClass.Mobile, ViewportClass.Desktop];
    const view = outcomeMatrixView([atViewports(live(pairedRun(control, STATES.healthy)), control.id, both), atViewports(live(pairedRun(control, STATES.rejection)), D2_FAULT_ID, both)]);
    expect(entriesOf(view, D2_FAULT_ID).map((e) => [e.viewport, e.status]).sort()).toEqual([[ViewportClass.Desktop, RowStatus.Pass], [ViewportClass.Mobile, RowStatus.Pass]]);
    expect(entriesOf(view, control.id).map((e) => [e.viewport, e.status]).sort()).toEqual([[ViewportClass.Desktop, RowStatus.Pass], [ViewportClass.Mobile, RowStatus.Pass]]);
    expect(view.healthy_not_passing).toEqual([]);
    expect(view.inconsistent).toEqual([]);
  });

  test.each(KEPT_CONTEXT)("%s: the control passes only at MOBILE while the fault entry is at mobile and desktop → the desktop fault row has no control; healthy_not_passing names it", (_label, control) => {
    const view = outcomeMatrixView([live(pairedRun(control, STATES.healthy)), atViewports(live(pairedRun(control, STATES.rejection)), D2_FAULT_ID, [ViewportClass.Mobile, ViewportClass.Desktop])]);
    expect(entriesOf(view, control.id).map((e) => [e.viewport, e.status])).toEqual([[ViewportClass.Mobile, RowStatus.Pass]]);
    expect(view.healthy_not_passing).toEqual([control.id]);
  });

  test.each(KEPT_CONTEXT)("%s: the control passes only at DESKTOP while the fault entry is at mobile and desktop → the mobile fault row has no control; healthy_not_passing names it", (_label, control) => {
    const view = outcomeMatrixView([atViewports(live(pairedRun(control, STATES.healthy)), control.id, [ViewportClass.Desktop]), atViewports(live(pairedRun(control, STATES.rejection)), D2_FAULT_ID, [ViewportClass.Mobile, ViewportClass.Desktop])]);
    expect(entriesOf(view, control.id).map((e) => [e.viewport, e.status])).toEqual([[ViewportClass.Desktop, RowStatus.Pass]]);
    expect(view.healthy_not_passing).toEqual([control.id]);
  });
});

describe("SIS-1772 — ADR-0094:D24: the revision stays in the entry key and in the one-context check", () => {
  const LATER_AMENDMENT: Control = { id: OTHER_DOCUMENT.id, revision: "PRD-0412 amendment 2026-11-01" };
  const twoRevisions = (secondFace: "rendered" | "error") => [
    live(pairedRun(OTHER_DOCUMENT, STATES.healthy, { run_id: "run-healthy-first-amendment" })),
    live(pairedRun(LATER_AMENDMENT, STATES.healthy, { run_id: "run-healthy-later-amendment", face: secondFace })),
    live(pairedRun(OTHER_DOCUMENT, STATES.rejection)),
  ];

  test("a control seen at TWO revisions in the fault entry's context, both passing → present: two entries, `inconsistent` names it with 'revision', healthy_not_passing does not", () => {
    const view = outcomeMatrixView(twoRevisions("rendered"));
    expect(entriesOf(view, OTHER_DOCUMENT.id).map((e) => [e.source_revision, e.status]).sort()).toEqual([[OTHER_DOCUMENT.revision, RowStatus.Pass], [LATER_AMENDMENT.revision, RowStatus.Pass]].sort());
    expect(view.inconsistent.some((s) => s.includes(OTHER_DOCUMENT.id) && /revision/.test(s))).toBe(true);
    expect(view.healthy_not_passing).not.toContain(OTHER_DOCUMENT.id);
  });

  test("a control seen at TWO revisions, one of them failing → healthy_not_passing AND inconsistent name it", () => {
    const view = outcomeMatrixView(twoRevisions("error"));
    expect(entriesOf(view, OTHER_DOCUMENT.id).map((e) => e.status).sort()).toEqual([RowStatus.Fail, RowStatus.Pass]);
    expect(view.inconsistent.some((s) => s.includes(OTHER_DOCUMENT.id) && /revision/.test(s))).toBe(true);
    expect(view.healthy_not_passing).toContain(OTHER_DOCUMENT.id);
  });

  test("KTD3: a one-context entry still names consumer or revision, and no longer says that a control and its fault row must share one context", () => {
    const crossConsumer = outcomeMatrixView([readdressed(healthyPass(), D2_HEALTHY_ID, { consumer: "consumer-b" }), faultPass()]);
    const crossRevision = outcomeMatrixView(twoRevisions("rendered"));
    const messages = [...crossConsumer.inconsistent.filter((s) => s.includes(D2_HEALTHY_ID)), ...crossRevision.inconsistent.filter((s) => s.includes(OTHER_DOCUMENT.id))];
    expect(crossConsumer.inconsistent.some((s) => s.includes(D2_HEALTHY_ID) && /consumer/.test(s))).toBe(true);
    expect(crossRevision.inconsistent.some((s) => s.includes(OTHER_DOCUMENT.id) && /revision/.test(s))).toBe(true);
    for (const m of messages) expect(m).not.toMatch(/control and its fault row must share one context/);
  });
});

describe("SIS-1772 — ADR-0094:D24 / SIS-1772:L-1 / §8.8: a cross-document pair still answers to the same build and fixture", () => {
  test("another document: the fault run observed ANOTHER build → inconsistent names the control's and the fault's rows; build_identities lists both", () => {
    const other = "b".repeat(40);
    const view = outcomeMatrixView([live(pairedRun(OTHER_DOCUMENT, STATES.healthy)), live(pairedRun(OTHER_DOCUMENT, STATES.rejection, { build_sha: other }))]);
    expect([...view.build_identities].sort()).toEqual([manifestRef().build_sha, other].sort());
    expect(view.inconsistent.join(" ")).toContain(OTHER_DOCUMENT.id);
    expect(view.inconsistent.join(" ")).toContain(D2_FAULT_ID);
  });

  test("another document: the fault run observed ANOTHER authored fixture hash → inconsistent names the fault row", () => {
    const drifted = workerOutcomesSnapshot(STATES.rejection, { snapshot_id: "s-" + "k".repeat(62) });
    const snap = { ...drifted, manifest_ref: { ...drifted.manifest_ref, fixture_hash: "c".repeat(64) } };
    const view = outcomeMatrixView([live(pairedRun(OTHER_DOCUMENT, STATES.healthy)), live(pairedRun(OTHER_DOCUMENT, STATES.rejection, { snapshots: [snap] }))]);
    expect(view.inconsistent.join(" ")).toContain(D2_FAULT_ID);
  });
});
