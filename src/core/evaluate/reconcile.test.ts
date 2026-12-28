// proves ADR-0094:D5 (blocking diagnostic ⇒ reconcile the original ledger; amended by ADR-0092:D1) / SIS-1340:preamble-1332-import (F1)
//        R25 / R30 / I4 / IT10 / IT13 / AC18 / AC23 / KTD5
// Plausible violators: `missing = []` computed from the rows alone (so zero rows reads as "nothing to
// check"); per-obligation rather than per-(obligation, kind) accounting; counting an N/A row as pass.
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason, VerifierKind } from "../enums";
import { obligation, obligationsFor } from "../test-support";
import { reconcile } from "./reconcile";
import type { ReconcileRow } from "./reconcile";

function row(source_obligation_id: string, verifier_kind = VerifierKind.Measure, state = InstanceState.Pass): ReconcileRow {
  return { source_obligation_id, verifier_kind, state, instance_id: `${source_obligation_id}/${verifier_kind}` };
}
const three = () => obligationsFor(["DSB-9200:C1", "DSB-9200:C2", "DSB-9200:C3"]);

describe("reconcile — obligations in ↔ rows out (F1)", () => {
  test("every obligation×kind with a row → missing = [] and counts match", () => {
    const rec = reconcile(three(), [row("DSB-9200:C1"), row("DSB-9200:C2", VerifierKind.Measure, InstanceState.Unverified), row("DSB-9200:C3")]);
    expect(rec).toEqual({ obligations_in: 3, rows_out: 3, missing: [], unlisted: [] });
  });

  test("AC18: rows for C1 and C3 only → missing names C2 (the evaluator-iterates-rules violator is caught here)", () => {
    const rec = reconcile(three(), [row("DSB-9200:C1"), row("DSB-9200:C3")]);
    expect(rec.missing).toEqual(["DSB-9200:C2"]);
    expect(rec.rows_out).toBe(2);
  });

  test("IT13 / AC23: zero rows against three obligations → all three missing; an empty array is never success", () => {
    const rec = reconcile(three(), []);
    expect(rec.missing).toEqual(["DSB-9200:C1", "DSB-9200:C2", "DSB-9200:C3"]);
  });

  test("an empty ledger with zero rows is honestly empty (nothing was dropped)", () => {
    expect(reconcile(obligationsFor([]), []).missing).toEqual([]);
  });

  test("accounting is per verifier kind: C2 requires measure+rendered; a measure row alone leaves C2 missing", () => {
    const list = { ...obligationsFor(["DSB-9200:C1"]), obligations: [obligation("DSB-9200:C1"), obligation("DSB-9200:C2", [VerifierKind.Measure, VerifierKind.Rendered])] };
    const rec = reconcile(list, [row("DSB-9200:C1"), row("DSB-9200:C2", VerifierKind.Measure)]);
    expect(rec.missing).toEqual(["DSB-9200:C2"]);
    const full = reconcile(list, [row("DSB-9200:C1"), row("DSB-9200:C2", VerifierKind.Measure), row("DSB-9200:C2", VerifierKind.Rendered)]);
    expect(full.missing).toEqual([]);
  });

  test("a row for an obligation the ledger does not carry is reported as unlisted, never silently counted (R25)", () => {
    const rec = reconcile(three(), [row("DSB-9200:C1"), row("DSB-9200:C2"), row("DSB-9200:C3"), row("DSB-9200:C9")]);
    expect(rec.unlisted).toEqual(["DSB-9200:C9"]);
    expect(rec.missing).toEqual([]);
  });

  test("an unverified row COVERS its obligation for accounting but a not-applicable obligation is only covered by its transported N/A row", () => {
    const list = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C7", [VerifierKind.Measure], { not_applicable: { authority: "a", rationale: "r" } })] };
    expect(reconcile(list, []).missing).toEqual(["DSB-9200:C7"]);
    expect(reconcile(list, [{ ...row("DSB-9200:C7"), state: InstanceState.Unverified, not_applicable: { authority: "a", rationale: "r" } }]).missing).toEqual([]);
  });

  test("reconcile is pure: it does not mutate its inputs and yields equal output for equal input", () => {
    const list = three();
    const rows = [row("DSB-9200:C1")];
    const before = JSON.stringify({ list, rows });
    const a = reconcile(list, rows);
    const b = reconcile(list, rows);
    expect(a).toEqual(b);
    expect(JSON.stringify({ list, rows })).toBe(before);
    expect(a.missing.includes("DSB-9200:C2") && UnverifiedReason.SubjectMissing).toBe(UnverifiedReason.SubjectMissing);
  });
});
