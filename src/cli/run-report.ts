import { fixtureHash } from "../../fixtures/hash";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { InstanceState, UnverifiedReason, VerifierKind } from "../core/enums";
import { routedApplicability, statesOf, transportedInstance } from "../core/evaluate/evaluate";
import { createPending, toUnverified, toValidating, type TerminalInstance } from "../core/evaluate/instance";
import { ZERO_SHA256 } from "../core/identity";
import { err, ok, type Result } from "../core/result";
import { type ManifestRef } from "../core/schema/manifest-schema";
import { type Obligation, type ObligationList, type ReviewEvidenceRoute } from "../core/schema/obligations-schema";
import { type CaptureRecord, type FailuresByRule, type RunSummary, type PageLoadTiming } from "../core/schema/run-summary-schema";
import { DEFAULT_TEXT_SIZE_PX, layoutOfWidth, rowLabelOf, scopeOf, viewportName } from "../core/scope/scope";
import { type Viewport, type PageLoads } from "./matrix";

export enum ExitCode {
  Ok = 0,
  RowsNotAllPassing = 1,
  Blocked = 2,
  ProducerUnavailable = 3,
  Usage = 5,
  BudgetExceeded = 6,
}

export const SUMMARY_FILE = "design-verify.json";

// ---------------------------------------------------------------------------------------------
// Budgets (ADR-0092 D6 / R4 / C7 / KTD7)
// ---------------------------------------------------------------------------------------------

export function slowPageLoad(loads: readonly PageLoadTiming[], limit: number): string | undefined {
  const slow = loads.filter(load => load.wall_ms > limit).sort((a, b) => b.wall_ms - a.wall_ms);
  const first = slow[0];
  if (!first) return undefined;
  const milestones = Object.entries(first.phases_ms ?? {}).sort((a, b) => a[1] - b[1])
    .map(([key, ms]) => key + "=" + ms + "ms").join(", ");
  const timeline = milestones ? " Navigation milestones: " + milestones + "." : "";
  const edit = first.edit_id ? " during edit " + first.edit_id : "";
  return `budget-exceeded: page load ${first.fixture_id} (${first.state_id}) @ ${viewportName(first.viewport)}${edit} took ${first.wall_ms} ms (budget ${limit} ms). ${slow.length} of ${loads.length} loads exceeded the limit.${timeline} Profile startup and initial rendering for this page.`;
}

export enum BudgetKind {
  Capture = "capture",
  Run = "run",
}

export type Budget = { readonly capture_ms: number | null; readonly run_ms: number | null };

/** A timed capture. `text_size_px` absent reads as 16 (SIS-1816 KTD10), as on every record of a capture. */
type TimedCapture = { readonly state_id: string; readonly viewport: Viewport; readonly text_size_px?: number; readonly wall_ms: number };

export type BudgetExceeded =
  | { readonly kind: BudgetKind.Capture; readonly state_id: string; readonly viewport: Viewport; readonly text_size_px?: number; readonly wall_ms: number; readonly budget_ms: number }
  | { readonly kind: BudgetKind.Run; readonly wall_ms: number; readonly budget_ms: number };

/**
 * A capture or a run over its budget is a typed failure. Absent budgets (`null`) check nothing — the calibration pack's
 * deliberate 4 s timeouts pass through. A capture at another text size is one capture like any other (ADR-0092:D6).
 */
export function checkBudget(report: { readonly captures: readonly TimedCapture[]; readonly wall_ms: number }, budget: Budget): Result<void, BudgetExceeded> {
  if (budget.capture_ms !== null) {
    const slow = report.captures.find((c) => c.wall_ms > budget.capture_ms!);
    if (slow !== undefined) return err({ kind: BudgetKind.Capture, state_id: slow.state_id, viewport: slow.viewport, ...(slow.text_size_px !== undefined ? { text_size_px: slow.text_size_px } : {}), wall_ms: slow.wall_ms, budget_ms: budget.capture_ms });
  }
  if (budget.run_ms !== null && report.wall_ms > budget.run_ms) return err({ kind: BudgetKind.Run, wall_ms: report.wall_ms, budget_ms: budget.run_ms });
  return ok(undefined);
}

export function budgetMessage(b: BudgetExceeded): string {
  switch (b.kind) {
    case BudgetKind.Capture:
      return `budget-exceeded: capture ${b.state_id} @ ${b.viewport.w}x${b.viewport.h}${b.text_size_px === undefined || b.text_size_px === DEFAULT_TEXT_SIZE_PX ? "" : ` text ${b.text_size_px}px`} took ${b.wall_ms} ms (budget ${b.budget_ms} ms)`;
    case BudgetKind.Run:
      return `budget-exceeded: run took ${b.wall_ms} ms (budget ${b.budget_ms} ms)`;
  }
}

/**
 * SIS-1407 — the terminal-reason sentence: the LAST stdout line names why the run
 * ended, so an agent never decodes an exit code from memory. Exit 1 must read as the NORMAL,
 * valid-decide-input state it is (rendered/perceptual rows awaiting their judgment sessions), not
 * as a failure an agent starts "fixing"; exit 6 names the capture and the margin (via the
 * budgetMessage it already computes).
 */
export function exitReasonSentence(exit: ExitCode, summary: RunSummary | undefined, producerMessage: string | undefined): string {
  switch (exit) {
    case ExitCode.Ok:
      return summary !== undefined ? `exit 0 — all ${summary.rows.length} row(s) pass` : "exit 0";
    case ExitCode.RowsNotAllPassing: {
      if (summary === undefined) return "exit 1 — not all rows pass";
      const stale = summary.run_diagnostics.find(d => d.code === "stale-citation");
      if (stale) return `exit 1 — ${stale.code}: ${stale.message}`;
      const review = summary.rows.filter((r) => (r.verifier.kind === VerifierKind.Rendered || r.verifier.kind === VerifierKind.Perceptual) && r.status === InstanceState.Unverified).length;
      // SIS-1820 — an edit check can fail a run whose rows all pass (ADR-0094:D112); the sentence says so.
      const mc = summary.mechanical_check;
      const automatic = mc ? `; mechanical checks caught ${mc.counts.caught}/${mc.entries.length}, ${mc.incomplete.length} target(s) without a catch` : "";
      const ec = summary.edit_check;
      const edits = ec === undefined || ec.counts.missed + ec.counts.broken + ec.counts.uncovered === 0 ? "" : `; the edit check has ${ec.counts.missed} missed and ${ec.counts.broken} broken edit(s), ${ec.counts.uncovered} uncovered claim(s)`;
      return `exit 1 — ${summary.rows.length} rows, ${summary.reconciliation.missing.length} missing, ${review} review-required (judgment sessions pending)${edits}${automatic}; the summary is a valid decide input`;
    }
    case ExitCode.Blocked:
      return `exit 2 — blocked (unreadable or invalid input${producerMessage !== undefined ? `: ${producerMessage}` : ""})`;
    case ExitCode.ProducerUnavailable:
      return `exit 3 — producer unavailable (one unverified row per obligation × kind)${producerMessage !== undefined ? `: ${producerMessage}` : ""}`;
    case ExitCode.Usage:
      return `exit 5 — usage error${producerMessage !== undefined ? `: ${producerMessage}` : ""}`;
    case ExitCode.BudgetExceeded:
      return `exit 6 — ${producerMessage ?? "evidence budget exceeded"}`;
  }
}

/**
 * SIS-1407 — the budget-headroom line: the budget is an ADR-0092 stop-loss, and surfacing margin
 * makes latency accretion visible (you cannot quietly eat the headroom) without loosening the gate.
 */
export function budgetHeadroomLine(captures: readonly { wall_ms: number }[], captureBudgetMs: number): string {
  const slowest = captures.reduce((m, c) => Math.max(m, c.wall_ms), 0);
  const above = captures.filter((c) => c.wall_ms > 0.8 * captureBudgetMs).length;
  return `slowest capture ${slowest} ms of ${captureBudgetMs} (${Math.round((slowest / captureBudgetMs) * 100)}%); ${above} capture(s) above 80% of budget`;
}

// ---------------------------------------------------------------------------------------------
// The summary writer (ADR-0092 D1 / R6 / C4)
// ---------------------------------------------------------------------------------------------

/** Write the one summary, atomically (temp + rename) and last, so a reader never sees a half file; the previous run's summary is replaced. */
export function writeSummary(outDir: string, summary: RunSummary): void {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, SUMMARY_FILE);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(summary, null, 2) + "\n");
  renameSync(tmp, file);
}

export function defaultOutDir(cwd: string, obligationsPath: string): string {
  const name = basename(obligationsPath, extname(obligationsPath));
  return join(cwd, ".design-verify", name);
}

/** Every obligation × kind as a producer-unavailable row: the obligations were enumerable, the producer was not.
 *  A transported non-applicability needs no producer, so it terminates exactly as the evaluator would terminate it. */
export function producerUnavailableInstances(run_id: string, obligations: ObligationList, detail: string): TerminalInstance[] {
  const out: TerminalInstance[] = [];
  for (const o of obligations.obligations) {
    for (const kind of o.verifier_kinds) {
      const p = createPending({ run_id, source_obligation_id: o.source_obligation_id, source_revision: o.source_revision, complete_meaning: o.complete_meaning, verifier_kind: kind, applicability: routedApplicability(o) });
      const v = toValidating(p);
      const transported = transportedInstance(v, o);
      if (transported !== undefined) {
        out.push(transported);
        continue;
      }
      out.push(
        toUnverified(v, UnverifiedReason.ProducerUnavailable, [{ code: "producer-unavailable", message: detail }], {
          limitations: "No observation was collected: the browser producer could not run. This row blocks the obligation until a producer runs; it is not a design verdict.",
        }),
      );
    }
  }
  return out;
}

// A failed capture can retain diagnostic pixels. Only a successful one can bind
// those pixels to a manifest for a review packet. Keep that link out of the report.
export type RecordedCapture = { readonly capture: CaptureRecord; readonly manifest: ManifestRef | undefined };

export function perceptualEvidence(
  ob: Obligation, records: readonly RecordedCapture[], route?: ReviewEvidenceRoute,
  fixtureForState?: (state: string) => string | undefined,
) {
  const scope = scopeOf(ob.applicability);
  // The CLI routes one representative state per clause. An explicit compound
  // route requires a witness for each of its binding states on the named fixture.
  const states = route?.binding_states ?? statesOf(ob).slice(0, 1);
  // A packet has one viewport. Try each candidate until all states have
  // witnesses at exactly that viewport and text size on the same fixture.
  const candidates = records.flatMap(({ capture, manifest }) =>
    manifest && capture.confirmed !== false && capture.screenshot_sha256 !== ZERO_SHA256
      && scope.layouts.includes(layoutOfWidth(capture.viewport.w))
      ? [{ capture, manifest }] : []);
  for (const first of candidates) {
    if (first.capture.state_id !== states[0] || (route && first.manifest.fixture_id !== route.fixture_id)) continue;
    // An explicit route can exercise different harness actions on aliases of
    // the same fixture. Bind each alias to its declared scene and actual bytes.
    const matchesFixture = (manifest: ManifestRef, capture: CaptureRecord) =>
      manifest.fixture_id === first.manifest.fixture_id ||
      (route !== undefined && capture.state_id !== states[0] && capture.confirmed === true
        && fixtureForState?.(capture.state_id) === manifest.fixture_id
        && manifest.state === capture.state_id && manifest.build_sha === first.manifest.build_sha
        && manifest.fixture_hash !== ZERO_SHA256 && manifest.fixture_hash !== fixtureHash(""));
    const evidence = states.flatMap(state => candidates.filter(({ capture, manifest }) =>
      capture.state_id === state && matchesFixture(manifest, capture)
      && manifest.fixture_hash === first.manifest.fixture_hash
      && capture.text_size_px === first.capture.text_size_px
      && viewportName(capture.viewport) === viewportName(first.capture.viewport)).slice(0, 1));
    if (evidence.length !== states.length) continue;
    const { manifest, capture } = first;
    return {
      artifact: { build_sha: manifest.build_sha, artifact_revision: manifest.document_revision },
      packet: {
        rendered_evidence: evidence.map(e => ({ artifact_path: e.capture.screenshot, manifest_ref: e.manifest.manifest_id })),
        fixture: { id: manifest.fixture_id, hash: manifest.fixture_hash },
        state: route ? ob.applicability.state : capture.state_id,
        viewport: { ...capture.viewport, class: rowLabelOf(scope) },
      },
    };
  }
  return undefined;
}

export function summaryCosts(outDir: string, captures: readonly CaptureRecord[], wall_ms: number, page_loads: PageLoads): RunSummary["costs"] {
  // The summary counts itself among the files it reports: it is written last, so its size is
  // measured from the screenshots plus its own serialized bytes at write time (see `finalize`).
  const files = captures.length + 1;
  const bytes = captures.reduce((n, c) => n + (existsSync(join(outDir, c.screenshot)) ? statSync(join(outDir, c.screenshot)).size : 0), 0);
  return { captures: captures.length, wall_ms, files, bytes, page_loads };
}

/**
 * NOTE SIS-1816 KTD12 / ADR-0094:D37 — the failing rows grouped under each rule that failed them, in first-seen
 * order. Built from the fail instances (each names every rule that failed it), not from a row's `verifier.rule_id`,
 * which names only the deciding rule: a second rule failing the same row would otherwise disappear.
 */
export function failuresByRule(instances: readonly TerminalInstance[]): FailuresByRule {
  const groups = new Map<string, FailuresByRule[number]["rows"]>();
  for (const i of instances) {
    if (i.state !== InstanceState.Fail) continue;
    for (const rule_id of i.failing_rule_ids) {
      const rows = groups.get(rule_id) ?? [];
      rows.push({ source_obligation_id: i.source_obligation_id, verifier_kind: i.verifier_kind, state: i.applicability.state, viewport: i.applicability.viewport });
      groups.set(rule_id, rows);
    }
  }
  return [...groups.entries()].map(([rule_id, rows]) => ({ rule_id, rows }));
}

export const sha256File = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");
