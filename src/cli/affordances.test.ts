// SIS-1407 — the four print-what-you-already-computed affordances.
import { describe, expect, test } from "bun:test";
import { DiagnosticSeverity } from "../core/enums";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { budgetHeadroomLine, budgetMessage, BudgetKind, exitReasonSentence, ExitCode } from "./run-report";

const summary = (over: Partial<RunSummary> = {}): RunSummary =>
  ({
    rows: [
      { contract: { source_obligation_id: "C1", source_revision: "r", complete_meaning: "m" }, applicability: { surface: "s", state: "default", viewport: "desktop", consumer: "c" }, status: "pass", artifact: { build_sha: "a", artifact_revision: "1", manifest_ref: "" }, fixture: { fixture_id: "f", content_hash: "0".repeat(64) }, verifier: { kind: "measure", rule_id: "r1", operator: { id: "numeric-range", version: "1" } }, evidence: { run_id: "run", command_or_session: "c", snapshot_refs: [], expected: null, observed: null, unit: "", tolerance: 0, artifact_paths: [] }, rationale: "r", limitations: "l", engine: { instance_id: "i", engine_version: "0.1.0", collector_version: "2", profile_version: "1", evidence_state: "current" } },
      { contract: { source_obligation_id: "C2", source_revision: "r", complete_meaning: "m" }, applicability: { surface: "s", state: "default", viewport: "desktop", consumer: "c" }, status: "unverified", unverified_reason: "capability-unsupported", artifact: { build_sha: "a", artifact_revision: "1", manifest_ref: "" }, fixture: { fixture_id: "f", content_hash: "0".repeat(64) }, verifier: { kind: "perceptual", rule_id: "", operator: { id: "", version: "" } }, evidence: { run_id: "run", command_or_session: "c", snapshot_refs: [], expected: null, observed: null, unit: "", tolerance: 0, artifact_paths: [] }, rationale: "r", limitations: "l", engine: { instance_id: "i", engine_version: "0.1.0", collector_version: "2", profile_version: "1", evidence_state: "current" } },
    ],
    run_diagnostics: [],
    reconciliation: { obligations_in: 2, rows_out: 2, missing: [] },
    costs: { captures: 2, wall_ms: 1000, files: 3, bytes: 100, page_loads: { state_matrix: 1, transition_resets: 0 } },
    captures: [],
    ...over,
  }) as unknown as RunSummary;

describe("exitReasonSentence — the terminal reason is a sentence, never a code to decode", () => {
  test("exit 1 names the row count, the missing count, and the review-required count, and states the summary is a valid decide input", () => {
    const s = summary();
    expect(exitReasonSentence(ExitCode.RowsNotAllPassing, s, undefined)).toBe("exit 1 — 2 rows, 0 missing, 1 review-required (judgment sessions pending); the summary is a valid decide input");
  });

  test("exit 1 explains a stale citation even when the measured rows pass", () => {
    const s = summary({
      rows: summary().rows.filter(row => row.status === "pass"),
      reconciliation: { obligations_in: 1, rows_out: 1, missing: [], unlisted: [] },
      run_diagnostics: [{ severity: DiagnosticSeverity.Warning, code: "stale-citation", message: "C1 cites r0, expected r1" }],
    });
    expect(exitReasonSentence(ExitCode.RowsNotAllPassing, s, undefined)).toBe("exit 1 — stale-citation: C1 cites r0, expected r1");
  });

  test("exit 0 reads as the healthy state", () => {
    expect(exitReasonSentence(ExitCode.Ok, summary(), undefined)).toBe("exit 0 — all 2 row(s) pass");
  });

  test("exit 6 names the capture and the margin (the budgetMessage it already computes)", () => {
    const message = budgetMessage({ kind: BudgetKind.Capture, state_id: "gained", viewport: { w: 375, h: 812 }, wall_ms: 3043, budget_ms: 3000 });
    const s = exitReasonSentence(ExitCode.BudgetExceeded, summary(), message);
    expect(s).toContain("exit 6 —");
    expect(s).toContain("gained");
    expect(s).toContain("3043 ms (budget 3000 ms)");
  });

  test("exit 2/3/5 name the class and carry the producer message", () => {
    expect(exitReasonSentence(ExitCode.Blocked, undefined, "obligations.1.unsupported_by_engine: expected object, actual null")).toContain("unreadable or invalid input: obligations.1.unsupported_by_engine");
    expect(exitReasonSentence(ExitCode.ProducerUnavailable, undefined, "browser crashed")).toContain("producer unavailable");
    expect(exitReasonSentence(ExitCode.Usage, undefined, "--state needs a value")).toContain("usage error: --state needs a value");
  });
});

describe("budgetHeadroomLine — margin as a signal, not a wall", () => {
  test("the slowest capture and its percentage, plus the above-80% count", () => {
    const line = budgetHeadroomLine([{ wall_ms: 900 }, { wall_ms: 2600 }, { wall_ms: 1200 }], 3000);
    expect(line).toContain("slowest capture 2600 ms of 3000 (87%)");
    expect(line).toContain("1 capture(s) above 80% of budget");
  });

  test("a healthy matrix shows headroom and zero above-budget captures", () => {
    const line = budgetHeadroomLine([{ wall_ms: 900 }, { wall_ms: 950 }], 3000);
    expect(line).toContain("slowest capture 950 ms of 3000 (32%)");
    expect(line).toContain("0 capture(s) above 80% of budget");
  });
});
