// NOTE AC2 / I1 / KTD14 — `repeat --times N` runs the same inputs N times into
// sibling directories and compares the SEMANTIC rows (KTD14: identity fields that
// legitimately differ — run id, instance id, session, paths — are excluded;
// observed values, status and evidence state count). Costs never enter the
// comparison. A differing row is a finding, not noise to retry away.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { serveFixtures, type FixtureServer } from "../../fixtures/index";
import { canonicalJson } from "../core/identity";
import { compareSemanticRows } from "../core/ledger/ledger-translate";
import type { LedgerRow } from "../core/schema/ledger-row-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { ExitCode } from "./run-report";
import { runCommand, type RunOptions } from "./run-command";

type Evidence = Pick<RunSummary, "captures" | "page_load_timings" | "edit_check">;

// Preserve multiplicity across parallel jobs. Costs and local output paths
// may vary, but the pages, confirmations, pixels and defect witnesses may not.
function evidenceOf(run: Evidence) {
  const sorted = (values: readonly unknown[]) => values.map(canonicalJson).sort();
  const edits = run.edit_check;
  return {
    loads: sorted((run.page_load_timings ?? []).map(({ wall_ms: _, phases_ms: _phases, ...load }) => load)),
    captures: sorted(run.captures.map(({ state_id, viewport, text_size_px, capture_viewport, capture_kind, confirmed, screenshot_sha256 }) =>
      [state_id, viewport, text_size_px ?? 16, capture_viewport ?? viewport, capture_kind ?? null, confirmed ?? null, screenshot_sha256])),
    edits: edits ? [edits.status, edits.sha256, edits.counts, sorted(edits.entries), sorted(edits.uncovered)] : null,
  };
}

export function compareRepeatEvidence(before: Evidence, after: Evidence) {
  const a = evidenceOf(before);
  const b = evidenceOf(after);
  return (["loads", "captures", "edits"] as const).filter(key => canonicalJson(a[key]) !== canonicalJson(b[key]));
}

function timingOf(run: RunSummary) {
  const loads = run.page_load_timings ?? [];
  const limit = run.budget.page_load_ms;
  return {
    wall_ms: run.costs.wall_ms, loads: loads.length, explicit: loads.filter(load => load.explicit).length,
    page_load_ms: limit, peak_load_ms: loads.reduce((peak, load) => Math.max(peak, load.wall_ms), 0),
    over_limit: loads.filter(load => limit !== undefined && load.wall_ms > limit).length,
  };
}

export async function repeatCommand(times: number, base: RunOptions): Promise<{ exit: ExitCode; message?: string }> {
  // The URL contributes to manifest and snapshot identities. Bind one read-only
  // fixture host lazily, after validation. Every run still owns fresh pages.
  let host: FixtureServer | undefined;
  try {
    return await collectRepeats(times, base, () => host ??= serveFixtures());
  } finally {
    host?.stop();
  }
}

async function collectRepeats(times: number, base: RunOptions, host: () => FixtureServer) {
  const runs: string[] = [];
  const rowSets: LedgerRow[][] = [];
  const timings: ReturnType<typeof timingOf>[] = [];
  let baseline: Evidence | undefined;
  const differences: string[] = [];
  let overrun: string | undefined;
  let notice: string | undefined;
  for (let i = 1; i <= times; i++) {
    const out = join(base.out, `run-${i}`);
    const r = await runCommand({ ...base, out }, host);
    if (r.summary === undefined) return { exit: r.exit, message: r.message ?? "run produced no summary" };
    if (r.exit === ExitCode.Blocked || r.exit === ExitCode.ProducerUnavailable) return { exit: r.exit, message: r.message ?? "run did not complete" };
    if (r.exit === ExitCode.BudgetExceeded) overrun ??= r.message ?? "budget-exceeded";
    else notice ??= r.message;
    runs.push(r.summary.run_id ?? `run-${i}`);
    timings.push(timingOf(r.summary));
    if (!baseline) baseline = r.summary;
    else for (const key of compareRepeatEvidence(baseline, r.summary)) differences.push(`run ${i}: ${key} differ from run 1`);
    rowSets.push([...r.summary.rows]);
  }
  const rows = compareRepeatRows(rowSets);
  writeFileSync(join(base.out, "repeat.json"), JSON.stringify({ times, runs, rows, timings, differences }, null, 2) + "\n");
  if (overrun) return { exit: ExitCode.BudgetExceeded, message: overrun };
  if (differences.length) return { exit: ExitCode.RowsNotAllPassing, message: differences.join("\n") };
  return { exit: rows.every((r) => r.identical) ? ExitCode.Ok : ExitCode.RowsNotAllPassing, ...(notice ? { message: notice } : {}) };
}

export function compareRepeatRows(rowSets: readonly (readonly LedgerRow[])[]) {
  // Match the instance identity without its run ID. Index the union so a new
  // state in a later run is visible even if every baseline row still matches.
  const groups = new Map<string, { row: LedgerRow; byRun: Map<number, LedgerRow[]> }>();
  rowSets.forEach((rows, i) => {
    for (const row of rows) {
      const key = canonicalJson([row.contract.source_obligation_id, row.verifier.kind, row.applicability]);
      const group = groups.get(key) ?? { row, byRun: new Map<number, LedgerRow[]>() };
      const peers = group.byRun.get(i) ?? [];
      peers.push(row);
      group.byRun.set(i, peers);
      groups.set(key, group);
    }
  });
  return [...groups.values()].map(({ row, byRun }) => {
    const differences: string[] = [];
    const baseline = byRun.get(0);
    for (let i = 0; i < rowSets.length; i++) {
      const peers = byRun.get(i);
      const run = `run ${i + 1}`;
      if (peers && peers.length > 1) differences.push(`${run}: duplicate row`);
      if (!baseline && peers) differences.push(`${run}: extra row`);
      if (baseline && !peers) differences.push(`${run}: row missing`);
      if (i === 0 || baseline?.length !== 1 || peers?.length !== 1) continue;
      for (const d of compareSemanticRows(row, peers[0]!).differences) differences.push(`${run}: ${d}`);
    }
    return { source_obligation_id: row.contract.source_obligation_id, verifier_kind: row.verifier.kind, applicability: row.applicability, identical: differences.length === 0, differences };
  });
}
