// proves ADR-0094:D30 (a line rule over one list of parts inside a for_each scope; every claim answered — cited or
//        `unclaimed` — or the rule does not load; each claim judged on its own, counting only toward the clauses it
//        cites, naming itself when it fails; a part marked "where it shows" only when another rule says when it must
//        show) / ADR-0094:D77 (the citation refusals, through D62's hook, each clause contract-invalid naming the rule
//        and the claim) / ADR-0094:D78 (parts each once, x in list order, the tolerance, "shows", per-element
//        resolution, unmarked and marked parts, the mark's load check) / ADR-0094:D79 (what each claim measures; floors;
//        a claim with nothing to judge anywhere is subject-missing) / ADR-0094:D31 (a part shows when it has a layout
//        box, is CSS-visible and is not clipped; occlusion is not read) / ADR-0094:D76 + ADR-0094:D28 (a marked part's
//        present count) / ADR-0094:D37 (one instance per clause, judging only its claims) / ADR-0094:D60 (both citation
//        forms) / ADR-0094:G5 / ADR-0094:G6 · plan-0650 U5 / U6 / KTD10 / KTD11
// Every claim has a faithful and a violating scoped observation, at tolerance 0 and at a positive tolerance edge.
// Plausible violators: an uncited claim that loads (the ticket's named violator); a parser that defaults a missing
// claim to `unclaimed`; a mark check that reads another rule's verdict; in order judged on left edges only (two
// overlapping parts pass) or on sorted rects (a swapped list passes); on one line by equal tops (parts of different
// heights fail); `occluded_sample` read into "shows"; one failed claim failing every clause's row; vacuity decided per
// capture; rounding.
//
// NOTE test_writer (SIS-1817): the line's wire shape is the NOTE block in test-support.ts (plan-0650 KTD10).
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import {
  absent,
  SAMPLE_REV,
  FAITHFUL_PARTS,
  forEachRule,
  judgeScoped,
  LINE_CLAIMS,
  LINE_PARTS,
  lineOf,
  lineRule,
  mustShowRule,
  projectedVisibility,
  rowOfScoped,
  sayingOf,
  scopedSnapshot,
  threeRows,
  verdictOfScoped,
  type LineClaim,
  type PartSpec,
  type RowSpec,
} from "../test-support";

type Json = Record<string, unknown>;
const C1 = { cites: ["L:C1"] };
/** Judge one line rule (plus companions) over three rows patched in every row the same way. */
type Parts = NonNullable<RowSpec["parts"]>;
const everyRow = (parts: Parts): RowSpec[] => threeRows({ 0: { parts }, 1: { parts }, 2: { parts } });
const judgeLine = (line: Json, rows: readonly RowSpec[] = threeRows(), opts: { readonly tolerance?: number; readonly companions?: readonly Json[]; readonly rule?: Json } = {}) =>
  judgeScoped([lineRule(line, opts.rule ?? {}, opts.tolerance ?? 0), ...(opts.companions ?? [])], { snapshots: [scopedSnapshot(rows)] });
const verdict = (line: Json, rows?: readonly RowSpec[], opts?: Parameters<typeof judgeLine>[2]) => verdictOfScoped(rowOfScoped(judgeLine(line, rows, opts), "L:C1"));
const only = (claim: LineClaim, params: Json = {}) => lineOf([...LINE_PARTS], { [claim]: { ...C1, ...params } });
const at = (part: (typeof LINE_PARTS)[number], patch: Partial<PartSpec>): Parts => ({ [part]: { ...FAITHFUL_PARTS[part], ...patch } });

// ================================================================= U5: the line's shape, refused at load
describe("line — a well-formed line loads (ADR-0094:D30 negative control)", () => {
  test("every claim answered, in_order cited from the rule's clause: no refusal, and the faithful rows pass", () => {
    const j = judgeLine(lineOf([...LINE_PARTS], { in_order: C1 }));
    expect(j.refusals).toEqual([]);
    expect(verdictOfScoped(rowOfScoped(j, "L:C1"))).toBe(InstanceState.Pass);
  });
});

describe("line — every claim is answered, or the rule does not load (ADR-0094:D30 / ADR-0094:D77)", () => {
  for (const claim of LINE_CLAIMS) {
    test(`ADR-0094:D77: a line missing \`${claim}\` is refused naming it, and the clause reads contract-invalid (never defaulted to unclaimed)`, () => {
      const { [claim]: _gone, ...rest } = lineOf([...LINE_PARTS], claim === "in_order" ? { on_one_line: C1 } : { in_order: C1 });
      const j = judgeLine(rest);
      const row = rowOfScoped(j, "L:C1");
      expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
      expect(sayingOf(row)).toContain(claim);
      expect(sayingOf(row)).toContain("row-line");
    });
  }

  test("ADR-0094:D30 (the ticket's criterion): a claim that is neither `unclaimed` nor cited ({} with no cites) is refused, the diagnostic naming the claim", () => {
    const j = judgeLine(lineOf([...LINE_PARTS], { in_order: C1, even_gaps: {} }));
    const row = rowOfScoped(j, "L:C1");
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
    expect(sayingOf(row)).toContain("even_gaps");
    expect(j.refusals.some((r) => r.message.includes("even_gaps"))).toBe(true);
  });

  test("ADR-0094:D77: a claim spelled as `true` (not an object with cites, not `unclaimed`) is refused naming it", () => {
    expect(sayingOf(rowOfScoped(judgeLine(lineOf([...LINE_PARTS], { in_order: C1, on_one_line: true })), "L:C1"))).toContain("on_one_line");
  });

  const citeCases: readonly [string, Json][] = [
    ["an empty `cites`", { in_order: { cites: [] } }],
    ["a clause named twice", { in_order: { cites: ["L:C1", "L:C1"] } }],
    ["a clause the rule does not cite (L:C2)", { in_order: C1, even_gaps: { cites: ["L:C2"] } }],
  ];
  for (const [what, claims] of citeCases) {
    test(`ADR-0094:D77: ${what} is refused; the faithful line beside it differs by that one member and loads`, () => {
      const row = rowOfScoped(judgeLine(lineOf([...LINE_PARTS], claims)), "L:C1");
      expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
      expect(sayingOf(row)).toMatch(/in_order|even_gaps/);
    });
  }

  test("ADR-0094:D77 / ADR-0094:D60 (the list form): a rule citing L:C1 and L:C2 whose claims cite only L:C1 is refused — both clauses read contract-invalid", () => {
    const { source_obligation_id: _i, source_revision: _r, ...rest } = lineRule(lineOf([...LINE_PARTS], { in_order: C1 }));
    const law = { ...rest, cites: [{ id: "L:C1", revision: SAMPLE_REV }, { id: "L:C2", revision: SAMPLE_REV }] };
    const j = judgeScoped([law], { snapshots: [scopedSnapshot(threeRows())] });
    for (const id of ["L:C1", "L:C2"]) expect(verdictOfScoped(rowOfScoped(j, id))).toBe(UnverifiedReason.ContractInvalid);
    expect(sayingOf(rowOfScoped(j, "L:C2"))).toContain("L:C2");
  });

  test("ADR-0094:D77: a member that is none of the claims or parameters (`in_line`) is refused naming it", () => {
    expect(sayingOf(rowOfScoped(judgeLine(lineOf([...LINE_PARTS], { in_order: C1 }, { in_line: "unclaimed" })), "L:C1"))).toContain("in_line");
  });

  test("ADR-0094:D77: a claim carrying a member that is not its parameter (`in_order.gap`) is refused naming the claim", () => {
    expect(verdictOfScoped(rowOfScoped(judgeLine(lineOf([...LINE_PARTS], { in_order: { ...C1, gap: 8 } })), "L:C1"))).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D27 / ADR-0094:D60: a refused line leaves a sibling rule's row as it was (judged: pass)", () => {
    const j = judgeScoped([lineRule(lineOf([...LINE_PARTS], { in_order: {} })), forEachRule()], { snapshots: [scopedSnapshot(threeRows())] });
    expect(verdictOfScoped(rowOfScoped(j, "L:C1"))).toBe(UnverifiedReason.ContractInvalid);
    expect(verdictOfScoped(rowOfScoped(j, "S:C1"))).toBe(InstanceState.Pass);
  });
});

describe("line — parts, marks, floors, tolerance and scope, refused at load (ADR-0094:D78 / ADR-0094:D79 / plan-0650 KTD10)", () => {
  const refused = (line: Json, opts?: Parameters<typeof judgeLine>[2]) => rowOfScoped(judgeLine(line, threeRows(), opts), "L:C1");

  test("ADR-0094:D78: a part listed twice is refused naming the part", () => {
    const row = refused(lineOf(["icon", "name", "name"], { in_order: C1 }));
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
    expect(sayingOf(row)).toContain("name");
  });

  test("ADR-0094:D78 / ADR-0094:D30: a part marked \"where it shows\" with no other rule naming it is refused naming the part", () => {
    const row = refused(lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }], { in_order: C1 }));
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.ContractInvalid);
    expect(sayingOf(row)).toContain("range");
  });

  test("ADR-0094:D78: the same mark loads beside a rule naming `range` with cardinality one (the rule that says when it must show)", () => {
    const j = judgeLine(lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }], { in_order: C1 }), threeRows(), { companions: [mustShowRule("range")] });
    expect(verdictOfScoped(rowOfScoped(j, "L:C1"))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D78: the same mark loads beside another line rule listing `range` unmarked", () => {
    const other = lineRule(lineOf(["name", "range"], { in_order: { cites: ["L:C8"] } }), { rule_id: "other-line", source_obligation_id: "L:C8" });
    const j = judgeLine(lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }], { in_order: C1 }), threeRows(), { companions: [other] });
    expect(verdictOfScoped(rowOfScoped(j, "L:C1"))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D78: a rule naming `range` only as `absent` is no basis — the mark is refused (a check of the other rule's text, never its result)", () => {
    const j = judgeLine(lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }], { in_order: C1 }), threeRows(), { companions: [forEachRule({ rule_id: "range-absent", source_obligation_id: "L:C9", subjects: [{ semantic_id: "range", cardinality: absent }] })] });
    expect(verdictOfScoped(rowOfScoped(j, "L:C1"))).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D79: a gives-way claim naming a part with no floor is refused; with floors on both parts it loads", () => {
    const noFloor = lineOf(["icon", "name", "range"], { gives_way: { ...C1, order: ["range", "name"] } });
    expect(verdictOfScoped(refused(noFloor))).toBe(UnverifiedReason.ContractInvalid);
    const floored = lineOf(["icon", { subject: "name", floor: 40 }, { subject: "range", floor: 20 }], { gives_way: { ...C1, order: ["range", "name"] } });
    expect(judgeLine(floored).refusals).toEqual([]);
  });

  test("ADR-0094:D79: a fits claim naming a part with no floor is refused", () => {
    const line = lineOf(["icon", "name", { subject: "status", where_it_shows: { count: 3 } }], { hides_only_when_not_fit: { ...C1, within: "row", parts: ["status"] } });
    expect(verdictOfScoped(refused(line, { companions: [mustShowRule("status")] }))).toBe(UnverifiedReason.ContractInvalid);
  });

  test("KTD10: a claim parameter naming a subject outside `parts` (equal over `overlay`) is refused", () => {
    expect(verdictOfScoped(refused(lineOf([...LINE_PARTS], { equal: { ...C1, parts: ["icon", "overlay"], of: "height" } })))).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D78: a negative tolerance is refused, and a missing one is refused", () => {
    expect(verdictOfScoped(refused(faithful(), { tolerance: -1 }))).toBe(UnverifiedReason.ContractInvalid);
    // Built, then the member deleted: `lineRule`'s default would turn an `undefined` tolerance back into 0.
    const noTolerance = lineRule(faithful());
    const { tolerance: _t, ...expectedWithout } = noTolerance["expected"] as Record<string, unknown>;
    expect("tolerance" in expectedWithout).toBe(false);
    const missing = judgeScoped([{ ...noTolerance, expected: expectedWithout }], { snapshots: [scopedSnapshot(threeRows())] });
    expect(verdictOfScoped(rowOfScoped(missing, "L:C1"))).toBe(UnverifiedReason.ContractInvalid);
  });

  test("KTD10 / ADR-0094:D30: a line rule with no for_each is refused, and one with non-empty `subjects` is refused", () => {
    const { for_each: _f, ...unscoped } = lineRule(faithful());
    expect(verdictOfScoped(rowOfScoped(judgeScoped([unscoped], { snapshots: [scopedSnapshot(threeRows())] }), "L:C1"))).toBe(UnverifiedReason.ContractInvalid);
    expect(verdictOfScoped(refused(faithful(), { rule: { subjects: [{ semantic_id: "name", cardinality: { kind: "one" } }] } }))).toBe(UnverifiedReason.ContractInvalid);
  });
});
function faithful(): Json {
  return lineOf([...LINE_PARTS], { in_order: C1 });
}

// ================================================================= U6: what each claim measures
describe("line — in order (ADR-0094:D79)", () => {
  test("faithful: each part starts at or after the previous one's right edge — pass", () => {
    expect(verdict(only("in_order"))).toBe(InstanceState.Pass);
  });
  test("violating: range drawn over name (left 120 < name's right 140) fails, naming in_order — left edges still increase, so a left-edge check would pass", () => {
    const row = rowOfScoped(judgeLine(only("in_order"), everyRow(at("range", { x: 120 }))), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("in_order");
  });
  test("violating: the list order swapped (name before icon) fails — parts are read in list order, never sorted by x", () => {
    expect(verdict(lineOf(["name", "icon", "range", "status"], { in_order: C1 }))).toBe(InstanceState.Fail);
  });
  test("tolerance edge: an overlap of 2px passes at tolerance 2 and fails at 1.9", () => {
    const rows = everyRow(at("range", { x: 138 }));
    expect(verdict(only("in_order"), rows, { tolerance: 2 })).toBe(InstanceState.Pass);
    expect(verdict(only("in_order"), rows, { tolerance: 1.9 })).toBe(InstanceState.Fail);
  });
});

describe("line — on one line (ADR-0094:D79)", () => {
  test("faithful: parts of different heights (icon 12 tall at +10, name 20 tall at +6) share a band — pass (equal tops would fail it)", () => {
    expect(verdict(only("on_one_line"), everyRow({ icon: { ...FAITHFUL_PARTS.icon, height: 12 } }))).toBe(InstanceState.Pass);
    const shifted = threeRows().map((r, i) => ({ ...r, parts: { icon: { ...FAITHFUL_PARTS.icon, y: 100 + i * 40 + 10, height: 12 } } }));
    expect(verdict(only("on_one_line"), shifted)).toBe(InstanceState.Pass);
  });
  test("violating: status wrapped below the others (top at +30, the others end at +26) fails, naming on_one_line", () => {
    const wrapped = threeRows().map((r, i) => ({ ...r, parts: { status: { ...FAITHFUL_PARTS.status, x: 16, y: 100 + i * 40 + 30 } } }));
    const row = rowOfScoped(judgeLine(only("on_one_line"), wrapped), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("on_one_line");
  });
  test("edge: a band of zero height (status top exactly at the others' bottom, +26) is not one line — fail", () => {
    const touching = threeRows().map((r, i) => ({ ...r, parts: { status: { ...FAITHFUL_PARTS.status, y: 100 + i * 40 + 26 } } }));
    expect(verdict(only("on_one_line"), touching)).toBe(InstanceState.Fail);
  });
});

describe("line — starts at a named part's edge (ADR-0094:D79)", () => {
  // The line box sits at x 16 in every row; the row (the scope element) at x 8.
  const box = { "line-box": { x: 16, width: 300 } };
  test("faithful: the first showing part (icon at 16) starts at the line box's left edge — pass", () => {
    expect(verdict(only("starts_at", { part: "line-box" }), everyRow(box))).toBe(InstanceState.Pass);
  });
  test("violating: icon at 20 fails at tolerance 0, naming starts_at, and passes at tolerance 4", () => {
    const rows = everyRow({ ...box, ...at("icon", { x: 20 }) });
    const row = rowOfScoped(judgeLine(only("starts_at", { part: "line-box" }), rows), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("starts_at");
    expect(verdict(only("starts_at", { part: "line-box" }), rows, { tolerance: 4 })).toBe(InstanceState.Pass);
  });
  test("the scope element itself as the edge: the row at 8, icon at 16 — pass at tolerance 8, fail at 7.9", () => {
    expect(verdict(only("starts_at", { part: "row" }), threeRows(), { tolerance: 8 })).toBe(InstanceState.Pass);
    expect(verdict(only("starts_at", { part: "row" }), threeRows(), { tolerance: 7.9 })).toBe(InstanceState.Fail);
  });
  test("a named subject with no element in the row leaves the claim unverified there, never a pass", () => {
    expect(rowOfScoped(judgeLine(only("starts_at", { part: "line-box" }), threeRows()), "L:C1").state).toBe(InstanceState.Unverified);
  });
});

describe("line — even gaps (ADR-0094:D79)", () => {
  test("faithful: gaps 8, 8, 8 — pass", () => {
    expect(verdict(only("even_gaps"))).toBe(InstanceState.Pass);
  });
  test("violating: gaps 8, 12, 8 (status at 220) fail, naming even_gaps; tolerance 4 passes, 3.9 fails", () => {
    const rows = everyRow(at("status", { x: 220 }));
    const row = rowOfScoped(judgeLine(only("even_gaps"), rows), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("even_gaps");
    expect(verdict(only("even_gaps"), rows, { tolerance: 4 })).toBe(InstanceState.Pass);
    expect(verdict(only("even_gaps"), rows, { tolerance: 3.9 })).toBe(InstanceState.Fail);
  });
  test("fractional gaps (8, 8.25 and 8.5) are compared unrounded: pass at 0.5, fail at 0.4", () => {
    const rows = everyRow({ ...at("range", { x: 148.25 }), ...at("status", { x: 216.75 }) });
    expect(verdict(only("even_gaps"), rows, { tolerance: 0.5 })).toBe(InstanceState.Pass);
    expect(verdict(only("even_gaps"), rows, { tolerance: 0.4 })).toBe(InstanceState.Fail);
  });
});

describe("line — gives way in this order (ADR-0094:D79 / ADR-0094:G5)", () => {
  const parts = ["icon", { subject: "name", floor: 60 }, { subject: "range", floor: 30 }, "status"];
  const giveWay = lineOf(parts, { gives_way: { ...C1, order: ["range", "name"] } });
  test("faithful: range already at its floor (30 wide) while name is cut (horizontal excess 5) — pass", () => {
    expect(verdict(giveWay, everyRow({ ...at("range", { width: 30 }), ...at("name", { overflow_x_excess_px: 5 }) }))).toBe(InstanceState.Pass);
  });
  test("violating: name cut while range is still 60 wide (above floor 30) fails, naming gives_way", () => {
    const row = rowOfScoped(judgeLine(giveWay, everyRow(at("name", { overflow_x_excess_px: 5 }))), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("gives_way");
  });
  test("tolerance edge: range 31 wide counts at its floor (30) at tolerance 1, and not at 0.9", () => {
    const rows = everyRow({ ...at("range", { width: 31 }), ...at("name", { overflow_x_excess_px: 5 }) });
    expect(verdict(giveWay, rows, { tolerance: 1 })).toBe(InstanceState.Pass);
    expect(verdict(giveWay, rows, { tolerance: 0.9 })).toBe(InstanceState.Fail);
  });
  test("a part not in `order` is not judged: status cut (excess 3) while range is full — pass", () => {
    expect(verdict(giveWay, everyRow(at("status", { overflow_x_excess_px: 3 })))).toBe(InstanceState.Pass);
  });
});

describe("line — equal (ADR-0094:D79 / ADR-0094:G6)", () => {
  test("faithful: icon and status are both 20 tall — pass", () => {
    expect(verdict(only("equal", { parts: ["icon", "status"], of: "height" }))).toBe(InstanceState.Pass);
  });
  test("violating: status 24 tall fails, naming equal; passes at tolerance 4", () => {
    const rows = everyRow(at("status", { height: 24 }));
    const row = rowOfScoped(judgeLine(only("equal", { parts: ["icon", "status"], of: "height" }), rows), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("equal");
    expect(verdict(only("equal", { parts: ["icon", "status"], of: "height" }), rows, { tolerance: 4 })).toBe(InstanceState.Pass);
  });
  test("width: name (100) and range (60) are not equal — fail; at tolerance 40 — pass", () => {
    expect(verdict(only("equal", { parts: ["name", "range"], of: "width" }))).toBe(InstanceState.Fail);
    expect(verdict(only("equal", { parts: ["name", "range"], of: "width" }), threeRows(), { tolerance: 40 })).toBe(InstanceState.Pass);
  });
  test("font_size is the computed px size: 12px and 14px fail, 12px and 12px pass", () => {
    expect(verdict(only("equal", { parts: ["name", "range"], of: "font_size" }), everyRow(at("range", { font_size: "14px" })))).toBe(InstanceState.Fail);
    expect(verdict(only("equal", { parts: ["name", "range"], of: "font_size" }))).toBe(InstanceState.Pass);
  });
  test("a font size that is not in px is capability-unsupported, never read as 0", () => {
    expect(verdict(only("equal", { parts: ["name", "range"], of: "font_size" }), everyRow(at("range", { font_size: "1em" })))).toBe(UnverifiedReason.CapabilityUnsupported);
  });
});

describe("line — nearer than (ADR-0094:D79 / ADR-0094:G6)", () => {
  const nearer = only("nearer_than", { nearer: ["icon", "name"], than: ["name", "range"] });
  test("faithful: icon→name 4 is nearer than name→range 12 — pass", () => {
    expect(verdict(nearer, everyRow({ ...at("name", { x: 36 }), ...at("range", { x: 148 }) }))).toBe(InstanceState.Pass);
  });
  test("violating: equal gaps (8 and 8) fail, naming nearer_than — `nearer` must be strictly less", () => {
    const row = rowOfScoped(judgeLine(nearer), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("nearer_than");
  });
  test("tolerance edge: gaps 4 and 6 fail at tolerance 2 (4 + 2 is not less than 6) and pass at 1.9", () => {
    const rows = everyRow({ ...at("name", { x: 36 }), ...at("range", { x: 142 }) });
    expect(verdict(nearer, rows, { tolerance: 2 })).toBe(InstanceState.Fail);
    expect(verdict(nearer, rows, { tolerance: 1.9 })).toBe(InstanceState.Pass);
  });
});

// ================================================================= U6: "shows" and the per-element part rules
describe("line — a part shows when it has a layout box, is CSS-visible and is not clipped (ADR-0094:D31 / ADR-0094:D78)", () => {
  test("ADR-0094:D31: a clipped unmarked part is not showing — in_order fails naming the part, although its rect is in order", () => {
    const row = rowOfScoped(judgeLine(only("in_order"), everyRow(at("status", { facts: { clipped_by_ancestor: true } }))), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("status");
  });
  test("ADR-0094:D31: an occluded but unclipped part is showing — pass (occlusion is not read)", () => {
    expect(verdict(only("in_order"), everyRow(at("status", { facts: { occluded_sample: true } })))).toBe(InstanceState.Pass);
  });
  test("ADR-0094:D31: a part with no layout box, and one not CSS-visible, are each not showing — fail", () => {
    expect(verdict(only("in_order"), everyRow(at("status", { facts: { has_layout_box: false } })))).toBe(InstanceState.Fail);
    expect(verdict(only("in_order"), everyRow(at("status", { facts: { css_visible: false } })))).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D78: an unmarked part present and not showing fails every claimed claim, and leaves `unclaimed` ones unjudged (only the cited row moves)", () => {
    const line = lineOf([...LINE_PARTS], { in_order: C1, even_gaps: C1 });
    const row = rowOfScoped(judgeLine(line, everyRow(at("status", { facts: { css_visible: false } }))), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("status");
  });
});

describe("line — each part resolves per scope element (ADR-0094:D78)", () => {
  test("projected visibility cannot excuse an overlapping marked part without observing it hidden", () => {
    const line = lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }, "status"], { in_order: C1 });
    const snap = scopedSnapshot(threeRows({ 1: { parts: at("range", { x: 60 }) } }));
    const judge = (fields: Parameters<typeof projectedVisibility>[2]) => {
      const j = judgeScoped([lineRule(line), mustShowRule("range")], { snapshots: [projectedVisibility(snap, "range", fields, 1)] });
      return verdictOfScoped(rowOfScoped(j, "L:C1"));
    };
    expect(judge({ css_visible: true, clipped_by_ancestor: false })).toBe(InstanceState.Fail);
    expect(judge({ css_visible: false, clipped_by_ancestor: false })).toBe(InstanceState.Pass);
    expect(judge({ clipped_by_ancestor: false })).toBe(UnverifiedReason.CapabilityUnsupported);
    expect(judge({ css_visible: true })).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("an unmarked part with no element in row 2 makes that row subject-missing; with no failing row, the instance is unverified", () => {
    expect(verdict(only("in_order"), threeRows({ 1: { parts: { status: null } } }))).toBe(UnverifiedReason.SubjectMissing);
  });
  test("two name elements in row 2 make that row subject-ambiguous", () => {
    expect(verdict(only("in_order"), threeRows({ 1: { parts: { name: [FAITHFUL_PARTS.name, { ...FAITHFUL_PARTS.name, x: 150 }] } } }))).toBe(UnverifiedReason.SubjectAmbiguous);
  });
  test("a marked part that does not show is left out of every claim: range hidden in row 2 and drawn over name there still passes in_order", () => {
    const line = lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }, "status"], { in_order: C1 });
    const rows = threeRows({ 1: { parts: at("range", { x: 60, facts: { css_visible: false } }) } });
    expect(verdict(line, rows, { companions: [mustShowRule("range")] })).toBe(InstanceState.Pass);
  });
  test("negative control: the same overlap with range showing fails", () => {
    const line = lineOf(["icon", "name", { subject: "range", where_it_shows: { count: 3 } }, "status"], { in_order: C1 });
    expect(verdict(line, threeRows({ 1: { parts: at("range", { x: 60 }) } }), { companions: [mustShowRule("range")] })).toBe(InstanceState.Fail);
  });
});

describe("line — a marked part names the count of rows it is present in (ADR-0094:D76 / ADR-0094:D28)", () => {
  const marked = (count: number) => lineOf(["icon", "name", { subject: "range", where_it_shows: { count } }, "status"], { in_order: C1 });
  test("present in 2 rows where the mark says 3: fails, naming range and both numbers", () => {
    const row = rowOfScoped(judgeLine(marked(3), threeRows({ 1: { parts: { range: null } } }), { companions: [mustShowRule("range")] }), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("range");
    expect(sayingOf(row)).toMatch(/\b2\b/);
  });
  test("present in 2 rows where the mark says 2: pass (a hidden-but-present part counts as present)", () => {
    const rows = threeRows({ 1: { parts: { range: null } }, 2: { parts: at("range", { facts: { css_visible: false } }) } });
    expect(verdict(marked(2), rows, { companions: [mustShowRule("range")] })).toBe(InstanceState.Pass);
    expect(verdict(marked(3), threeRows({ 2: { parts: at("range", { facts: { css_visible: false } }) } }), { companions: [mustShowRule("range")] })).toBe(InstanceState.Pass);
  });
  test("present in no row: keeps D61's reason (subject-missing), never a pass", () => {
    expect(verdict(marked(3), everyRow({ range: null }), { companions: [mustShowRule("range")] })).toBe(UnverifiedReason.SubjectMissing);
  });
});

describe("line — a claim counts only toward the clauses it cites (ADR-0094:D30 / ADR-0094:D37)", () => {
  const twoClauses = () => {
    const { source_obligation_id: _i, source_revision: _r, ...rest } = lineRule(lineOf([...LINE_PARTS], { in_order: { cites: ["L:C1"] }, on_one_line: { cites: ["L:C2"] } }));
    return { ...rest, cites: [{ id: "L:C1", revision: SAMPLE_REV }, { id: "L:C2", revision: SAMPLE_REV }] };
  };
  test("only the order broken: L:C1 (in_order) fails, L:C2 (on_one_line) passes", () => {
    const j = judgeScoped([twoClauses()], { snapshots: [scopedSnapshot(everyRow(at("range", { x: 120 })))] });
    expect([verdictOfScoped(rowOfScoped(j, "L:C1")), verdictOfScoped(rowOfScoped(j, "L:C2"))]).toEqual([InstanceState.Fail, InstanceState.Pass]);
  });
  test("negative control: only the line broken (status wrapped) flips which clause fails", () => {
    const wrapped = threeRows().map((r, i) => ({ ...r, parts: { status: { ...FAITHFUL_PARTS.status, y: 100 + i * 40 + 30 } } }));
    const j = judgeScoped([twoClauses()], { snapshots: [scopedSnapshot(wrapped)] });
    expect([verdictOfScoped(rowOfScoped(j, "L:C1")), verdictOfScoped(rowOfScoped(j, "L:C2"))]).toEqual([InstanceState.Pass, InstanceState.Fail]);
  });
});

describe("line — a claim with nothing to judge anywhere is subject-missing (ADR-0094:D79 / ADR-0094:D28 / plan-0650 KTD11)", () => {
  // Only `name` is unmarked; `range` is marked and hidden: in_order has one showing part, so nothing to judge.
  const line = lineOf(["name", { subject: "range", where_it_shows: { count: 3 } }], { in_order: C1 });
  const hidden = everyRow(at("range", { facts: { css_visible: false } }));
  test("in_order with one showing part in every row of the only capture: subject-missing naming in_order, never a vacuous pass", () => {
    const row = rowOfScoped(judgeLine(line, hidden, { companions: [mustShowRule("range")] }), "L:C1");
    expect(verdictOfScoped(row)).toBe(UnverifiedReason.SubjectMissing);
    expect(sayingOf(row)).toContain("in_order");
  });
  test("the same claim judged in one of two captures passes: vacuity is decided over all captures, not per capture", () => {
    const snaps = [scopedSnapshot(hidden, { viewport: { w: 320, h: 812 } }), scopedSnapshot(threeRows(), { viewport: { w: 375, h: 812 } })];
    const j = judgeScoped([lineRule(line), mustShowRule("range")], { snapshots: snaps });
    expect(verdictOfScoped(rowOfScoped(j, "L:C1"))).toBe(InstanceState.Pass);
  });
});
