// proves ADR-0094:D75 (a rule of any form carries `for_each`: judged once per scope element over only what that
//        element contains in the composed tree; a subject's cardinality applies inside each scope element; a nested
//        scope is subject-ambiguous; any failing element fails the instance, else any unverified one leaves it
//        unverified; a failure names the element by its key; D61's `elements` count for the scope) /
//        ADR-0094:D76 (the scope `count`, checked in every capture; another non-zero number fails naming both; zero
//        keeps D61's reason) / ADR-0094:D28 (a conditional count; a set of zero is subject-missing) /
//        ADR-0094:D29 (the dropped-width false pass: a wrong count at one of three widths fails) / ADR-0094:D5 (no
//        aggregation turns a gap into a pass) / ADR-0094:D83 (a transition form pairs scope elements by key, else by
//        position) / ADR-0094:D27 (a rule without `for_each` gives today's rows) · plan-0650 U3 / KTD5 / KTD6 / KTD7 /
//        KTD10 (FOR_EACH_FORM's refusals)
// Every rule here is an existing form (numeric-range, stable-geometry) carrying `for_each`: the operators do not
// change (ADR-0094:PA-19's ruling), so a scope that works only for the line form fails these.
// Plausible violators: judging the whole capture once (the name outside every row is seen, and a `one` subject reads
// four elements); first-element-wins aggregation (row 1 passes, row 2's failure is lost); a count checked in the
// first capture only (the 375 capture's two rows pass); zero scope elements read as a vacuous pass; a snapshot with
// no membership read as "every element is in every row"; a transition paired by position under a keyed scope.
//
// NOTE test_writer (SIS-1817): the wire shapes (`for_each`, `scopes`, `key`) are the NOTE block in test-support.ts.
import { describe, expect, test } from "bun:test";
import { CoordinateFrame, InstanceState, OperatorId, OperatorVersion, UnverifiedReason } from "../enums";
import { RectField } from "../operators/stable-geometry";
import type { Snapshot, TransitionCapture } from "../schema/snapshot-schema";
import {
  confirmAdvanced,
  diagnosticsCoded,
  FAITHFUL_PARTS,
  forEachRule,
  judgeScoped,
  rowOfScoped,
  sayingOf,
  scopeBinding,
  scopedSnapshot,
  threeRows,
  verdictOfScoped,
} from "../test-support";

const short = { parts: { name: { ...FAITHFUL_PARTS.name, height: 10 } } };

describe("for_each — a rule sees only what its scope element contains (ADR-0094:D75)", () => {
  test("ADR-0094:D75: three faithful rows pass a per-row `one` rule, while a short name outside every row is seen by no row", () => {
    const snap = scopedSnapshot(threeRows(), { outside: { name: [{ x: 16, width: 50, height: 5 }] } });
    expect(verdictOfScoped(rowOfScoped(judgeScoped([forEachRule()], { snapshots: [snap] }), "S:C1"))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D27 control: the same rule without `for_each` sees all four names and is subject-ambiguous under `one` (the scope is what narrows it)", () => {
    const { for_each: _f, ...unscoped } = forEachRule();
    const snap = scopedSnapshot(threeRows(), { outside: { name: [{ x: 16, width: 50, height: 5 }] } });
    expect(verdictOfScoped(rowOfScoped(judgeScoped([unscoped], { snapshots: [snap] }), "S:C1"))).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("ADR-0094:D75: a subject's cardinality applies inside each row — two names in row 2 make that row subject-ambiguous, rows 1 and 3 pass, the instance is unverified", () => {
    const rows = threeRows({ 1: { parts: { name: [FAITHFUL_PARTS.name, { ...FAITHFUL_PARTS.name, x: 150 }] } } });
    expect(verdictOfScoped(rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(rows)] }), "S:C1"))).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("ADR-0094:D75 / ADR-0094:D5: one failing row fails the instance even beside an ambiguous row (fail dominates unverified)", () => {
    const rows = threeRows({ 0: short, 1: { parts: { name: [FAITHFUL_PARTS.name, { ...FAITHFUL_PARTS.name, x: 150 }] } } });
    expect(rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(rows)] }), "S:C1").state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D75: the failure names the failing row by its key — k2 only; the negative control moves the defect to k3 and the name follows", () => {
    const at2 = rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(threeRows({ 1: short }))] }), "S:C1");
    expect(at2.state).toBe(InstanceState.Fail);
    expect([sayingOf(at2).includes("k2"), sayingOf(at2).includes("k1"), sayingOf(at2).includes("k3")]).toEqual([true, false, false]);
    const at3 = rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(threeRows({ 2: short }))] }), "S:C1");
    expect([sayingOf(at3).includes("k3"), sayingOf(at3).includes("k2")]).toEqual([true, false]);
  });

  test("ADR-0094:D75: every failing row is named, not only the first (rows k1 and k3 both fail)", () => {
    const both = rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(threeRows({ 0: short, 2: short }))] }), "S:C1");
    expect(both.state).toBe(InstanceState.Fail);
    expect([sayingOf(both).includes("k1"), sayingOf(both).includes("k3"), sayingOf(both).includes("k2")]).toEqual([true, true, false]);
  });

  test("ADR-0094:D75: a row containing another row of its own scope makes the capture subject-ambiguous (nested scopes are not ruled), never a pass", () => {
    const rows = threeRows({ 1: { own_scopes: [0, 1] } });
    expect(verdictOfScoped(rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(rows)] }), "S:C1"))).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("ADR-0094:D5 / KTD4: a snapshot that recorded no membership for the scope is subject-missing, never a pass", () => {
    expect(verdictOfScoped(rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot(threeRows(), { scopes: false })] }), "S:C1"))).toBe(UnverifiedReason.SubjectMissing);
  });
});

describe("for_each — the scope count, per capture (ADR-0094:D76 / ADR-0094:D28 / ADR-0094:D29)", () => {
  test("ADR-0094:D76: a capture with 3 rows where the rule names `count: 7` fails, and the failure names both numbers", () => {
    const row = rowOfScoped(judgeScoped([forEachRule({ for_each: { subject: "row", count: 7 } })]), "S:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toMatch(/\b7\b/);
    expect(sayingOf(row)).toMatch(/\b3\b/);
  });

  test("ADR-0094:D76: a count below the rows found fails too (count 2, three rows): every row passing its own rule does not save it", () => {
    expect(rowOfScoped(judgeScoped([forEachRule({ for_each: { subject: "row", count: 2 } })]), "S:C1").state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D28 / ADR-0094:D61: a capture with no row keeps D61's reason — subject-missing, never a vacuous pass", () => {
    expect(verdictOfScoped(rowOfScoped(judgeScoped([forEachRule()], { snapshots: [scopedSnapshot([])] }), "S:C1"))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D29 (the dropped width): a count wrong only at 375 of three mobile widths fails the instance", () => {
    const snaps = [
      scopedSnapshot(threeRows(), { viewport: { w: 320, h: 812 } }),
      scopedSnapshot(threeRows().slice(0, 2), { viewport: { w: 375, h: 812 } }),
      scopedSnapshot(threeRows(), { viewport: { w: 767, h: 812 } }),
    ];
    expect(rowOfScoped(judgeScoped([forEachRule()], { snapshots: snaps }), "S:C1").state).toBe(InstanceState.Fail);
    const allRight = snaps.map((_, i) => scopedSnapshot(threeRows(), { viewport: { w: [320, 375, 767][i]!, h: 812 } }));
    expect(rowOfScoped(judgeScoped([forEachRule()], { snapshots: allRight }), "S:C1").state).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D75 / ADR-0094:D61: the row's counts report the scope subject's elements as the rows judged (3)", () => {
    const row = rowOfScoped(judgeScoped([forEachRule()]), "S:C1");
    const counts = (row as unknown as { readonly counts?: readonly { readonly elements: Readonly<Record<string, number>> }[] }).counts ?? [];
    expect(counts.map((c) => c.elements["row"])).toEqual([3]);
  });
});

describe("for_each — refused per rule at load, through the one hook (ADR-0094:D76 / plan-0650 KTD10)", () => {
  const sibling = forEachRule({ rule_id: "sibling", source_obligation_id: "S:C2" });
  const cases: readonly [string, Record<string, unknown>][] = [
    ["a missing count", forEachRule({ for_each: { subject: "row" } })],
    ["count 0", forEachRule({ for_each: { subject: "row", count: 0 } })],
    ["a fractional count (1.5)", forEachRule({ for_each: { subject: "row", count: 1.5 } })],
    ["a scope subject the binding does not declare", forEachRule({ for_each: { subject: "ghost-row", count: 3 } })],
    ["the scope subject also listed in `subjects`", forEachRule({ subjects: [{ semantic_id: "name", cardinality: { kind: "one" } }, { semantic_id: "row", cardinality: { kind: "one" } }] })],
  ];
  for (const [what, rule] of cases) {
    test(`${what}: that rule's row is contract-invalid naming the rule, and a sibling rule is still judged (pass)`, () => {
      const j = judgeScoped([rule, sibling]);
      const row = rowOfScoped(j, "S:C1");
      expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
      expect(sayingOf(row)).toContain("name-tall");
      expect(j.refusals.some((r) => "rule_id" in r && r.rule_id === "name-tall")).toBe(true);
      expect(verdictOfScoped(rowOfScoped(j, "S:C2"))).toBe(InstanceState.Pass);
    });
  }
});

describe("for_each — scoped and unscoped rules are not conflicting expectations (plan-0650 KTD5)", () => {
  test("a scoped and an unscoped numeric-range rule on `name` with different floors are each judged, neither conflicting-expectations", () => {
    const { for_each: _f, ...unscoped } = forEachRule({ rule_id: "name-any", source_obligation_id: "S:C2", subjects: [{ semantic_id: "name", cardinality: { kind: "at-least-one" } }] }, 10);
    const j = judgeScoped([forEachRule(), unscoped]);
    for (const id of ["S:C1", "S:C2"]) expect(verdictOfScoped(rowOfScoped(j, id))).not.toBe(UnverifiedReason.ConflictingExpectations);
    expect(verdictOfScoped(rowOfScoped(j, "S:C1"))).toBe(InstanceState.Pass);
  });
});

// ------------------------------------------------------------- ADR-0094:D83 transition pairing
// NOTE the before and after captures hold the same rows; the after capture lists them in another document order.
// Each key's `name` keeps its geometry, so pairing by key holds and pairing by position moves every name.
function transitionOf(before: Snapshot, after: Snapshot): TransitionCapture {
  return { action_id: "advance", before, after, after_confirmation: { confirmation: confirmAdvanced, observed: "advanced" } };
}
const stableRule = (overrides: Record<string, unknown> = {}) => ({
  rule_id: "names-stable",
  source_obligation_id: "T:C1",
  source_revision: "sample-v1",
  operator: { id: OperatorId.StableGeometry, version: OperatorVersion.V1 },
  applicability: { fixture_id: "stable", transition: { from: "default", action_id: "advance", to: "advanced" }, viewport: "mobile", consumer: "calibration" },
  subjects: [{ semantic_id: "name", cardinality: { kind: "one" } }],
  for_each: { subject: "row", count: 3 },
  expected: { stable_fields: [RectField.Y, RectField.Height], unit: "css-px", tolerance: 0, coordinate_frame: CoordinateFrame.Viewport },
  capability_required: "layout-box",
  verifier_kind: "measure",
  ...overrides,
});
/** Rows in the given key order; each key's name sits at that key's own top (k1 at 106, k2 at 146, k3 at 186). */
function keyedOrder(keys: readonly (string | undefined)[], state_id: string, ids: string): Snapshot {
  const top = (k: string | undefined) => 106 + 40 * (k === undefined ? 0 : Number(k.slice(1)) - 1);
  return scopedSnapshot(keys.map((k) => ({ ...(k === undefined ? {} : { key: k }), parts: { name: { ...FAITHFUL_PARTS.name, y: top(k) } } })), { state_id, fixture_id: "stable", snapshot_id: `s-${ids.repeat(63).slice(0, 62)}` });
}
const keyedBinding = () => scopeBinding({ key: { table: "messages", field: ["call_id"] } });
const unkeyedBinding = () => scopeBinding();

describe("for_each on a transition form — scope elements are paired (ADR-0094:D83, relies on ADR-0094:PA-23)", () => {
  test("ADR-0094:D83: keyed rows reordered by the action are paired by key — each name holds its geometry — and the rule passes", () => {
    const cap = transitionOf(keyedOrder(["k1", "k2", "k3"], "default", "b"), keyedOrder(["k3", "k1", "k2"], "advanced", "c"));
    expect(rowOfScoped(judgeScoped([stableRule()], { transitions: [cap], binding: keyedBinding(), snapshots: [] }), "T:C1").state).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D83 control: an unkeyed scope pairs by document position, so the same reorder moves every paired name and fails", () => {
    const strip = (s: Snapshot): Snapshot => ({ ...s, subjects: s.subjects.map((sub) => ({ ...sub, elements: sub.elements.map((e) => ({ ...e, attributes: {} })) })) });
    const cap = transitionOf(strip(keyedOrder(["k1", "k2", "k3"], "default", "b")), strip(keyedOrder(["k3", "k1", "k2"], "advanced", "c")));
    expect(rowOfScoped(judgeScoped([stableRule()], { transitions: [cap], binding: unkeyedBinding(), snapshots: [] }), "T:C1").state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D83: a key present before and absent after (k3 → k9) leaves that pair subject-missing; nothing fails, so the instance is unverified", () => {
    const cap = transitionOf(keyedOrder(["k1", "k2", "k3"], "default", "b"), keyedOrder(["k1", "k2", "k9"], "advanced", "c"));
    const row = rowOfScoped(judgeScoped([stableRule()], { transitions: [cap], binding: keyedBinding(), snapshots: [] }), "T:C1");
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D83: a key two rows of the after capture share leaves that pair subject-ambiguous", () => {
    const cap = transitionOf(keyedOrder(["k1", "k2", "k3"], "default", "b"), keyedOrder(["k1", "k2", "k2"], "advanced", "c"));
    const row = rowOfScoped(judgeScoped([stableRule()], { transitions: [cap], binding: keyedBinding(), snapshots: [] }), "T:C1");
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.SubjectAmbiguous);
    expect(diagnosticsCoded(judgeScoped([stableRule()], { transitions: [cap], binding: keyedBinding(), snapshots: [] }), "key:shared-by-elements").length).toBeGreaterThan(0);
  });

  test("ADR-0094:D83 / ADR-0094:D76: the count is checked in both captures — two rows after the action fail the rule", () => {
    const cap = transitionOf(keyedOrder(["k1", "k2", "k3"], "default", "b"), keyedOrder(["k1", "k2"], "advanced", "c"));
    expect(rowOfScoped(judgeScoped([stableRule()], { transitions: [cap], binding: keyedBinding(), snapshots: [] }), "T:C1").state).toBe(InstanceState.Fail);
  });
});

// ================================================================ SIS-1820 review finding i-3nnr
// proves ADR-0094:D75 (a rule of ANY form may carry `for_each`) / ADR-0094:D73 (`same-as` pairs elements "in
//        document order, or by key where the scope is keyed") / ADR-0094:D83 (unpaired key → subject-missing) ·
//        TR-16f0d23a44f645979e5b7ee32d6c3d2f
// Plausible violators: refusing `for_each` on a same-as capture as `invalid` (the shipped behavior); pairing keyed
// rows by position, so a reorder between the states fails every row; a changed row named by position, not by key.
// NOTE test_writer (SIS-1820): the rows' `name` elements carry a rendered text (same-as reads `rendered_text`, D73);
// each key's name sits at that key's own top in both states (`keyedOrder`), so only the pairing decides the outcome.
const withRendered = (s: Snapshot, changed: Readonly<Record<string, string>> = {}): Snapshot => {
  const rows = s.subjects.find((sub) => sub.semantic_id === "row")?.elements ?? [];
  return {
    ...s,
    subjects: s.subjects.map((sub) => ({
      ...sub,
      elements: sub.elements.map((e) => {
        const scopeIndex = (e as unknown as { readonly scopes?: Readonly<Record<string, readonly number[]>> }).scopes?.["row"]?.[0];
        const key = scopeIndex === undefined ? undefined : (rows[scopeIndex] as unknown as { readonly attributes?: Readonly<Record<string, string>> }).attributes?.["data-design-key"];
        const text = sub.semantic_id === "name" && key !== undefined && changed[key] !== undefined ? changed[key]! : e.text.text_content;
        return { ...e, text: { ...e.text, text_content: text, rendered_text: text } };
      }),
    })),
  };
};
const sameAsEachRule = () => ({
  rule_id: "names-same-as-advanced",
  source_obligation_id: "T:C1",
  source_revision: "sample-v1",
  operator: { id: "same-as", version: OperatorVersion.V1 },
  applicability: { fixture_id: "stable", state: "default", viewport: "mobile", consumer: "calibration" },
  subjects: [{ semantic_id: "name", cardinality: { kind: "one" } }],
  for_each: { subject: "row", count: 3 },
  expected: { same_as: { state: "advanced" }, coordinate_frame: CoordinateFrame.Viewport, tolerance: 0 },
  capability_required: "layout-box",
  verifier_kind: "measure",
});
const sameAsEach = (before: Snapshot, after: Snapshot, binding = keyedBinding()) => rowOfScoped(judgeScoped([sameAsEachRule()], { snapshots: [before, after], binding }), "T:C1");
const stripKeys = (s: Snapshot): Snapshot => ({ ...s, subjects: s.subjects.map((sub) => ({ ...sub, elements: sub.elements.map((e) => ({ ...e, attributes: {} })) })) });

describe("for_each on a same-as rule — scope elements are paired across the two states (ADR-0094:D75 / ADR-0094:D73)", () => {
  test("ADR-0094:D75 / ADR-0094:D73: keyed rows reordered between the two states, each row the same, pass (paired by key, never refused invalid)", () => {
    const row = sameAsEach(withRendered(keyedOrder(["k1", "k2", "k3"], "default", "b")), withRendered(keyedOrder(["k3", "k1", "k2"], "advanced", "c")));
    expect(verdictOfScoped(row)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D73: a keyed row whose name text changed in the other state fails, naming that row by its key (k2 only)", () => {
    const row = sameAsEach(withRendered(keyedOrder(["k1", "k2", "k3"], "default", "b")), withRendered(keyedOrder(["k3", "k1", "k2"], "advanced", "c"), { k2: "src/changed.ts" }));
    expect(row.state).toBe(InstanceState.Fail);
    expect([sayingOf(row).includes("k2"), sayingOf(row).includes("k1"), sayingOf(row).includes("k3")]).toEqual([true, false, false]);
  });

  test("ADR-0094:D73 / ADR-0094:D83: a key present in one state and absent from the other (k3 → k9) leaves that pair subject-missing; nothing fails, so the instance is unverified", () => {
    const row = sameAsEach(withRendered(keyedOrder(["k1", "k2", "k3"], "default", "b")), withRendered(keyedOrder(["k1", "k2", "k9"], "advanced", "c")));
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D73: an unkeyed scope pairs by document position — the same order passes, and the reorder moves every paired name and fails", () => {
    const before = withRendered(stripKeys(keyedOrder(["k1", "k2", "k3"], "default", "b")));
    expect(verdictOfScoped(sameAsEach(before, withRendered(stripKeys(keyedOrder(["k1", "k2", "k3"], "advanced", "c"))), unkeyedBinding()))).toBe(InstanceState.Pass);
    expect(sameAsEach(before, withRendered(stripKeys(keyedOrder(["k3", "k1", "k2"], "advanced", "c"))), unkeyedBinding()).state).toBe(InstanceState.Fail);
  });
});
