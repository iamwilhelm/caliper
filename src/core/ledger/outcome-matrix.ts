// NOTE SIS-1341 KTD4 / R24 / IT2 / §8.8 — a READER over the ledger rows of several runs (one run
// per matrix state). Per matrix entry it selects the row from the run whose requested state is the
// entry's own state, copies status/tag/reason verbatim (it never re-decides), and names two things
// a consumer must read before crediting any fault row: `healthy_not_passing` (healthy entries that
// are missing, `fail`, or `unverified`) and `inconsistent` (rows whose build identity or authored
// fixture hash disagree across the matrix). It has NO overall / conformant / ready field on
// purpose (I8 / IT9): a rollup is exactly the thing that lets a fault-row pass cover a healthy fail.
import { OutcomeClass, type FailureTag, type UnverifiedReason } from "../enums";
import { RowStatus, type LedgerRow } from "../schema/ledger-row-schema";
import type { ManifestRef } from "../schema/manifest-schema";

export type MatrixRun = { readonly rows: readonly LedgerRow[]; readonly run_state: string; readonly manifest: ManifestRef };

export type MatrixEntry = {
  readonly source_obligation_id: string;
  /** The verifier kind of the row this entry reads — an obligation with N kinds has N entries. */
  readonly verifier_kind: string;
  readonly outcome_class: OutcomeClass;
  readonly status: RowStatus;
  readonly failure_tag?: FailureTag;
  readonly unverified_reason?: UnverifiedReason;
  readonly healthy_control_ref?: string;
  readonly instance_id: string;
  readonly run_id: string;
  readonly run_state: string;
  readonly build_sha: string;
  readonly fixture_hash: string;
  /**
   * SIS-1367 #4 — the entry context. A healthy row controls a fault row only on the fault row's own consumer,
   * surface and viewport class (ADR-0094:D23); `source_revision` is the entry's OWN claim's revision, which a
   * control from another document need not share (SIS-1772). It still separates entries (ADR-0094:D24).
   */
  readonly consumer: string;
  readonly surface: string;
  readonly viewport: string;
  readonly source_revision: string;
  /** true when the row came from the run of the entry's own state; false when only another run's (state-unreachable) row exists. */
  readonly from_expected_state: boolean;
};

export type OutcomeMatrixView = {
  readonly entries: readonly MatrixEntry[];
  readonly healthy_not_passing: readonly string[];
  readonly build_identities: readonly string[];
  readonly fixture_hashes_by_class: Readonly<Record<OutcomeClass, readonly string[]>>;
  readonly inconsistent: readonly string[];
};

function entryOf(row: LedgerRow, run: MatrixRun): MatrixEntry {
  const o = row.outcome!;
  return {
    source_obligation_id: row.contract.source_obligation_id,
    verifier_kind: row.verifier.kind,
    outcome_class: o.outcome_class,
    status: row.status,
    ...(o.failure_tag !== undefined ? { failure_tag: o.failure_tag } : {}),
    ...(row.unverified_reason !== undefined ? { unverified_reason: row.unverified_reason } : {}),
    ...(o.healthy_control_ref !== undefined ? { healthy_control_ref: o.healthy_control_ref } : {}),
    instance_id: row.engine.instance_id,
    run_id: row.evidence.run_id,
    run_state: run.run_state,
    build_sha: row.artifact.build_sha,
    fixture_hash: row.fixture.content_hash,
    consumer: row.applicability.consumer,
    surface: row.applicability.surface,
    viewport: row.applicability.viewport,
    source_revision: row.contract.source_revision,
    from_expected_state: row.applicability.state === run.run_state,
  };
}

/**
 * The context a control must share with the fault row it controls: consumer, surface and viewport class
 * (ADR-0094:D23). Fixture and build are R4's (spec-0409) and are checked across the matrix by §8.8 below.
 * NOTE SIS-1772 — the source revision is NOT part of pairing: each entry's revision is its own claim's, so a
 * control from another document (ADR-0095:D69's fault rows naming PRD-0095:R78) carries another revision and
 * was never found, although its rows passed.
 */
function controlContextOf(e: MatrixEntry): string {
  return `${e.consumer}|${e.surface}|${e.viewport}`;
}

/** The context that separates entries: the pairing context plus the entry's own source revision (ADR-0094:D24). */
function contextOf(e: MatrixEntry): string {
  return `${controlContextOf(e)}|${e.source_revision}`;
}

export function outcomeMatrixView(runs: readonly MatrixRun[]): OutcomeMatrixView {
  // NOTE adversarial review of PR #591 (F-2): the ledger has one row per obligation × verifier
  // kind, so the entry key is (id, kind) — keyed by id alone, a passing `measure` row hid its
  // sibling's unverified `browser` row and `healthy_not_passing` came back empty. Per key, the row
  // from the run of the entry's own state wins; otherwise the first row seen (a state-unreachable row
  // from another run) keeps the entry present, never absent. A SECOND from-expected-state row for
  // the same key (two runs of one state, or a duplicated row) is a conflict the consumer must see,
  // not a silent overwrite: both are kept and the key is named in `inconsistent`.
  // NOTE SIS-1367 #4 — the key also carries the CONTEXT (consumer, surface, viewport, source
  // revision): keyed by (id, kind) alone, consumer A's passing healthy run replaced consumer B's
  // unverified healthy placeholder and B's fault row was credited with a control it never had.
  // Two entries of one (id, kind) in different contexts are named in `inconsistent`.
  // NOTE SIS-1772 / ADR-0094:D24 — the KEY keeps the revision, so a row at one revision never replaces a
  // row at another; the control LOOKUP below does not (ADR-0094:D23), because a control from another
  // document carries its own document's revision, never the fault row's.
  const keyOf = (e: MatrixEntry) => `${e.source_obligation_id}|${e.verifier_kind}|${contextOf(e)}`;
  const chosen = new Map<string, MatrixEntry>();
  const conflicts = new Map<string, MatrixEntry[]>();
  for (const run of runs) {
    for (const row of run.rows) {
      if (row.outcome === undefined) continue;
      const candidate = entryOf(row, run);
      const key = keyOf(candidate);
      const prior = chosen.get(key);
      if (prior === undefined || (!prior.from_expected_state && candidate.from_expected_state)) {
        chosen.set(key, candidate);
      } else if (prior.from_expected_state && candidate.from_expected_state) {
        conflicts.set(key, [...(conflicts.get(key) ?? [prior]), candidate]);
      }
    }
  }
  const entries = [...chosen.values(), ...[...conflicts.values()].flatMap((c) => c.slice(1))].sort((a, b) => a.source_obligation_id.localeCompare(b.source_obligation_id) || a.verifier_kind.localeCompare(b.verifier_kind));
  // A control is present for a fault row only in the fault row's own consumer, surface and viewport class,
  // whatever revision the control's own claim carries (ADR-0094:D23). A present control that is not `pass`
  // is still named below, through its own healthy entry.
  const present = new Set(entries.map((e) => `${e.source_obligation_id}|${controlContextOf(e)}`));

  const healthy_not_passing = new Set<string>();
  for (const e of entries) {
    if (e.outcome_class === OutcomeClass.Healthy && e.status !== RowStatus.Pass) healthy_not_passing.add(e.source_obligation_id);
    if (e.outcome_class === OutcomeClass.InducedFault && e.healthy_control_ref !== undefined && !present.has(`${e.healthy_control_ref}|${controlContextOf(e)}`)) healthy_not_passing.add(e.healthy_control_ref);
  }

  const build_identities = [...new Set(entries.map((e) => e.build_sha))];
  const fixture_hashes_by_class: Record<OutcomeClass, string[]> = { [OutcomeClass.Healthy]: [], [OutcomeClass.InducedFault]: [], [OutcomeClass.InvalidInput]: [] };
  // Only a row observed under the entry's own state says which fixture that class was observed on;
  // a state-unreachable placeholder from another run carries that run's fixture, not the class's.
  const observed = entries.filter((e) => e.from_expected_state);
  for (const e of observed) {
    const list = fixture_hashes_by_class[e.outcome_class];
    if (!list.includes(e.fixture_hash)) list.push(e.fixture_hash);
  }

  // §8.8 — the healthy and induced-fault rows of one matrix must observe the same build and the
  // same authored fixture; name every row on the disagreeing side, never pick a winner.
  const inconsistent: string[] = [];
  for (const [key, rows] of conflicts) inconsistent.push(`${key}: ${rows.length} rows from the expected state (${rows.map((r) => `${r.run_id}:${r.status}`).join(", ")}); one row per obligation × kind per state`);
  // One (id, kind) observed in more than one context is not one matrix: name every context. The
  // viewport class is NOT part of this check — one ADR-0092 run drives every class in one session,
  // so a `both` obligation legitimately has a mobile and a desktop row (each class is its own
  // instance; a control still has to be present at the fault row's own class, above).
  const contextsByIdKind = new Map<string, Set<string>>();
  for (const e of entries) {
    const k = `${e.source_obligation_id}|${e.verifier_kind}`;
    contextsByIdKind.set(k, new Set([...(contextsByIdKind.get(k) ?? []), `${e.consumer}|${e.surface}|${e.source_revision}`]));
  }
  for (const [k, contexts] of contextsByIdKind) {
    if (contexts.size > 1) inconsistent.push(`${k}: rows from ${contexts.size} contexts (consumer|surface|source revision): ${[...contexts].join(" vs ")}; one obligation and kind is read in one consumer, surface and revision`);
  }
  if (build_identities.length > 1) for (const e of entries) inconsistent.push(`${e.source_obligation_id}: build ${e.build_sha}`);
  const authored = observed.filter((e) => e.outcome_class === OutcomeClass.Healthy || e.outcome_class === OutcomeClass.InducedFault);
  const hashes = new Set(authored.map((e) => e.fixture_hash));
  if (hashes.size > 1) for (const e of authored) inconsistent.push(`${e.source_obligation_id}: fixture ${e.fixture_hash}`);

  return { entries, healthy_not_passing: [...healthy_not_passing].sort(), build_identities, fixture_hashes_by_class, inconsistent };
}
