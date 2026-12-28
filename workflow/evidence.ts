import { basename } from "node:path";
import { createPending, RowStatus, UNBOUND_CONTROL_PREFIX, UnverifiedReason, VerifierKind, ViewportClass, viewportClassOf,
  type LedgerRow, type ObligationList, type RunSummary } from "caliper";
import { obligationCells } from "../src/core/evaluate/evaluate";
import { canonicalJson } from "../src/core/identity";
import { PAGE_LOAD_BUDGET_MS } from "./budgets";
import { SHA256_HEX } from "./record-core";
import {
  ComplaintDisposition, deriveIndependence, ENGINE_IDENTITIES, ExposureClass, Independence, isCurrent, sealRows, validateDispositions,
  type ComplaintDispositionEntry, type ContractGapEntry, type CoverageKey, type JudgmentSession, type ReuseKeys,
} from "./review-packets-core";

export function citation(row: LedgerRow) {
  return { run_id: row.evidence.run_id, instance_id: row.engine.instance_id, consumer: row.applicability.consumer };
}

/** The CLI replaces a routed perceptual placeholder with the stub transport's
 * unanswered receipt when supplied an approved reference. Neither is a pass. */
export function isVisualRoute(row: LedgerRow) {
  const { kind, rule_id } = row.verifier;
  if (row.status !== RowStatus.Unverified || rule_id || (kind !== VerifierKind.Rendered && kind !== VerifierKind.Perceptual)) return false;
  return row.unverified_reason === UnverifiedReason.CapabilityUnsupported ||
    (kind === VerifierKind.Perceptual && row.unverified_reason === UnverifiedReason.ReviewerUnavailable && row.evidence.packet_ref !== undefined);
}

/** Require the same budget evidence from the baseline and the deliberate defects. */
export function withinBudget(run: RunSummary) {
  const { page_load_ms: limit, ok, capture_ms, run_ms } = run.budget;
  const clean = run.costs.page_loads;
  const edits = run.edit_check?.page_loads;
  const loads = run.page_load_timings;
  return ok && limit !== undefined && limit <= PAGE_LOAD_BUDGET_MS &&
    (capture_ms === null || run.captures.every(c => c.wall_ms <= capture_ms)) &&
    (run_ms === null || run.costs.wall_ms <= run_ms) && !!loads?.length &&
    loads.length === clean.state_matrix + clean.transition_resets + (clean.step_resets ?? 0) +
      (edits ? edits.edit_loads + edits.transition_resets + edits.step_resets : 0) &&
    loads.every(load => load.wall_ms <= limit);
}

type ReviewSelection = {
  readonly problems: readonly string[];
  readonly ledgers: ReadonlyMap<string, RunSummary>;
  readonly ready: readonly { key: CoverageKey; keys: ReuseKeys }[];
  readonly uncaptured: readonly { key: CoverageKey; reason: string }[];
};

const visualKey = ({ obligation_id, kind, state, viewport }: CoverageKey) => canonicalJson([obligation_id, kind, state, viewport]);

function visualEvidence(selection: ReviewSelection, sessions: readonly JudgmentSession[], approved: string | undefined) {
  const ids = new Set<string>();
  for (const session of sessions) {
    const { pass_1, pass_2, session_id, seal, rows } = session;
    const judged_by = session.judged_by.trim();
    if (ids.has(session_id) || !seal || seal.rows_sha256 !== sealRows(rows) ||
        new Set(rows.map(visualKey)).size !== rows.length) throw Error(`Invalid or repeated sealed session ${session_id}`);
    ids.add(session_id);
    if (!pass_2 || !pass_2.exposed_material.some(m => m.class === ExposureClass.Complaints && SHA256_HEX.test(m.sha256)) ||
        !pass_1.ledger_sha256 || !SHA256_HEX.test(pass_1.ledger_sha256) || deriveIndependence(pass_1, pass_2) !== Independence.Established ||
        session.independence !== Independence.Established || !judged_by || judged_by === "pending" ||
        ENGINE_IDENTITIES.includes(judged_by)) throw Error(`Review independence not established for ${session_id}`);
    const materials = pass_1.exposed_material;
    // A changed-only session can reuse every answer and still dispose of
    // complaints in pass 2. Only a dispatched question needs a packet.
    const dispatched = rows.some(row => row.judged_captures !== undefined);
    if (!approved || materials.find(m => m.class === ExposureClass.ApprovedReference)?.sha256 !== approved ||
        (dispatched && !materials.some(m => m.class === ExposureClass.Packet && SHA256_HEX.test(m.sha256)))) throw Error(`Missing packet or wrong approved reference for ${session_id}`);
  }
  // A repair may judge only changed captures. Pool the sessions, but never
  // choose a convenient verdict among multiple current answers to a question.
  const answers = sessions.flatMap(session => session.rows.map(row => ({ session, row })));
  const ready = selection.ready.map(({ key, keys }) => {
    const candidates = answers.filter(({ row }) => visualKey(row) === visualKey(key));
    const current = candidates.filter(({ row }) => row.question_sha256 && row.rule_sha256 === keys.rule_sha256 &&
      row.judged_captures && isCurrent(row, keys));
    // prepare retries an unverified question even on identical pixels. Keep
    // its rationale until a pass or fail settles it, never overrule a fail.
    const settled = current.filter(({ row }) => row.verdict !== "unverified");
    if (settled.length > 1) throw Error(`Multiple current reviews for ${visualKey(key)}`);
    const answer = settled[0] ?? current[0];
    if (!answer) return { ...key, status: "unverified", reason: candidates.length ? "stale" : "missing" };
    const { row, session } = answer;
    if (!row.rationale.trim()) throw Error(`Missing rationale for ${visualKey(key)}`);
    return { ...key, status: row.verdict, session_id: session.session_id, judged_by: session.judged_by, rationale: row.rationale };
  });
  return [...ready, ...selection.uncaptured.map(({ key, reason }) => ({ ...key, status: "unverified", reason }))];
}

/** A complaint can be closed or reopened by a later sealed review. Each
 * citation belongs to that session's exact ledger, even after a rerun. */
function openFindings(sessions: readonly JudgmentSession[], ledgers: ReadonlyMap<string, RunSummary>, ledgerRef: string) {
  const latest = new Map<string, ComplaintDispositionEntry & { session_id: string; sealed_at: number }>();
  const gaps = new Map<string, { gap: ContractGapEntry; sealed_at: number }>();
  const seen = new Set<string>();
  for (const { session_id, pass_1, seal, rows, complaint_dispositions, contract_gaps } of sessions) {
    if (!complaint_dispositions || !contract_gaps) throw Error(`Missing pass 2 record for ${session_id}`);
    const ledger = ledgers.get(pass_1.ledger_sha256!);
    if ((!rows.length || complaint_dispositions.some(d => d.justifying_rows.length)) && ledger?.inputs.obligation_list_ref !== ledgerRef)
      throw Error(`Supply the report cited by ${session_id} with --prior-run`);
    const valid = validateDispositions(complaint_dispositions, ledger?.rows ?? []);
    if (!valid.ok) throw Error(valid.error.detail);
    const sealed_at = Date.parse(seal!.sealed_at);
    // Repairs retain the original promise verbatim. Rationale may change.
    for (const gap of contract_gaps) {
      const id = canonicalJson([gap.surface, gap.state, gap.viewport, gap.missing_promise]);
      const key = canonicalJson(["gap", id, sealed_at]);
      if (!Number.isFinite(sealed_at) || seen.has(key)) throw Error(`Ambiguous contract gap history for ${id}`);
      seen.add(key);
      const last = gaps.get(id);
      if (!last || last.sealed_at < sealed_at) gaps.set(id, { gap, sealed_at });
    }
    for (const d of complaint_dispositions) {
      const key = canonicalJson([d.complaint_ref, sealed_at]);
      if (!Number.isFinite(sealed_at) || seen.has(key)) throw Error(`Ambiguous complaint history for ${d.complaint_ref}`);
      seen.add(key);
      const last = latest.get(d.complaint_ref);
      if (!last || last.sealed_at < sealed_at) latest.set(d.complaint_ref, { ...d, session_id, sealed_at });
    }
  }
  return {
    complaints: [...latest.values()].filter(d => d.disposition === ComplaintDisposition.Open),
    gaps: [...gaps.values()].map(({ gap }) => gap).filter(g =>
      g.disposition !== "not-a-gap" && g.disposition !== "filed-as-contract-change"),
  };
}

/** Index the full obligation set. A run of a subset cannot attest to omitted
 * states or widths. Routed rows stay unverified in the original report. */
export function evidenceIndex(run: RunSummary, list: ObligationList, selection: ReviewSelection,
  sessions: readonly JudgmentSession[], approved: string | undefined) {
  const run_id = run.run_id;
  if (!run_id || !list.obligations.length || run.inputs.obligation_list_ref !== list.ledger_ref) throw Error("Missing run ID or mismatched checklist");
  if (!run.captures.length || run.costs.captures !== run.captures.length ||
      run.reconciliation.rows_out !== run.rows.length || run.reconciliation.obligations_in !== list.obligations.length)
    throw Error("Incomplete run or inconsistent capture and obligation counts");
  const rows = new Map(run.rows.map(row => [row.engine.instance_id, row]));
  if (rows.size !== run.rows.length) throw Error("Repeated evidence row");
  const captures = new Map(run.captures.map(c => [c.screenshot, viewportClassOf(c.viewport.w)]));
  if (captures.size !== run.captures.length) throw Error("Repeated screenshot path");
  const visual = visualEvidence(selection, sessions, approved);
  const passed = [];
  const open = [];
  const routed = [];
  const excluded = [];
  for (const obligation of list.obligations) for (const kind of obligation.verifier_kinds) {
    const { source_obligation_id, source_revision, complete_meaning } = obligation;
    const source = { source_obligation_id, source_revision, complete_meaning };
    const cells = obligationCells(obligation, kind);
    if (!cells.length) throw Error(`No cells for ${source_obligation_id}`);
    for (const applicability of cells) {
      const { instance_id } = createPending({ ...source, verifier_kind: kind, applicability, run_id });
      const row = rows.get(instance_id);
      if (!row || row.evidence.run_id !== run_id || row.verifier.kind !== kind ||
          canonicalJson(row.applicability) !== canonicalJson(applicability) || canonicalJson(row.contract) !== canonicalJson(source) ||
          row.engine.engine_version !== run.engine_version || row.engine.collector_version !== run.collector_version ||
          row.engine.profile_version !== run.inputs.profile_version || row.artifact.build_sha !== run.head.commit) throw Error(`Missing or stale row for ${source_obligation_id} ${kind} ${applicability.state} ${applicability.viewport}`);
      rows.delete(instance_id);
      const ref = { ...citation(row), source_obligation_id, kind, state: applicability.state, viewport: applicability.viewport };
      if (obligation.not_applicable) {
        if (row.status !== RowStatus.NotApplicable || canonicalJson(row.not_applicable) !== canonicalJson(obligation.not_applicable))
          throw Error(`Missing exclusion authority for ${source_obligation_id}`);
        excluded.push(ref);
      } else if (kind === VerifierKind.Rendered || kind === VerifierKind.Perceptual) {
        if (!isVisualRoute(row) || !visual.some(v => v.obligation_id === source_obligation_id && v.kind === kind))
          throw Error(`Invalid visual route for ${source_obligation_id}`);
        routed.push(ref);
      } else if (row.status === RowStatus.Pass) {
        const missing = [row.evidence.expected, row.evidence.observed].some(v => v === null || v === undefined);
        // The CLI links the run's screenshots on every mechanical row. A
        // copied report may live elsewhere, but those filenames must still
        // resolve, including at the layout the row claims to have measured.
        const linked = row.evidence.artifact_paths.map(file => captures.get(basename(file)));
        if (!row.verifier.rule_id || missing || row.unverified_reason || linked.includes(undefined) ||
            !linked.some(layout => applicability.viewport === ViewportClass.Any || layout === applicability.viewport))
          throw Error(`Missing evidence for ${source_obligation_id}`);
        passed.push(ref);
      } else open.push({ ...ref, status: row.status, reason: row.unverified_reason ?? row.rationale });
    }
  }
  for (const row of rows.values()) {
    if (!row.contract.source_obligation_id.startsWith(UNBOUND_CONTROL_PREFIX)) throw Error("Unlisted evidence row");
    open.push({ ...citation(row), status: row.status, reason: row.rationale });
  }
  const defects = run.edit_check;
  const defectsOk = !defects || (defects.status === "ran" && defects.counts.caught === defects.entries.length &&
    !defects.counts.missed && !defects.counts.broken && !defects.counts.uncovered && !defects.uncovered.length &&
    defects.entries.every(e => e.outcome === "caught" && e.failing?.length));
  const budget_ok = withinBudget(run);
  const { complaints, gaps } = openFindings(sessions, selection.ledgers, list.ledger_ref);
  const complete = budget_ok && defectsOk && !selection.problems.length && !open.length && !gaps.length && !complaints.length && visual.every(v => v.status === "pass") &&
    !run.collection_failures?.length && !run.run_diagnostics.length && !run.reconciliation.missing.length && !run.reconciliation.unlisted.length;
  return { complete, index: { run_id, budget_ok, defects_ok: defectsOk, defects: defects?.counts ?? null, passed, open,
    routed, visual, excluded, gaps, complaints, capture_problems: selection.problems, collection_failures: run.collection_failures ?? [], diagnostics: run.run_diagnostics, reconciliation: run.reconciliation } };
}
