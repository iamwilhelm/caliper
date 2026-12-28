// proves ADR-0094:D5 (applicability inherited from the ledger; amended by ADR-0092:D1) / R25 / KTD5 / IT11 (N/A carries authority)
// Plausible violator: a list schema that accepts `visual`/`temporal` as verifier kinds (they are DSB
// compatibility tags, not kinds), or a `not_applicable` flag with no authority/rationale.
import { isDeepStrictEqual } from "node:util";
import { describe, expect, test } from "bun:test";
import { OutcomeClass, VerifierKind } from "../enums";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { obligation, obligationsFor, outcomeObligation, SUPPORTING_FAMILIES, without, workerOutcomesObligations } from "../test-support";
import { decodeObligationList } from "./obligations-schema";

test("review evidence routes preserve source applicability while naming compound binding evidence", () => {
  const list = obligationsFor(["DSB-9200:C5"]);
  const result = decodeObligationList({
    ...list,
    review_evidence_routes: [
      { obligation_id: "DSB-9200:C5", fixture_id: "feature", binding_states: ["option-a", "option-b"] },
    ],
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.review_evidence_routes?.[0]?.binding_states).toEqual(["option-a", "option-b"]);
  expect(result.value.obligations[0]?.applicability.state).toBe(
    list.obligations[0]!.applicability.state,
  );
});

test("only rendered questions covering both layouts can require cross-layout comparisons", () => {
  const list = obligationsFor(["comparison"]);
  const row = list.obligations[0]!;
  const decode = (viewport: string, verifier_kinds: string[], compare_across_layouts: string[]) => decodeObligationList({
    ...list,
    obligations: [{ ...row, verifier_kinds, applicability: { ...row.applicability, viewport } }],
    review_evidence_routes: [{ obligation_id: row.source_obligation_id, fixture_id: "primary", binding_states: ["default"], compare_across_layouts }],
  });
  expect(decode("both", ["rendered"], ["other"]).ok).toBe(true);
  expect(decode("both", ["rendered"], []).ok).toBe(false);
  expect(decode("both", ["rendered"], [" "]).ok).toBe(false);
  for (const scope of ["any", "mobile", "desktop"]) expect(decode(scope, ["rendered"], ["other"]).ok).toBe(false);
  expect(decode("both", ["perceptual"], ["other"]).ok).toBe(false);
});

describe("obligations-schema — the applicable obligation list (KTD5)", () => {
  test("a faithful list decodes with ledger_ref and one entry per obligation", () => {
    const res = decodeObligationList(JSON.parse(JSON.stringify(obligationsFor(["DSB-9200:C5", "DSB-9200:C18"]))));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.ledger_ref).toMatch(/\S/);
    expect(res.value.obligations.map((o) => o.source_obligation_id)).toEqual(["DSB-9200:C5", "DSB-9200:C18"]);
  });

  test("verifier_kinds outside the VerifierKind enum (`visual`, `temporal`) are rejected", () => {
    const list = { ...obligationsFor([]), obligations: [obligation("DSB-9201:C-legacy-3", ["visual" as VerifierKind])] };
    expect(decodeObligationList(list).ok).toBe(false);
  });

  test("an empty verifier_kinds list is rejected (an obligation with no kind has no producer)", () => {
    const list = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C5", [])] };
    expect(decodeObligationList(list).ok).toBe(false);
  });

  test("not_applicable requires both authority and rationale (IT11 transport, never a bare flag)", () => {
    const withAuthority = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C7", [VerifierKind.Measure], { not_applicable: { authority: "DSB-9200 r1 §Scope", rationale: "desktop-only item" } })] };
    expect(decodeObligationList(withAuthority).ok).toBe(true);
    const bareFlag = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C7", [VerifierKind.Measure], { not_applicable: true })] };
    expect(decodeObligationList(bareFlag).ok).toBe(false);
    const noRationale = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C7", [VerifierKind.Measure], { not_applicable: { authority: "x" } })] };
    expect(decodeObligationList(noRationale).ok).toBe(false);
  });

  test("unsupported_by_engine requires a limitation text and supporting evidence pointers (R55)", () => {
    const good = { ...obligationsFor([]), obligations: [obligation("DSB-9201:C-legacy-2", [VerifierKind.Browser], { unsupported_by_engine: { limitation: "browser-temporal behavior outside the initial operator vocabulary", supporting_evidence: ["scripts/qa-pager-smoke.sh"] } })] };
    expect(decodeObligationList(good).ok).toBe(true);
    const bad = { ...obligationsFor([]), obligations: [obligation("DSB-9201:C-legacy-2", [VerifierKind.Browser], { unsupported_by_engine: true })] };
    expect(decodeObligationList(bad).ok).toBe(false);
  });

  test("complete_meaning is required and non-empty (the row must carry the source meaning)", () => {
    const list = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C5", [VerifierKind.Measure], { complete_meaning: "" })] };
    expect(decodeObligationList(list).ok).toBe(false);
  });

  test("unknown schema_version is rejected", () => {
    expect(decodeObligationList({ ...obligationsFor(["DSB-9200:C5"]), schema_version: "7" }).ok).toBe(false);
  });

  // The list's top-level `note` is the author's free-text remark (why a list is empty, which register it was cut
  // from). Polecats kept writing one and the strict decoder refused the whole list (SIS-1843 mayor run). Plausible
  // violators: a decoder that still refuses `note`; one that drops or defaults it (the master-corpus guard needs
  // deep-equal); one that loosens to any excess key (`_note`, a typo of a real field).
  test("a top-level `note` string decodes to exactly its JSON; a non-string `note` and other unknown keys are still refused", () => {
    const noted = JSON.parse(JSON.stringify({ ...obligationsFor(["DSB-9200:C5"]), note: "no DSB rows for this ticket" })) as unknown;
    const r = decodeObligationList(noted);
    expect(r.ok && isDeepStrictEqual(r.value, noted)).toBe(true);
    expect(decodeObligationList({ ...obligationsFor([]), note: 3 }).ok).toBe(false);
    expect(decodeObligationList({ ...obligationsFor([]), _note: "x" }).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC1 / SIS-1341:AC4 / SIS-1341:P-legacy-1 / R1 / R3 / R7 / R10 / R21 (declared-absence half) / T3 / I1 / AC1 (schema half) / KTD1
// The `outcome` block is OPTIONAL on the entry (shipped DSB files keep decoding — the negative control that
// this change is additive) and its conditional fields are refined by class. The class is DECLARED here and
// never inferred from an observation (I1): a list that lacks it is contract-invalid at decode (T3).
// Plausible violators: `outcome` made required (breaks every shipped list); a permissive decoder that lets a
// healthy entry carry `fault_trigger_ref` (the healthy row could then be "credited" from a fault run).
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const withOutcome = (entry: unknown) => ({ ...obligationsFor([]), obligations: [entry] });
const errorOf = (input: unknown) => {
  const res = decodeObligationList(input);
  if (res.ok) throw new Error("expected a decode failure");
  return res.error;
};

describe("obligations-schema — outcome-classed entries (R1 / R3 / KTD1)", () => {
  test("the four-entry worker-outcomes matrix decodes and every entry keeps its declared class", () => {
    const res = decodeObligationList(plain(workerOutcomesObligations()));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.obligations.map((o) => o.outcome?.outcome_class)).toEqual([OutcomeClass.Healthy, OutcomeClass.InducedFault, OutcomeClass.InducedFault, OutcomeClass.InvalidInput]);
    expect(res.value.obligations[0]?.outcome?.expected_outcome.state).toBe("healthy");
    expect(res.value.obligations[0]?.outcome?.closing_asset).toEqual({ asset_id: "layout-worker", expected_sha256: "d2".repeat(32) });
    expect(res.value.obligations[1]?.outcome?.fault_trigger_ref).toBe("reject");
    expect(res.value.obligations[1]?.outcome?.healthy_control_ref).toBe("WORKER:T5");
    expect(res.value.obligations[3]?.outcome?.invalid_fixture_ref).toEqual({ fixture_id: "worker-outcomes-invalid-source", fixture_hash: "1e".repeat(32) });
  });

  test("an entry WITHOUT `outcome` still decodes (backward compatibility — the shipped DSB lists carry none)", () => {
    expect(decodeObligationList(plain(obligationsFor(["DSB-9200:C5"]))).ok).toBe(true);
  });

  test("the frozen controls obligations (no outcome blocks) decode unchanged through this schema", () => {
    const frozen = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "calibration", "inputs", "obligations.json"), "utf8")) as unknown;
    expect(decodeObligationList(frozen).ok).toBe(true);
  });

  test("R1 / I1: `outcome` without `outcome_class` fails decode AT the class path — the class is declared, never defaulted", () => {
    const healthy = outcomeObligation("healthy");
    const entry = { ...healthy, outcome: without(healthy.outcome!, "outcome_class") };
    const error = errorOf(plain(withOutcome(entry)));
    expect(error.path).toBe("obligations.0.outcome.outcome_class");
  });

  test("R1: an outcome_class outside the closed set (`degraded`) fails decode at the class path", () => {
    const entry = outcomeObligation("healthy", { outcome: { outcome_class: "degraded" as never } });
    expect(errorOf(plain(withOutcome(entry))).path).toBe("obligations.0.outcome.outcome_class");
  });

  test("R3: `expected_outcome.state` is required on every classed entry", () => {
    const healthy = outcomeObligation("healthy");
    const entry = { ...healthy, outcome: { ...healthy.outcome!, expected_outcome: {} } };
    expect(errorOf(plain(withOutcome(entry))).path).toMatch(/^obligations\.0\.outcome\.expected_outcome/);
  });
});

describe("obligations-schema — conditional fields are refined by class (T3 / R7 / R10 / R21)", () => {
  test("T3: a `fault_trigger_ref` on a HEALTHY entry is rejected (a healthy row must never name a fault)", () => {
    const entry = outcomeObligation("healthy", { outcome: { fault_trigger_ref: "reject" } });
    const error = errorOf(plain(withOutcome(entry)));
    expect(error.path).toMatch(/^obligations\.0\.outcome/);
    expect(error.message).toMatch(/fault_trigger_ref/);
  });

  test("T3: a `fault_trigger_ref` on an INVALID-INPUT entry is rejected (R22: source modification is not a fault)", () => {
    const entry = outcomeObligation("invalid-input", { outcome: { fault_trigger_ref: "reject" } });
    expect(errorOf(plain(withOutcome(entry))).message).toMatch(/fault_trigger_ref/);
  });

  test("R7 / R10: an induced-fault entry without `fault_trigger_ref`, or without `healthy_control_ref`, is rejected naming the missing field", () => {
    const fault = outcomeObligation("induced-fault");
    const noTrigger = { ...fault, outcome: without(fault.outcome!, "fault_trigger_ref") };
    expect(errorOf(plain(withOutcome(noTrigger))).message).toMatch(/fault_trigger_ref/);
    const noControl = { ...fault, outcome: without(fault.outcome!, "healthy_control_ref") };
    expect(errorOf(plain(withOutcome(noControl))).message).toMatch(/healthy_control_ref/);
  });

  test("T3: a healthy entry without `closing_asset` is rejected (R17: the closing evidence must be declared before the run)", () => {
    const healthy = outcomeObligation("healthy");
    const entry = { ...healthy, outcome: without(healthy.outcome!, "closing_asset") };
    expect(errorOf(plain(withOutcome(entry))).message).toMatch(/closing_asset/);
  });

  test("closing_asset.expected_sha256 must be a sha256 hex, not a label like `latest`", () => {
    const entry = outcomeObligation("healthy", { outcome: { closing_asset: { asset_id: "layout-worker", expected_sha256: "latest" } } });
    expect(errorOf(plain(withOutcome(entry))).path).toBe("obligations.0.outcome.closing_asset.expected_sha256");
  });

  test("a `closing_asset` on an induced-fault or invalid-input entry is rejected (only the healthy row closes on delivery)", () => {
    const onFault = outcomeObligation("induced-fault", { outcome: { closing_asset: { asset_id: "layout-worker", expected_sha256: "d2".repeat(32) } } });
    expect(errorOf(plain(withOutcome(onFault))).message).toMatch(/closing_asset/);
    const onInvalid = outcomeObligation("invalid-input", { outcome: { closing_asset: { asset_id: "layout-worker", expected_sha256: "d2".repeat(32) } } });
    expect(errorOf(plain(withOutcome(onInvalid))).message).toMatch(/closing_asset/);
  });

  test("T3 / R21: an invalid-input entry without `invalid_fixture_ref` is rejected; with `faces` it is rejected (there is no rendered/error face to declare)", () => {
    const invalid = outcomeObligation("invalid-input");
    const noRef = { ...invalid, outcome: without(invalid.outcome!, "invalid_fixture_ref") };
    expect(errorOf(plain(withOutcome(noRef))).message).toMatch(/invalid_fixture_ref/);
    const withFaces = outcomeObligation("invalid-input", { outcome: { expected_outcome: { state: "invalid-source", faces: { rendered: "rendered-face", error: "error-face", diagnostic: "error-p" } } } });
    expect(errorOf(plain(withOutcome(withFaces))).message).toMatch(/faces/);
  });

  test("healthy and induced-fault entries REQUIRE `faces` (the classifier keys on declared subjects, never on the observation — I1)", () => {
    const healthy = outcomeObligation("healthy", { outcome: { expected_outcome: { state: "healthy" } } });
    expect(errorOf(plain(withOutcome(healthy))).message).toMatch(/faces/);
    const fault = outcomeObligation("induced-fault", { outcome: { expected_outcome: { state: "induced-layout-rejection" } } });
    expect(errorOf(plain(withOutcome(fault))).message).toMatch(/faces/);
  });

  test("an `invalid_fixture_ref` on a healthy entry is rejected, and its fixture_hash must be sha256 hex", () => {
    const onHealthy = outcomeObligation("healthy", { outcome: { invalid_fixture_ref: { fixture_id: "x", fixture_hash: "1e".repeat(32) } } });
    expect(errorOf(plain(withOutcome(onHealthy))).message).toMatch(/invalid_fixture_ref/);
    const badHash = outcomeObligation("invalid-input", { outcome: { invalid_fixture_ref: { fixture_id: "x", fixture_hash: "not-a-hash" } } });
    expect(errorOf(plain(withOutcome(badHash))).path).toBe("obligations.0.outcome.invalid_fixture_ref.fixture_hash");
  });
});

describe("obligations-schema — supporting evidence is a closed family set (R19)", () => {
  test("all five families decode on a healthy entry with can-close-less refs (the row adds can_close: false, never the entry)", () => {
    const res = decodeObligationList(plain(withOutcome(outcomeObligation("healthy"))));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.obligations[0]?.outcome?.supporting_evidence?.map((s) => s.family).sort()).toEqual([...SUPPORTING_FAMILIES].sort());
  });

  test("a family outside the closed set (`screenshot-diff`) fails decode at the family path", () => {
    const entry = outcomeObligation("healthy", { outcome: { supporting_evidence: [{ family: "screenshot-diff" as never, ref: "x" }] } });
    expect(errorOf(plain(withOutcome(entry))).path).toBe("obligations.0.outcome.supporting_evidence.0.family");
  });

  test("a supporting item cannot carry `can_close: true` — the entry has no such field at all", () => {
    const entry = outcomeObligation("healthy", { outcome: { supporting_evidence: [{ family: SUPPORTING_FAMILIES[0]!, ref: "x", can_close: true } as never] } });
    expect(errorOf(plain(withOutcome(entry))).path).toBe("obligations.0.outcome.supporting_evidence.0.can_close");
  });

  test("supporting_evidence is optional on every class (an induced-fault entry may carry none)", () => {
    expect(decodeObligationList(plain(withOutcome(outcomeObligation("induced-fault")))).ok).toBe(true);
    expect(decodeObligationList(plain(withOutcome(obligation("DSB-9200:C5")))).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ SIS-1816
// proves ADR-0094:D32 (an obligation answers where + how much width can affect it) / ADR-0094:D55 (the text-size
//        word) / ADR-0094:D65 (the retrofit form `all` + `independent` decodes as metadata) / ADR-0094:D27 (a legacy
//        obligation decodes to itself, with no key added)
// Plausible violators: `viewport` left required (no retrofitted row decodes, the CRPS-0640 list stops loading); a
// schema default that adds `width: by-layout` to every legacy obligation (the decoded list no longer deep-equals
// its JSON, and the D27 corpus guard trips); `any` widened into a `where` word.
const asJson = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const withWords = (words: Record<string, unknown>) => {
  const base = obligation("DSB-9203:C1");
  const { viewport: _viewport, ...rest } = base.applicability;
  return { ...base, applicability: { ...rest, ...words } };
};
const listOf = (...obligations: unknown[]) => asJson({ ...obligationsFor([]), obligations });

describe("obligations-schema — the where, width and text-size words (ADR-0094:D32 / ADR-0094:D55 / ADR-0094:D65)", () => {
  test("ADR-0094:D65: the retrofit form `where: all` + `width: independent` decodes to a value deep-equal to its input", () => {
    const input = listOf(withWords({ where: "all", width: "independent" }));
    const res = decodeObligationList(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(input as never);
  });

  test("ADR-0094:D32 / ADR-0094:D55: every where × width × text_size combination decodes to a value deep-equal to its input", () => {
    for (const where of ["mobile", "desktop", "all", ["mobile", "desktop"], ["mobile"]])
      for (const width of ["independent", "by-layout", "by-width", undefined])
        for (const text_size of ["independent", "by-size", undefined]) {
          const words = { where, ...(width === undefined ? {} : { width }), ...(text_size === undefined ? {} : { text_size }) };
          const input = listOf(withWords(words));
          const res = decodeObligationList(input);
          expect({ words, ok: res.ok }).toEqual({ words, ok: true });
          if (res.ok) expect(res.value).toEqual(input as never);
        }
  });

  test("ADR-0094:D27: a legacy `viewport` obligation decodes with exactly its keys — no where/width/text_size added", () => {
    const legacy = obligation("DSB-9200:C5");
    const res = decodeObligationList(listOf(legacy));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.value.obligations[0]!.applicability).sort()).toEqual(Object.keys(legacy.applicability).sort());
    const retro = decodeObligationList(listOf(withWords({ where: "all", width: "independent" })));
    expect(retro.ok).toBe(true);
  });

  test("ADR-0094:D32: `viewport` beside `where`, and neither word, still DECODE (the load hook blocks them as it blocks an invalid list)", () => {
    for (const o of [withWords({ where: "all", width: "independent", viewport: "any" }), withWords({})]) expect(decodeObligationList(listOf(o)).ok).toBe(true);
  });

  test("ADR-0094:D32: a word outside the closed sets fails decode (`tablet`, `any` as a where word, `every`, `by-size` as a width word), while `all` decodes", () => {
    expect(decodeObligationList(listOf(withWords({ where: "all" }))).ok).toBe(true);
    for (const words of [{ where: "tablet" }, { where: "any" }, { where: "both" }, { where: "all", width: "every" }, { where: "all", width: "by-size" }, { where: "all", text_size: "by-width" }]) {
      expect({ words, ok: decodeObligationList(listOf(withWords(words))).ok }).toEqual({ words, ok: false });
    }
  });
});
