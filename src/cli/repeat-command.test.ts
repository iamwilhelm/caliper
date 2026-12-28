import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { EvidenceState, InstanceState, VerifierKind, ViewportClass } from "../core/enums";
import type { LedgerRow } from "../core/schema/ledger-row-schema";
import { main } from "./main";
import { compareRepeatRows, compareRepeatEvidence } from "./repeat-command";
import { EditCheckStatus, EditOutcome } from "../core/schema/edit-check-schema";

test("repeat checks every capture, load and failed defect claim irrespective of scheduling order or cost", () => {
  const cell = { state_id: "open", viewport: { w: 375, h: 812 }, wall_ms: 85 };
  const load = { ...cell, fixture_id: "menu", explicit: true };
  const capture = { ...cell, screenshot: "open.png", screenshot_sha256: "a".repeat(64), confirmed: true };
  const failure = { rule_id: "height", cites: "C1", viewport: ViewportClass.Mobile, failed_claims: ["lower-bound"] };
  const entry = { edit_id: "shrink", state: "open", cites: { id: "C1", revision: "1" }, outcome: EditOutcome.Caught, failing: [failure] };
  const edit_check = {
    path: "@inline", sha256: "b".repeat(64), status: EditCheckStatus.Ran, entries: [entry], uncovered: [],
    counts: { caught: 1, missed: 0, broken: 0, uncovered: 0 }, wall_ms: 125,
    page_loads: { edit_loads: 1, transition_resets: 0, step_resets: 0 },
  };
  const run = { page_load_timings: [load, { ...load, edit_id: "shrink" }], captures: [capture], edit_check };
  expect(compareRepeatEvidence(run, { ...run, page_load_timings: [run.page_load_timings[1]!, { ...load, wall_ms: 500, phases_ms: { document: 15 } }] })).toEqual([]);
  expect(compareRepeatEvidence(run, {
    page_load_timings: [load], captures: [{ ...capture, screenshot_sha256: "c".repeat(64) }],
    edit_check: { ...edit_check, entries: [{ ...entry, failing: [{ ...failure, failed_claims: ["different"] }] }] },
  })).toEqual(["loads", "captures", "edits"]);
  expect(compareRepeatEvidence(run, {
    ...run, page_load_timings: [{ ...load, explicit: false }, run.page_load_timings[1]!],
    captures: [{ ...capture, confirmed: false }],
  })).toEqual(["loads", "captures"]);
});

function row(state: string, viewport: ViewportClass, height: number): LedgerRow {
  return {
    contract: { source_obligation_id: "selector:height", source_revision: "1", complete_meaning: "Selector stays usable" },
    applicability: { surface: "selector", consumer: "editor", state, viewport },
    verifier: { kind: VerifierKind.Measure, rule_id: "height", operator: { id: "numeric-range", version: "1" } },
    artifact: { build_sha: "build", artifact_revision: "1", manifest_ref: "manifest" },
    fixture: { fixture_id: "options", content_hash: "0".repeat(64) },
    status: InstanceState.Pass,
    rationale: "Height meets minimum", limitations: "Test fixture",
    engine: { instance_id: "instance", engine_version: "1", collector_version: "1", profile_version: "1", evidence_state: EvidenceState.Current },
    evidence: { run_id: "run", command_or_session: "", snapshot_refs: ["snapshot"], expected: 44, observed: height, unit: "css-px", tolerance: 0, artifact_paths: [] },
  };
}

const closed = row("closed", ViewportClass.Mobile, 44);
const open = row("open", ViewportClass.Mobile, 48);
const wide = row("open", ViewportClass.Desktop, 52);

test("invalid repeat counts cannot produce a successful empty repeat report", async () => {
  const out = mkdtempSync("/tmp/dv-repeat-");
  try {
    for (const times of ["0", "-1", "bad", "0.5", "Infinity"]) {
      let diagnostic = "";
      const status = await main([
        "repeat", "--times", times, "--contract", "missing.dvl",
        "--profile", "profile.json", "--obligations", "obligations.json", "--fixture", "faithful",
        "--viewport", "375x812", "--state", "default", "--out", out,
      ], { cwd: out, stdout: () => {}, stderr: text => { diagnostic += text; } });
      expect(status).toBe(5);
      expect(diagnostic).toContain("--times");
      expect(existsSync(join(out, "repeat.json"))).toBe(false);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("repeat matches reordered states and layouts, and isolates a changed measurement", () => {
  const baseline = [closed, open, wide];
  const repeat = [wide, closed, open];
  expect(compareRepeatRows([baseline, repeat]).map(r => r.identical)).toEqual([true, true, true]);
  const results = compareRepeatRows([baseline, repeat, [closed, row("open", ViewportClass.Desktop, 53), open]]);
  expect(results.map(r => r.identical)).toEqual([true, true, false]);
  expect(results[2]).toMatchObject({ applicability: wide.applicability, differences: ["run 3: evidence.observed: 52 ≠ 53"] });
});

test("repeat reports missing, extra and duplicate rows including duplicates in the first run", () => {
  const results = compareRepeatRows([[closed, open, open], [closed, closed, wide], [closed, open]]);
  expect(results.map(r => r.differences)).toEqual([
    ["run 2: duplicate row"],
    ["run 1: duplicate row", "run 2: row missing"],
    ["run 2: extra row"],
  ]);
  expect(results.every(r => !r.identical)).toBe(true);
});

test("consumer, surface and verifier distinguish rows even at the same state and layout", () => {
  const baseline = [
    closed,
    { ...closed, applicability: { ...closed.applicability, consumer: "preview" } },
    { ...closed, applicability: { ...closed.applicability, surface: "sidebar" } },
    { ...closed, verifier: { ...closed.verifier, kind: VerifierKind.Browser } },
  ];
  expect(compareRepeatRows([baseline, baseline.toReversed()]).map(r => r.identical)).toEqual([true, true, true, true]);
});
