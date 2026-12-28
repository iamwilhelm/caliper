// proves ADR-0094:D5 (record fields; amended by ADR-0092:D1) / R24 / R28 / R31 / I12 / §5(d) invariants
// Plausible violators: a row type whose `limitations` may be empty; a status enum that lets the
// engine emit `not-applicable` from evaluation; an `unverified` row without a typed reason.
import { describe, expect, test } from "bun:test";
import { DeliveryEvent, Disposition, EvidenceClass, EvidenceState, FailureTag, Integration, OperatorId, OperatorVersion, OutcomeClass, SupportingFamily, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { SAMPLE_REV } from "../test-support";
import { decodeLedgerRow, RowStatus } from "./ledger-row-schema";

function passRow() {
  return {
    contract: { source_obligation_id: "DSB-9200:C5", source_revision: SAMPLE_REV, complete_meaning: "control ≥ 44 css-px on rendered bounds at mobile" },
    applicability: { surface: "controls", state: "default", viewport: ViewportClass.Mobile, consumer: "calibration" },
    status: RowStatus.Pass,
    artifact: { build_sha: "c94a82bf4", artifact_revision: "1", manifest_ref: "m-" + "a".repeat(62) },
    fixture: { fixture_id: "faithful", content_hash: "1d059d7f610d73dd09b646014eec088b68e8409922491e64e0499f8273edfd52" },
    verifier: { kind: VerifierKind.Measure, rule_id: "control-height-min", operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 } },
    evidence: { run_id: "r1", command_or_session: "caliper run …", snapshot_refs: ["s-" + "b".repeat(62)], expected: { min: 44 }, observed: { "rect.height": 44 }, unit: "css-px", tolerance: 0, artifact_paths: [] },
    rationale: "rendered height 44 ≥ 44 css-px, tolerance 0",
    limitations: "visibility established for display/visibility/hidden-attribute/zero-box only",
    engine: { instance_id: "i-1", engine_version: "0.1.0", collector_version: "1", profile_version: "1", evidence_state: EvidenceState.Current },
  };
}

describe("ledger-row-schema — §5(d) shape", () => {
  test("a faithful pass row decodes", () => {
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(passRow()))).ok).toBe(true);
  });

  test("RowStatus covers the three dispositions plus transported not-applicable, and nothing else", () => {
    expect(Object.values(RowStatus).sort()).toEqual([...Object.values(Disposition), "not-applicable"].sort());
  });

  test("an empty Limitations string is rejected (I12)", () => {
    expect(decodeLedgerRow({ ...passRow(), limitations: "" }).ok).toBe(false);
  });

  test("an unverified row must carry a typed unverified_reason from the closed set", () => {
    const row = { ...passRow(), status: RowStatus.Unverified };
    expect(decodeLedgerRow(row).ok).toBe(false);
    expect(decodeLedgerRow({ ...row, unverified_reason: UnverifiedReason.SubjectMissing }).ok).toBe(true);
    expect(decodeLedgerRow({ ...row, unverified_reason: "skipped" }).ok).toBe(false);
  });

  test("a not-applicable row must carry authority and rationale (transported, IT11)", () => {
    const row = { ...passRow(), status: RowStatus.NotApplicable };
    expect(decodeLedgerRow(row).ok).toBe(false);
    expect(decodeLedgerRow({ ...row, not_applicable: { authority: "DSB-9200 r1", rationale: "desktop-only" } }).ok).toBe(true);
  });

  test("a pass row with evidence_state stale is rejected by the schema refinement (I9)", () => {
    const row = passRow();
    expect(decodeLedgerRow({ ...row, engine: { ...row.engine, evidence_state: EvidenceState.Stale } }).ok).toBe(false);
  });

  test("a pass row without a manifest_ref is rejected (I9 / AC27)", () => {
    const row = passRow();
    expect(decodeLedgerRow({ ...row, artifact: { ...row.artifact, manifest_ref: "" } }).ok).toBe(false);
  });

  test("a pass row with empty snapshot_refs is rejected (measure evidence must link its observation)", () => {
    const row = passRow();
    expect(decodeLedgerRow({ ...row, evidence: { ...row.evidence, snapshot_refs: [] } }).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC5 (R23: rows reach the ledger in the EXISTING shape plus the outcome fields) / SIS-1341:AC3 (R19 evidence class)
//        SIS-1346:AC4 (R37: the verdict kind is inspectable on the row) / ADR-0094:D6 (amended by ADR-0092:D1) / R13 / R15 / R19 / R27 / §6(d) / KTD1
// Every new field is OPTIONAL on the row (the packet path and the shipped rows keep decoding); the closed sets
// are enums; `supporting[].can_close` is the literal `false` — a supporting item that could close is
// unrepresentable, which is the mechanical form of "injected geometry cannot close the real-boundary row".
// Plausible violators: `evidence_class` as a free string; a `supporting` item with `can_close: true`; a row
// whose `unverified_reason` accepts the three new reasons but drops one of the old ones.
const SHA = "d2".repeat(32);
function outcomeRow() {
  const row = passRow();
  return {
    ...row,
    contract: { source_obligation_id: "WORKER:T5", source_revision: "worker-v1", complete_meaning: "valid source renders the authored figure under a healthy served Worker" },
    applicability: { ...row.applicability, surface: "diagram-block", state: "healthy" },
    outcome: { outcome_class: OutcomeClass.Healthy, integration: Integration.Unverified },
    evidence: {
      ...row.evidence,
      evidence_class: EvidenceClass.Closing,
      served_asset: { asset_id: "layout-worker", url: "http://127.0.0.1:4321/layout-worker.js", delivery: DeliveryEvent.Response, status: 200, sha256: SHA, size: 1024, worker_started: true },
      supporting: [
        { family: SupportingFamily.InjectedResult, can_close: false, ref: "DocEditor.component-block-proof.test.tsx" },
        { family: SupportingFamily.FakeWorker, can_close: false, ref: "diagram-runtime.test.ts" },
        { family: SupportingFamily.SourceCompile, can_close: false, ref: "elk-layout.test.ts" },
        { family: SupportingFamily.BuildCompletion, can_close: false, ref: "bun frontend" },
        { family: SupportingFamily.AssetUrlAssertion, can_close: false, ref: "harness url assertion" },
      ],
    },
  };
}

describe("ledger-row-schema — outcome rows (R23 / R19 / R37 / §6 d)", () => {
  test("a healthy closing-evidence pass row decodes with its outcome block, evidence class, served asset and five supporting items", () => {
    const res = decodeLedgerRow(JSON.parse(JSON.stringify(outcomeRow())));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(res.value.outcome?.integration).toBe(Integration.Unverified);
    expect(res.value.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(res.value.evidence.served_asset?.sha256).toBe(SHA);
    expect(res.value.evidence.supporting?.map((s) => s.family)).toEqual([SupportingFamily.InjectedResult, SupportingFamily.FakeWorker, SupportingFamily.SourceCompile, SupportingFamily.BuildCompletion, SupportingFamily.AssetUrlAssertion]);
  });

  test("an induced-fault pass row carries trigger_record_ref and healthy_control_ref; a fail row carries a failure_tag", () => {
    const row = outcomeRow();
    const faultPass = { ...row, outcome: { outcome_class: "induced-fault", trigger_record_ref: "run-1/induced-layout-rejection/reject", healthy_control_ref: "WORKER:T5", integration: "unverified" }, evidence: { ...passRow().evidence } };
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(faultPass))).ok).toBe(true);
    const ambientFail = { ...row, status: RowStatus.Fail, outcome: { outcome_class: "healthy", failure_tag: "ambient", integration: "unverified" }, evidence: { ...passRow().evidence } };
    const res = decodeLedgerRow(JSON.parse(JSON.stringify(ambientFail)));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.outcome?.failure_tag).toBe(FailureTag.Ambient);
  });

  test("a row WITHOUT any outcome field still decodes (the shipped rows and the packet path are untouched — R23 'existing row shape')", () => {
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(passRow()))).ok).toBe(true);
    expect("outcome" in passRow()).toBe(false);
  });

  test("outcome_class outside the closed set is rejected at outcome.outcome_class", () => {
    const res = decodeLedgerRow({ ...outcomeRow(), outcome: { outcome_class: "graceful", integration: "unverified" } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("outcome.outcome_class");
  });

  test("failure_tag outside the closed set (`flaky`) is rejected at outcome.failure_tag", () => {
    const res = decodeLedgerRow({ ...outcomeRow(), status: RowStatus.Fail, outcome: { outcome_class: "healthy", failure_tag: "flaky", integration: "unverified" } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("outcome.failure_tag");
  });

  test("outcome.integration is required on an outcome row (R27: rows.json alone states it)", () => {
    const res = decodeLedgerRow({ ...outcomeRow(), outcome: { outcome_class: "healthy" } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("outcome.integration");
  });

  test("evidence_class outside closing | supporting is rejected at evidence.evidence_class", () => {
    const row = outcomeRow();
    const res = decodeLedgerRow({ ...row, evidence: { ...row.evidence, evidence_class: "primary" } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("evidence.evidence_class");
  });

  test("a supporting item with can_close: true is rejected at evidence.supporting.N.can_close (I7: no supporting item may close)", () => {
    const row = outcomeRow();
    const res = decodeLedgerRow({ ...row, evidence: { ...row.evidence, supporting: [{ family: "fake-worker", can_close: true, ref: "x" }] } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("evidence.supporting.0.can_close");
  });

  test("a supporting family outside the five R19 substitutes is rejected at evidence.supporting.N.family", () => {
    const row = outcomeRow();
    const res = decodeLedgerRow({ ...row, evidence: { ...row.evidence, supporting: [{ family: "screenshot", can_close: false, ref: "x" }] } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("evidence.supporting.0.family");
  });

  test("served_asset.sha256 is a sha256 hex or null (an aborted delivery has no body), delivery is a DeliveryEvent, status is a number or null", () => {
    const row = outcomeRow();
    const withNulls = { ...row, evidence: { ...row.evidence, served_asset: { ...row.evidence.served_asset, delivery: DeliveryEvent.RequestFailed, status: null, sha256: null, size: null, worker_started: false, failure_text: "net::ERR_ABORTED" } } };
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(withNulls))).ok).toBe(true);
    const badHash = { ...row, evidence: { ...row.evidence, served_asset: { ...row.evidence.served_asset, sha256: "200 OK" } } };
    const res = decodeLedgerRow(badHash);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.path).toBe("evidence.served_asset.sha256");
    const badDelivery = { ...row, evidence: { ...row.evidence, served_asset: { ...row.evidence.served_asset, delivery: "cached" } } };
    expect(decodeLedgerRow(badDelivery).ok).toBe(false);
  });

  test("the three new unverified reasons decode; every prior reason still does (the set was extended, not replaced)", () => {
    const row = { ...passRow(), status: RowStatus.Unverified };
    for (const reason of ["trigger-unrecorded", "contaminated-state", "closing-evidence-missing", ...Object.values(UnverifiedReason)]) {
      expect({ reason, ok: decodeLedgerRow({ ...row, unverified_reason: reason }).ok }).toEqual({ reason, ok: true });
    }
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D10 ("the closing evidence records the delivered record and each element's drawn-mark count")
//        ADR-0094:D13 (the record carries its resource type) / ADR-0092:D1 (the run summary is the evidence) / plan-0624 U4 / KTD2
// Plausible violators: a row schema with no place for the counts (the module-script closing evidence would be
// dropped or fail decode); a count list that admits negatives; a served_asset that rejects resource_type.
describe("ledger-row-schema — module-script closing evidence (ADR-0094:D10 / D13)", () => {
  function moduleRow() {
    const row = outcomeRow();
    return {
      ...row,
      contract: { ...row.contract, source_obligation_id: "MODULE:MS-HEALTHY" },
      evidence: {
        ...row.evidence,
        served_asset: { asset_id: "figure-module", url: "http://127.0.0.1:4321/figure-module.js", delivery: DeliveryEvent.Response, status: 200, sha256: SHA, size: 2048, worker_started: false, resource_type: "script" },
        drawn_marks: [3, 2],
      },
    };
  }

  test("a healthy pass row whose served_asset carries resource_type and whose evidence carries one count per figure element decodes and keeps both", () => {
    const res = decodeLedgerRow(JSON.parse(JSON.stringify(moduleRow())));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect((res.value.evidence.served_asset as { resource_type?: string } | undefined)?.resource_type).toBe("script");
    expect((res.value.evidence as { drawn_marks?: unknown }).drawn_marks).toEqual([3, 2]);
  });

  test("drawn_marks holds non-negative integer counts only (a negative, fractional or string count is rejected at its path)", () => {
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(moduleRow()))).ok).toBe(true);
    for (const bad of [[-1], [1.5], ["3"]]) {
      const row = moduleRow();
      const res = decodeLedgerRow({ ...row, evidence: { ...row.evidence, drawn_marks: bad } });
      expect({ bad, ok: res.ok }).toEqual({ bad, ok: false });
      if (!res.ok) expect(res.error.path).toMatch(/^evidence\.drawn_marks/);
    }
  });

  test("a Worker closing row without resource_type or drawn_marks still decodes (every existing summary)", () => {
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(outcomeRow()))).ok).toBe(true);
  });
});

// proves ADR-0094:D21 (the closing record carries module_evaluated onto the row) / ADR-0092:D1 (the summary is the evidence)
describe("ledger-row-schema — module_evaluated on the closing record (ADR-0094:D21)", () => {
  test("a module-script closing row whose served_asset says module_evaluated: true decodes and keeps it; a non-boolean is rejected", () => {
    const row = outcomeRow();
    const served = { asset_id: "figure-module", url: "http://127.0.0.1:4321/figure-module.js", delivery: DeliveryEvent.Response, status: 200, sha256: SHA, size: 2048, worker_started: false, resource_type: "script", module_evaluated: true };
    const res = decodeLedgerRow(JSON.parse(JSON.stringify({ ...row, evidence: { ...row.evidence, served_asset: served, drawn_marks: [4] } })));
    expect(res.ok).toBe(true);
    if (res.ok) expect((res.value.evidence.served_asset as { module_evaluated?: boolean } | undefined)?.module_evaluated).toBe(true);
    expect(decodeLedgerRow({ ...row, evidence: { ...row.evidence, served_asset: { ...served, module_evaluated: "yes" } } }).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1816
// proves ADR-0094:D61 (every rule instance reports, in its row's evidence and so in the run summary, the counts it
//        was judged over) / ADR-0094:D27 (the field is optional: every earlier row still decodes) · plan-0649 U6 / KTD12
// Plausible violators: counts stored outside `evidence` (the summary's rows lose them); a required field (every
// stored summary stops decoding); counts typed as free strings.
describe("ledger-row-schema — evidence.counts (ADR-0094:D61)", () => {
  const counts = [
    { rule_id: "palette-law", states: 2, widths: 3, text_sizes: 1, elements: { control: 1, label: 0 } },
    { rule_id: "control-height-min", states: 1, widths: 1, text_sizes: 2, elements: { control: 4 } },
  ];

  test("a row whose evidence carries one counts entry per judged rule decodes to a value deep-equal to its input", () => {
    const row = JSON.parse(JSON.stringify({ ...passRow(), evidence: { ...passRow().evidence, counts } }));
    const res = decodeLedgerRow(row);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(row);
  });

  test("a count that is not a non-negative integer fails decode, while the integer form decodes", () => {
    const withCounts = (c: unknown) => ({ ...passRow(), evidence: { ...passRow().evidence, counts: [c] } });
    expect(decodeLedgerRow(withCounts(counts[0])).ok).toBe(true);
    for (const bad of [{ ...counts[0], widths: -1 }, { ...counts[0], states: 1.5 }, { ...counts[0], elements: { control: "1" } }, { ...counts[0], rule_id: "" }]) expect(decodeLedgerRow(withCounts(bad)).ok).toBe(false);
  });

  test("ADR-0094:D27: a row with no counts still decodes (the field is optional)", () => {
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(passRow()))).ok).toBe(true);
  });
});
