// proves ADR-0094:D44 ("hides only when it does not fit" computes, at every captured width, the line's free room as its
//        content edge minus the widths of the parts that show and the gaps between them; a hidden part fails when that
//        room would hold it at its floor; the arithmetic is fixed inside the claim) / ADR-0094:D80 (the room is
//        `within`'s content-box right edge, less the line's start, less the showing widths, less the gaps; the start is
//        the first showing part's left edge, or the content box's left edge when none shows; the gap a hidden part needs
//        is 0 with none showing and the LARGEST gap with two or more; exactly one showing is capability-unsupported; a
//        named part with no element is not judged; a refused content box is capability-unsupported) /
//        ADR-0094:D-legacy-1 (no rule writes the arithmetic) / ADR-0094:G10 · plan-0650 U7
// Geometry (test-support's faithful row): icon 16..32 and name 40..140 show, gap 8; `status` (floor 40) is marked
// "where it shows" and hidden. So the room is R − 16 − (16 + 100) − 8 = R − 140, and status fails when the room is at
// least 40 + 8 + tolerance, i.e. R ≥ 188 at tolerance 0 (R = the line box's content-box right edge).
// Plausible violators: the ticket's, a part hidden although it fits passing; the padding box used as room (a correctly
// hidden part fails); the smallest gap used (a part that may not fit fails); no gap; rounding to whole pixels; the
// start taken as the content box's left edge while parts show; a hidden part judged as if it showed.
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import type { Snapshot } from "../schema/snapshot-schema";
import {
  FAITHFUL_PARTS,
  judgeScoped,
  lineOf,
  lineRule,
  measuredBoxes,
  mustShowRule,
  rect,
  refusedBoxes,
  rowOfScoped,
  sayingOf,
  scopedSnapshot,
  STYLE_RECORD,
  threeRows,
  verdictOfScoped,
  type PartSpec,
  type RowSpec,
} from "../test-support";

type Json = Record<string, unknown>;
const STATUS = { subject: "status", floor: 40, where_it_shows: { count: 3 } };
const fits = (parts: readonly unknown[] = ["icon", "name", STATUS], within = "line-box", extra: Json = {}) =>
  lineOf(parts, { hides_only_when_not_fit: { cites: ["L:C1"], within, parts: ["status"], ...extra } });
const hiddenStatus: PartSpec = { ...FAITHFUL_PARTS.status, facts: { css_visible: false } };
/** A line box (content box left 16, right `right`; padding box 4 wider each side) on the row's line. */
const box = (right: number, paddingRight = right + 4, i = 0): PartSpec => ({ x: 12, width: paddingRight - 12, boxes: measuredBoxes(rect(16, 106 + 40 * i, right - 16, 20), rect(12, 102 + 40 * i, paddingRight - 12, 28)) });
const rowsAt = (right: number, opts: { readonly padding?: number; readonly status?: PartSpec | null; readonly parts?: NonNullable<RowSpec["parts"]> } = {}): RowSpec[] =>
  threeRows({ 0: {}, 1: {}, 2: {} }).map((r, i) => ({ ...r, parts: { "line-box": box(right, opts.padding ?? right + 4, i), status: opts.status === undefined ? hiddenStatus : opts.status, ...(opts.parts ?? {}) } }));
const judgeFits = (rows: readonly RowSpec[], opts: { readonly line?: Json; readonly tolerance?: number; readonly snapshots?: readonly Snapshot[] } = {}) =>
  judgeScoped([lineRule(opts.line ?? fits(), {}, opts.tolerance ?? 0), mustShowRule("status")], { snapshots: opts.snapshots ?? [scopedSnapshot(rows)] });
const verdict = (rows: readonly RowSpec[], opts?: Parameters<typeof judgeFits>[1]) => verdictOfScoped(rowOfScoped(judgeFits(rows, opts), "L:C1"));

describe("fits — a hidden part fails exactly when the room holds it at its floor plus the gap (ADR-0094:D44 / ADR-0094:D80)", () => {
  test("ADR-0094:D44 faithful: room 47.6 (R 187.6) is short of 48 by a fraction of a pixel — status rightly hidden — pass", () => {
    expect(verdict(rowsAt(187.6))).toBe(InstanceState.Pass);
  });
  test("ADR-0094:D44 violating (the ticket's violator): room 48.4 (R 188.4) holds status at its floor — fail, naming the claim and the part", () => {
    const row = rowOfScoped(judgeFits(rowsAt(188.4)), "L:C1");
    expect(row.state).toBe(InstanceState.Fail);
    expect(sayingOf(row)).toContain("hides_only_when_not_fit");
    expect(sayingOf(row)).toContain("status");
  });
  test("never rounded: R 188 exactly (room 48.0) fails at tolerance 0", () => {
    expect(verdict(rowsAt(188))).toBe(InstanceState.Fail);
  });
  test("the tolerance widens the need: room 48.4 passes at tolerance 0.5 and fails at 0.4", () => {
    expect(verdict(rowsAt(188.4), { tolerance: 0.5 })).toBe(InstanceState.Pass);
    expect(verdict(rowsAt(188.4), { tolerance: 0.4 })).toBe(InstanceState.Fail);
  });
  test("a showing part is not judged by the claim: status shown in a wide line (R 300) passes", () => {
    expect(verdict(rowsAt(300, { status: FAITHFUL_PARTS.status }))).toBe(InstanceState.Pass);
  });
  test("one row whose room holds the hidden part fails the instance (row 2 at R 200, the others at 187.6)", () => {
    const rows = rowsAt(187.6).map((r, i) => (i === 1 ? { ...r, parts: { ...r.parts, "line-box": box(200, 204, 1) } } : r));
    expect(verdict(rows)).toBe(InstanceState.Fail);
  });
});

describe("fits — the room is the content box, not the padding box (ADR-0094:D80 / ADR-0094:PA-21)", () => {
  test("content right 180 (room 40) with padding right 220: rightly hidden — pass (a padding-box room of 80 would fail it)", () => {
    expect(verdict(rowsAt(180, { padding: 220 }))).toBe(InstanceState.Pass);
  });
  test("the scope element itself as `within`: the row's content box is the room", () => {
    const rows = (right: number): RowSpec[] => threeRows().map((r, i) => ({ ...r, boxes: measuredBoxes(rect(12, 104 + 40 * i, right - 12, 24), rect(8, 100 + 40 * i, right - 8 + 40, 32)), parts: { status: hiddenStatus } }));
    expect(verdict(rows(187.6), { line: fits(["icon", "name", STATUS], "row") })).toBe(InstanceState.Pass);
    expect(verdict(rows(188.4), { line: fits(["icon", "name", STATUS], "row") })).toBe(InstanceState.Fail);
  });
});

describe("fits — the line's start and the gap a hidden part needs (ADR-0094:D80)", () => {
  // icon 16..32, name 36..136 (gap 4), range 144..204 (gap 8): room = R − 16 − 176 − 12 = R − 204; the need is 40 + 8.
  const three = { name: { ...FAITHFUL_PARTS.name, x: 36 }, range: { x: 144, width: 60 } };
  const line = fits(["icon", "name", "range", STATUS]);
  test("the LARGEST gap: room 46 (R 250) is short of 48 — pass (the smallest gap, 4, would need only 44 and fail it)", () => {
    expect(verdict(rowsAt(250, { parts: three }), { line })).toBe(InstanceState.Pass);
  });
  test("negative control: room 48.5 (R 252.5) holds it — fail", () => {
    expect(verdict(rowsAt(252.5, { parts: three }), { line })).toBe(InstanceState.Fail);
  });
  test("the start is the first showing part's left edge, not the content box's: with icon moved to 26, R 261.5 leaves room 47.5 (pass) and R 262.5 room 48.5 (fail)", () => {
    // icon 26..42, name 46..146, range 154..214: room = R − 26 − 176 − 12. A start read from the content box's left
    // edge (16) would count icon's 10px offset as room (57.5 at R 261.5) and fail the faithful case.
    const moved = { ...three, icon: { x: 26, width: 16 }, name: { ...FAITHFUL_PARTS.name, x: 46 }, range: { x: 154, width: 60 } };
    expect(verdict(rowsAt(261.5, { parts: moved }), { line })).toBe(InstanceState.Pass);
    expect(verdict(rowsAt(262.5, { parts: moved }), { line })).toBe(InstanceState.Fail);
  });
  test("no part showing: the start is the content box's left edge (16) and the gap is 0 — room 44 holds floor 40 (fail), room 39.5 does not (pass)", () => {
    const alone = fits([STATUS]);
    expect(verdict(rowsAt(60), { line: alone })).toBe(InstanceState.Fail);
    expect(verdict(rowsAt(55.5), { line: alone })).toBe(InstanceState.Pass);
  });
  test("exactly one part showing: the gap is not measurable — capability-unsupported for the part, never a pass or a fail", () => {
    expect(verdict(rowsAt(300), { line: fits(["name", STATUS]) })).toBe(UnverifiedReason.CapabilityUnsupported);
  });
});

describe("fits — what is not judged, and what cannot be (ADR-0094:D80)", () => {
  test("a named part with no element in a row is not judged there: row 2 has no status and a huge room, rows 1 and 3 are rightly hidden — pass", () => {
    const line = fits(["icon", "name", { ...STATUS, where_it_shows: { count: 2 } }]);
    const rows = rowsAt(187.6).map((r, i) => (i === 1 ? { ...r, parts: { ...r.parts, status: null, "line-box": box(360, 364, 1) } } : r));
    expect(verdict(rows, { line })).toBe(InstanceState.Pass);
  });
  test("a refused content box on `within` is capability-unsupported, never a number", () => {
    const rows = rowsAt(187.6).map((r) => ({ ...r, parts: { ...r.parts, "line-box": { x: 12, width: 200, boxes: refusedBoxes(STYLE_RECORD.boxRefusal.notOneFragment) } } }));
    expect(verdict(rows)).toBe(UnverifiedReason.CapabilityUnsupported);
  });
  test("ADR-0094:D44 at every captured width: rightly hidden at 320, wrongly hidden at 375 — the instance fails", () => {
    const snaps = [scopedSnapshot(rowsAt(187.6), { viewport: { w: 320, h: 812 } }), scopedSnapshot(rowsAt(240), { viewport: { w: 375, h: 812 } })];
    expect(rowOfScoped(judgeFits([], { snapshots: snaps }), "L:C1").state).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D-legacy-1: a fits claim that writes its own arithmetic (`gap: 0`, `room`) is refused at load — only parts, within, floors and the tolerance reach it", () => {
    for (const extra of [{ gap: 0 }, { room: "content_box.right - 100" }]) {
      expect(verdict(rowsAt(187.6), { line: fits(["icon", "name", STATUS], "line-box", extra) })).toBe(UnverifiedReason.ContractInvalid);
    }
  });
});
