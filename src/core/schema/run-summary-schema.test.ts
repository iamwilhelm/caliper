// proves ADR-0092:D1 / ADR-0092:D6 (amended 2026-09-19) / ADR-0092:C-legacy-2 / SIS-1344:P-1.2.1 / SIS-1344:P-1.2.2 · R4 / R5 / R6 · 5.1
// The run summary is the ONLY file a run writes (R6): "which build, which document" is a property of the summary
// (R5), and the four cost figures ride in it (R4). It replaces `run-result.json` + `rows.json` + `report.md` +
// `dependencies.json`. Excess properties are rejected at decode so a `report`, `pass_rate`, or `manifest_refs`
// field cannot be smuggled back in (the archive model returning through the back door — C4).
// Plausible violators: a schema that makes `served`/`fixtures` optional (a run could then omit its binding and
// still decode — WORKER in a new coat); a `sha256` that accepts any string; costs without `page_loads`.
//
// NOTE test_writer (CRPS-0423): derived from spec-0423 §5.1 before the module existed. `inputs` carries the
// contract/binding/profile versions the reuse key (R15) reads: `binding_version` is the sha256 of the binding file
// bytes (bindings carry no version field), `contract_version` is the contract's own. Chosen module name:
// `core/schema/run-summary-schema.ts` exporting `RunSummarySchema`, `decodeRunSummary`, `type RunSummary`
// (the renamed `run-result-schema` per plan-0423 TP4). `run_diagnostics` and `reconciliation` are kept from the
// old RunResult (R7 preserves the blocked-run and producer-unavailable semantics the CLI tests pin).
import { describe, expect, test } from "bun:test";
import { decodeRunSummary } from "./run-summary-schema";

const SHA = (c: string) => c.repeat(64);
const COMMIT = "e".repeat(40);

function faithful(): Record<string, unknown> {
  return {
    head: { commit: COMMIT, dirty: false },
    inputs: { contract_version: "3", binding_version: "b".repeat(64), profile_version: "1", obligation_list_ref: "obligations-foundation.json" },
    served: { asset_identity: { js: "main-1a2b3c4d.js", css: "main-5e6f7a8b.css", source_commit: COMMIT, source_diff_sha256: SHA("0") } },
    fixtures: [{ id: "foundation-chips", files: [{ path: "rows.json", sha256: SHA("1") }, { path: "bodies/automerge:abc.md", sha256: SHA("2") }] }],
    captures: [
      { state_id: "default", viewport: { w: 375, h: 812 }, wall_ms: 812, screenshot: "screenshot-default-mobile.png", screenshot_sha256: SHA("3") },
      { state_id: "default", viewport: { w: 1280, h: 720 }, wall_ms: 400, screenshot: "screenshot-default-desktop.png", screenshot_sha256: SHA("4") },
    ],
    rows: [],
    matrix: { entries: [], healthy_not_passing: [], build_identities: [], fixture_hashes_by_class: { healthy: [], "induced-fault": [], unverified: [] }, inconsistent: [] },
    run_diagnostics: [],
    reconciliation: { obligations_in: 0, rows_out: 0, missing: [], unlisted: [] },
    costs: { captures: 2, wall_ms: 1300, files: 3, bytes: 20480, page_loads: { state_matrix: 1, transition_resets: 0 } },
    budget: { capture_ms: 3000, run_ms: 15000, ok: true },
  };
}

const without = (o: Record<string, unknown>, key: string) => {
  const c = { ...o };
  delete c[key];
  return c;
};

describe("run-summary-schema — the 5.1 shape decodes and carries build + document identity (R5)", () => {
  test("the faithful summary decodes with served asset identity, fixture file hashes, per-capture wall time and screenshot hash, costs, and budget", () => {
    const res = decodeRunSummary(faithful());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.served.asset_identity).toEqual({ js: "main-1a2b3c4d.js", css: "main-5e6f7a8b.css", source_commit: COMMIT, source_diff_sha256: SHA("0") });
    expect(res.value.fixtures[0]?.files.map((f) => f.sha256)).toEqual([SHA("1"), SHA("2")]);
    expect(res.value.captures.map((c) => c.wall_ms)).toEqual([812, 400]);
    expect(res.value.costs).toEqual({ captures: 2, wall_ms: 1300, files: 3, bytes: 20480, page_loads: { state_matrix: 1, transition_resets: 0 } });
    expect(res.value.budget).toEqual({ capture_ms: 3000, run_ms: 15000, ok: true });
    expect(res.value.head).toEqual({ commit: COMMIT, dirty: false });
  });

  test("a capture shot at an expanded height records that geometry as `capture_viewport`; a plain capture carries none", () => {
    const expanded = { ...(faithful().captures as Record<string, unknown>[])[0]!, capture_viewport: { w: 375, h: 1460 } };
    const res = decodeRunSummary({ ...faithful(), captures: [expanded, (faithful().captures as Record<string, unknown>[])[1]!] });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.captures[0]!.capture_viewport).toEqual({ w: 375, h: 1460 });
      expect(res.value.captures[1]!.capture_viewport).toBeUndefined();
    }
  });

  test("absent budgets decode as null (the calibration pack passes none) with ok: true", () => {
    const res = decodeRunSummary({ ...faithful(), budget: { capture_ms: null, run_ms: null, ok: true } });
    expect(res.ok).toBe(true);
  });

  test.each(["head", "inputs", "served", "fixtures", "captures", "rows", "matrix", "costs", "budget"])("a summary missing `%s` does not decode — identity and cost are never optional", (key) => {
    expect(decodeRunSummary(without(faithful(), key)).ok).toBe(false);
  });

  test.each([
    ["a fixture file sha256 that is not 64 hex", { fixtures: [{ id: "f", files: [{ path: "rows.json", sha256: "abc" }] }] }],
    ["a screenshot sha256 that is not 64 hex", { captures: [{ ...(faithful().captures as Record<string, unknown>[])[0]!, screenshot_sha256: "unknown" }] }],
    ["a head commit that is not 40 hex", { head: { commit: "HEAD", dirty: false } }],
    ["costs without page_loads", { costs: { captures: 2, wall_ms: 1300, files: 3, bytes: 20480 } }],
    ["a negative wall_ms", { captures: [{ ...(faithful().captures as Record<string, unknown>[])[0]!, wall_ms: -1 }] }],
  ])("%s does not decode", (_label, patch) => {
    expect(decodeRunSummary({ ...faithful(), ...patch }).ok).toBe(false);
  });

  test.each(["report", "pass_rate", "manifest_refs", "run_dir", "dependency_declaration_ref"])("an excess `%s` property is rejected — the archive fields cannot return through the decoder (C4)", (key) => {
    expect(decodeRunSummary({ ...faithful(), [key]: "x" }).ok).toBe(false);
  });
});

describe("SIS-1407 — capture_kind + scroll_reset (additive-optional, the established pattern)", () => {
  test("a summary carrying capture_kind and scroll_reset decodes", () => {
    const s = faithful() as Record<string, unknown>;
    const captures = [...(s.captures as Record<string, unknown>[])];
    captures[0] = { ...captures[0]!, capture_kind: "fullpage", scroll_reset: { attempts: 2, window_y: 0, dirty_containers: 0 } };
    const res = decodeRunSummary({ ...s, captures });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.captures[0]?.capture_kind).toBe("fullpage");
      expect(res.value.captures[0]?.scroll_reset).toEqual({ attempts: 2, window_y: 0, dirty_containers: 0 });
    }
  });

  test("an old-fixture summary WITHOUT the fields decodes unchanged (absent on an older collector)", () => {
    const s = faithful() as Record<string, unknown>;
    const res = decodeRunSummary(s);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.captures[0]?.capture_kind).toBeUndefined();
      expect(res.value.captures[0]?.scroll_reset).toBeUndefined();
    }
  });

  test("an unknown capture_kind is rejected", () => {
    const s = faithful() as Record<string, unknown>;
    const captures = [...(s.captures as Record<string, unknown>[])];
    captures[0] = { ...captures[0]!, capture_kind: "panorama" };
    expect(decodeRunSummary({ ...s, captures }).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1816
// proves ADR-0094:D37 (the report groups rows under the rule that failed them) / ADR-0092:D1 (the grouping is a field
//        of the one summary, never a second file) / ADR-0094:D54 (a capture is identified by its state, viewport and
//        text size; its record carries the size) / ADR-0094:D27 (both fields optional) · plan-0649 U6 / U7 / KTD10 / KTD12
// Plausible violators: grouping written to a separate report file; a capture record with no size (two captures at one
// width and two sizes become indistinguishable); required fields (every stored summary stops decoding).
describe("run-summary-schema — failures grouped by rule, and captures at a text size (SIS-1816)", () => {
  const failures_by_rule = [
    { rule_id: "palette-law", rows: [
      { source_obligation_id: "DSB-9202:C53", verifier_kind: "measure", state: "default", viewport: "mobile" },
      { source_obligation_id: "DSB-9202:C58", verifier_kind: "measure", state: "default", viewport: "mobile" },
    ] },
  ];

  test("ADR-0094:D37: a summary carrying failures_by_rule decodes with the grouping intact", () => {
    const res = decodeRunSummary({ ...faithful(), failures_by_rule });
    expect(res.ok).toBe(true);
    if (res.ok) expect((res.value as unknown as { failures_by_rule?: unknown }).failures_by_rule).toEqual(failures_by_rule);
  });

  test("ADR-0094:D54: a capture record may carry its text size; two captures at one width and two sizes both decode", () => {
    const captures = [
      { state_id: "default", viewport: { w: 1280, h: 720 }, wall_ms: 400, screenshot: "screenshot-default-desktop.png", screenshot_sha256: SHA("4") },
      { state_id: "default", viewport: { w: 1280, h: 720 }, text_size_px: 20, wall_ms: 410, screenshot: "screenshot-default-desktop-text20.png", screenshot_sha256: SHA("5") },
    ];
    const res = decodeRunSummary({ ...faithful(), captures });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.captures).toEqual(captures as never);
  });

  test("ADR-0094:D54: a collection failure may name the text size it failed at", () => {
    const res = decodeRunSummary({ ...faithful(), collection_failures: [{ state_id: "default", text_size_px: 20, reason: "capability-unsupported", detail: "text size 20 did not confirm" }] });
    expect(res.ok).toBe(true);
  });

  test("ADR-0094:D27: a summary with neither field still decodes", () => {
    expect(decodeRunSummary(faithful()).ok).toBe(true);
  });
});

// proves ADR-0092:D17 (a run's summary counts each of the three load kinds apart: `state_matrix`, `transition_resets`,
//        `step_resets`) / ADR-0094:D27 (a summary written before the step reset existed still decodes) · plan-0651 KTD17
// Plausible violators: a decoder that strips an unknown `step_resets` (the round trip loses it); one that makes it
// required (every stored summary stops decoding); one that accepts a negative or fractional count.
describe("run-summary-schema — ADR-0092:D17: page_loads carries step_resets beside the other two", () => {
  const withLoads = (page_loads: Record<string, unknown>) => {
    const f = faithful();
    return { ...f, costs: { ...(f.costs as Record<string, unknown>), page_loads } };
  };

  test("ADR-0092:D17: a summary with step_resets decodes and keeps the count", () => {
    const res = decodeRunSummary(withLoads({ state_matrix: 1, transition_resets: 2, step_resets: 3 }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.costs.page_loads).toEqual({ state_matrix: 1, transition_resets: 2, step_resets: 3 } as never);
  });

  test("ADR-0094:D27: a summary written before step_resets existed still decodes (the field is optional on read)", () => {
    const res = decodeRunSummary(withLoads({ state_matrix: 1, transition_resets: 0 }));
    expect(res.ok).toBe(true);
  });

  test("ADR-0092:D17: a negative or fractional step_resets does not decode (it is a count of loads), while 0 does", () => {
    expect(decodeRunSummary(withLoads({ state_matrix: 1, transition_resets: 0, step_resets: 0 })).ok).toBe(true);
    expect(decodeRunSummary(withLoads({ state_matrix: 1, transition_resets: 0, step_resets: -1 })).ok).toBe(false);
    expect(decodeRunSummary(withLoads({ state_matrix: 1, transition_resets: 0, step_resets: 0.5 })).ok).toBe(false);
  });
});
