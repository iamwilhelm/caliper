import { describe, expect, test } from "bun:test";
import { readDvlFile } from "../../../workflow/dvl-source";
import { readSource } from "./source";
import { blocks } from "./sheet";
import { join } from "node:path";
import { OperatorId } from "../enums";
import { RectField } from "../operators/stable-geometry";
import { fixtureBlock } from "./fixture";

// NOTE The actual calibration declarations are the only fixture data used in
// these tests. They name each cell by label, each lane and lifeline by actor and
// each arrow by id. Neither the fixture HTML nor a snapshot enters the parser.
function block(name: string) {
  const { dvl, resolveImport } = readDvlFile(join(import.meta.dir, "../../../calibration/inputs", name + ".dvl"));
  const files = new Map<string | undefined, string>([[undefined, dvl]]);
  const source = readSource(dvl, (specifier, from) => {
    const resolved = resolveImport(specifier, from);
    files.set(resolved.id, resolved.text);
    return resolved;
  });
  if (!source.ok) throw Error(source.error);
  const fixtures = source.value.entries.filter(({ head }) => /^\S+ (grid|sequence) /.test(head.text));
  if (fixtures.length !== 1) throw Error("expected one fixture declaration in " + name);
  const { head, body } = fixtures[0]!;
  const lines = files.get(head.path)!.split("\n");
  return lines.slice(head.number - 1, body.at(-1)!.number + 1).join("\n");
}

function compile(source: string) {
  const errors: string[] = [];
  const [, block] = blocks("@dvl 2;\n" + source, undefined, errors);
  if (errors.length || !block) throw Error(errors.join("\n") || "expected a fixture declaration");
  return fixtureBlock(block.head, block.body, "calibration", id => ({ id, revision: "r1" }));
}

const append = (source: string, declaration: string) => source.replace(/}$/, "  " + declaration + ";\n}");

const grid = block("map");
const sequence = block("sequence");

for (const name of ["map", "map-3x6", "map-reorder", "sequence"]) {
  test(name + " has deterministic, uniquely named claims with relative coordinates", () => {
    const source = block(name);
    const prefix = source.split("\n")[0]!.split(" ")[1] + ":";
    const rules = compile(source);
    expect(rules).toEqual(compile(source));
    expect(new Set(rules.map(r => r.rule_id)).size).toBe(rules.length);
    for (const rule of rules) {
      expect(rule.rule_id.startsWith(prefix)).toBe(true);
      expect(rule.expected).toMatchObject({ coordinate_frame: "viewport", unit: "css-px", tolerance: 0.5 });
    }
    expect(JSON.stringify(rules)).not.toMatch(/"(x|y|left|top|width|height)":\s*-?\d|dom_order|dom_index|node_index/);
  });
}

describe("grid", () => {
  test("a named state changes the whole grid scope without renaming its claims", () => {
    const rest = compile(grid.replace("  in: default;\n", ""));
    expect(new Set(rest.map(r => r.applicability.state))).toEqual(new Set(["default"]));
    const scoped = compile(grid.replace("in: default", "in: rendered"));
    expect(new Set(scoped.map(r => r.applicability.state))).toEqual(new Set(["rendered"]));
    expect(scoped.map(r => r.rule_id)).toEqual(rest.map(r => r.rule_id));
  });

  for (const [name, rows, columns] of [["map", 4, 4], ["map-3x6", 3, 6]] as const) {
    test(name + " checks both labeled axes, containment, group spans and adjacent order", () => {
      const rules = compile(block(name));
      expect(rules.every(r => r.operator.id === OperatorId.SpatialRelation)).toBe(true);
      const relations = rules.map(r => r.expected.relation);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const cell = `cell-${y}-${x}`;
          for (const edge of ["top", "bottom"]) expect(relations).toContainEqual({ kind: "align", edge, of: cell, to: "row-" + y });
          for (const edge of ["left", "right"]) expect(relations).toContainEqual({ kind: "align", edge, of: cell, to: "column-" + x });
          expect(relations).toContainEqual({ kind: "contains", outer: "map", inner: cell });
        }
      }
      for (let x = 0; x < columns; x += 2) expect(relations).toContainEqual({
        kind: "span", header: "group-" + x / 2, members: ["column-" + x, "column-" + (x + 1)],
      });
      expect(relations).toContainEqual({ kind: "order", axis: "x", before: "column-0", after: "column-1", min_gap: 0 });
      expect(relations).toContainEqual({ kind: "order", axis: "y", before: "row-0", after: "row-1", min_gap: 0 });
    });
  }

  for (const [reorder, axis] of [["columns", "x"], ["rows", "y"]]) {
    test("a label-preserving reorder only relaxes adjacent order on " + reorder, () => {
      const expected = compile(grid).filter(r => r.expected.relation?.axis !== axis);
      expect(compile(append(grid, "reorder: " + reorder))).toEqual(expected);
    });
  }

  test("a two by two grid with a single input group lacks three witnesses", () => {
    expect(() => compile(`@grid tiny C15 {
  fixture: small;
  tolerance: 0px;
  region: map;
  group: group-0 column-0;
  row: row-0 cell-0-0 cell-0-1;
  row: row-1 cell-1-0 cell-1-1;
  exception: cell-1-1;
}`)).toThrow(/grouped_column_axes, group_span, dominant_region/);
  });

  for (const [bad, reason] of [
    [grid.replace("exception: cell-3-3", "exception: cell-9-9"), "unknown exception cell"],
    [grid.replace("exception: cell-3-3", "exception: cell-0-0"), "duplicate witness cell"],
    [grid.replace("column-0 column-1", "column-0"), "group_span"],
    [grid.replace(/dominant: .+/, "dominant: cell-0-0 cell-3-2;"), "contiguous rectangle"],
    [grid.replace(/dominant: .+/, "dominant: cell-9-9;"), "unknown dominant cell"],
    [grid.replace("row-0 cell-0-0", "row-0"), "one cell per column"],
    [grid.replace("row-0 cell-0-0", "row-1 cell-0-0"), "duplicate grid subject"],
    [grid.replace("column-0", "column-1"), "duplicate grid subject"],
    [append(grid, "reorder: labels"), "expected rows or columns"],
    [grid.replace("0.5px", "0.5"), "tolerance in px"],
    [append(grid, "in: another"), "duplicate in"],
  ] as const) test("refuses " + reason, () => expect(() => compile(bad)).toThrow(reason));
});

describe("sequence", () => {
  test("each lifeline is inside its actor's horizontal lane", () => {
    const relations = compile(sequence).map(r => r.expected.relation);
    for (const actor of ["browser", "backend", "sync"]) expect(relations).toContainEqual({
      kind: "contains", outer: "lane-" + actor, inner: "lifeline-" + actor, axis: "x",
    });
  });

  test("each arrow binds both endpoints and direction to its frame, including a return arrow", () => {
    const rules = compile(sequence.replace("backend sync;\n  stable:", "sync backend;\n  stable:"));
    for (const [id, left, right, state] of [
      ["arrow-a0", "lane-browser", "lane-backend", "default"],
      ["arrow-a1", "lane-backend", "lane-sync", "advanced"],
    ] as const) {
      const relevant = rules.filter(r => r.subjects.some(s => s.semantic_id === id));
      expect(relevant.map(r => r.applicability.state)).toEqual([state, state, state]);
      expect(relevant.map(r => r.expected.relation)).toEqual([
        { kind: "contains", outer: left, inner: id + "-start", axis: "x" },
        { kind: "contains", outer: right, inner: id + "-end", axis: "x" },
        { kind: "order", axis: "x", before: left, after: right, min_gap: 0 },
      ]);
    }
  });

  test("each row compares the declared fields on every consecutive pair of frames", () => {
    const rules = compile(append(sequence.replace("stable: y height", "stable: y"), "frame: frame-2 final after finish"));
    const stable = rules.filter(r => r.operator.id === OperatorId.StableGeometry);
    expect(stable).toHaveLength(8);
    for (let n = 0; n < 4; n++) {
      const row = stable.filter(r => r.subjects[0]?.semantic_id === "sequence-row-" + n);
      expect(row.map(r => r.expected.stable_fields)).toEqual([[RectField.Y], [RectField.Y]]);
      expect(row.map(r => r.applicability.transition)).toEqual([
        { from: "default", action_id: "advance", to: "advanced" },
        { from: "advanced", action_id: "finish", to: "final" },
      ]);
    }
  });

  for (const [bad, reason] of [
    [append(sequence, "in: advanced"), "unexpected fixture instruction in"],
    [sequence.replace(/actors: .+/, "actors: browser;"), "at least two actors"],
    [sequence.replace("actors: browser", "actors: backend"), "duplicate actor"],
    [sequence.replace(/  rows: .+\n/, ""), "missing rows"],
    [sequence.replace(/  frame: frame-1 .+\n/, ""), "at least two frames"],
    [sequence.replace(" after advance", ""), "after ACTION"],
    [sequence.replace("a0 frame-0", "a0 frame-3"), "unknown arrow frame"],
    [sequence.replace("a0 frame-0 browser", "a0 frame-0 mail"), "two distinct declared actors"],
    [sequence.replace("stable: y height", "stable: y depth"), "unknown rectangle field"],
    [sequence.replace(/\n  stable: .+/, ""), "missing stable"],
    [sequence.replace(/  arrow: .+\n/g, ""), "missing arrow"],
  ] as const) test("refuses " + reason, () => expect(() => compile(bad)).toThrow(reason));
});
