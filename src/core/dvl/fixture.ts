// NOTE A fixture declares relationships between named subjects. Lower them from
// source alone so a malformed render can never become its own expected layout.
import { CardinalityKind, CoordinateFrame, ObservationCapability, OperatorId, OperatorVersion, VerifierKind } from "../enums";
import { Axis, RectEdge, SpatialRelationKind, type SpatialRelation } from "../operators/spatial-relation";
import { RectField } from "../operators/stable-geometry";
import type { Citation, Declaration, TransitionRef } from "./operands";
import { fail, type Line } from "./style";

type Entry = { line: Line; args: string[] };
type Spatial = (id: string, state: string, relation: SpatialRelation, subjects: string[]) => void;

function unique(line: Line, names: string[], kind: string) {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) fail(line, "duplicate " + kind + " " + name);
    seen.add(name);
  }
}

function entries(head: Line, body: Line[], single: string[], repeated: string[]) {
  const index = new Map<string, Entry[]>();
  for (const line of body) {
    const words = line.text.split(/\s+/);
    const key = words.shift()!;
    if (single.includes(key)) {
      if (index.has(key)) fail(line, "duplicate " + key);
    } else if (!repeated.includes(key)) fail(line, "unexpected fixture instruction " + key);
    if (!words.length || words.some(word => !/^[\w.-]+$/.test(word))) fail(line, "expected " + key + " arguments");
    const rows = index.get(key) ?? [];
    rows.push({ line, args: words });
    index.set(key, rows);
  }
  const all = (key: string) => index.get(key) ?? [];
  const required = (key: string) => all(key)[0] ?? fail(head, "missing " + key);
  const one = (key: string) => {
    const { args, line } = required(key);
    if (args.length !== 1) fail(line, "expected one " + key + " argument");
    return args[0]!;
  };
  return { all, required, one };
}

type Entries = ReturnType<typeof entries>;

// NOTE The grid itself must witness grouped axes, a multi-column span, a
// contiguous dominant region and a rare exception. Each row binds one cell per
// column in the declared order. A missing or extra cell invalidates the block.
function grid(head: Line, source: Entries, spatial: Spatial) {
  const groups = source.all("group");
  const rows = source.all("row");
  const missing = [];
  if (groups.length < 2) missing.push("grouped_column_axes");
  if (!groups.length || groups.some(g => g.args.length < 3)) missing.push("group_span");
  if (!source.all("dominant").length) missing.push("dominant_region");
  if (!source.all("exception").length) missing.push("rare_exception");
  if (missing.length) fail(head, "grid lacks witnesses: " + missing.join(", "));
  const region = source.one("region");
  const state = source.all("in").length ? source.one("in") : "default";
  const columns = groups.flatMap(g => g.args.slice(1));
  const rowNames = rows.map(row => row.args[0]!);
  if (!rows.length) fail(head, "missing row");
  unique(head, [region, ...groups.flatMap(g => g.args), ...rows.flatMap(row => row.args)], "grid subject");
  const cells = new Map<string, [number, number]>();
  rows.forEach(({ line, args }, y) => {
    if (args.length !== columns.length + 1) fail(line, "expected one cell per column");
    args.slice(1).forEach((id, x) => cells.set(id, [y, x]));
  });
  const dominant = source.required("dominant");
  const exception = source.required("exception");
  unique(exception.line, [...dominant.args, ...exception.args], "witness cell");
  for (const id of exception.args) if (!cells.has(id)) fail(exception.line, "unknown exception cell " + id);
  // Cell ids are unique, so a filled rectangle has exactly its bounding area.
  let top = rows.length, bottom = 0, left = columns.length, right = 0;
  for (const id of dominant.args) {
    const [y, x] = cells.get(id) ?? fail(dominant.line, "unknown dominant cell " + id);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  if ((bottom - top + 1) * (right - left + 1) !== dominant.args.length)
    fail(dominant.line, "dominant region must form a contiguous rectangle");
  const reorder = source.all("reorder")[0];
  if (reorder) {
    unique(reorder.line, reorder.args, "axis");
    if (reorder.args.some(axis => axis !== "columns" && axis !== "rows")) fail(reorder.line, "expected rows or columns");
  }

  // NOTE Label-preserving reordering only relaxes adjacent header order.
  // Alignment always refers to named headers, even if rendered in another order.
  for (const [id, [y, x]] of cells) {
    const align = (edge: RectEdge, to: string) => spatial(`${id}:align-${edge}:${to}`, state,
      { kind: SpatialRelationKind.Align, edge, of: id, to }, [id, to]);
    align(RectEdge.Top, rowNames[y]!);
    align(RectEdge.Bottom, rowNames[y]!);
    align(RectEdge.Left, columns[x]!);
    align(RectEdge.Right, columns[x]!);
    spatial(`${id}:in:${region}`, state, { kind: SpatialRelationKind.Contains, outer: region, inner: id }, [region, id]);
  }
  for (const { args } of groups) {
    const header = args[0]!;
    spatial(header + ":span", state, { kind: SpatialRelationKind.Span, header, members: args.slice(1) }, args);
  }
  if (!reorder?.args.includes("columns")) order(columns, state, Axis.X, spatial);
  if (!reorder?.args.includes("rows")) order(rowNames, state, Axis.Y, spatial);
}

function order(names: string[], state: string, axis: Axis, spatial: Spatial) {
  for (let i = 1; i < names.length; i++) {
    const before = names[i - 1]!;
    const after = names[i]!;
    spatial(`order:${before}<${after}`, state, { kind: SpatialRelationKind.Order, axis, before, after, min_gap: 0 }, [before, after]);
  }
}

// NOTE Actors, arrows and frame changes name the lane, endpoint and row evidence
// independently of the document. A numbered list has no such subjects.
function sequence(head: Line, source: Entries, spatial: Spatial,
  stable: (id: string, row: string, transition: TransitionRef, fields: RectField[]) => void) {
  const actors = source.required("actors").args;
  if (actors.length < 2) fail(head, "expected at least two actors");
  const rows = source.required("rows").args;
  unique(head, actors, "actor");
  unique(head, rows, "row");
  const fields = source.required("stable");
  unique(fields.line, fields.args, "stable field");
  const stableFields = fields.args.map(field =>
    Object.values(RectField).find(f => f === field) ?? fail(fields.line, "unknown rectangle field " + field));
  const frames = source.all("frame");
  if (frames.length < 2) fail(head, "expected at least two frames");
  const states = new Map<string, string>();
  frames.forEach(({ args, line }, i) => {
    if (i === 0 ? args.length !== 2 : args.length !== 4 || args[2] !== "after")
      fail(line, i === 0 ? "expected frame ID STATE" : "expected frame ID STATE after ACTION");
    if (states.has(args[0]!)) fail(line, "duplicate frame " + args[0]);
    states.set(args[0]!, args[1]!);
  });
  const firstState = frames[0]!.args[1]!;
  const lanes = actors.map(actor => "lane-" + actor);
  actors.forEach((actor, i) => {
    const outer = lanes[i]!;
    const inner = "lifeline-" + actor;
    spatial(`${outer}:contains:${inner}`, firstState, { kind: SpatialRelationKind.Contains, outer, inner, axis: Axis.X }, [outer, inner]);
  });
  order(lanes, firstState, Axis.X, spatial);

  const arrows = source.all("arrow");
  if (!arrows.length) fail(head, "missing arrow");
  unique(head, arrows.map(a => a.args[0]!), "arrow");
  for (const { args, line } of arrows) {
    if (args.length !== 4) fail(line, "expected arrow ID FRAME FROM TO");
    const state = states.get(args[1]!) ?? fail(line, "unknown arrow frame " + args[1]);
    const from = actors.indexOf(args[2]!);
    const to = actors.indexOf(args[3]!);
    if (from < 0 || to < 0 || from === to) fail(line, "an arrow requires two distinct declared actors");
    const arrow = "arrow-" + args[0]!;
    // Start and end markers denote the left and right ends even on a return arrow.
    const before = lanes[Math.min(from, to)]!;
    const after = lanes[Math.max(from, to)]!;
    const endpoint = (name: string, outer: string, inner: string) =>
      spatial(arrow + ":" + name, state, { kind: SpatialRelationKind.Contains, outer, inner, axis: Axis.X }, [outer, inner, arrow]);
    endpoint("from:" + lanes[from], before, arrow + "-start");
    endpoint("to:" + lanes[to], after, arrow + "-end");
    spatial(arrow + ":direction", state, { kind: SpatialRelationKind.Order, axis: Axis.X, before, after, min_gap: 0 },
      [arrow, lanes[from]!, lanes[to]!]);
  }
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!.args;
    const b = frames[i]!.args;
    const transition = { from: a[1]!, to: b[1]!, action_id: b[3]! };
    for (const row of rows) stable(`${row}:stable:${a[0]}->${b[0]}`, row, transition, stableFields);
  }
}

// NOTE Citation validation and binding checks are shared with ordinary DVL.
// Only domain declarations are emitted here. There is no fixture evaluator.
export function fixtureBlock(head: Line, body: Line[], consumer: string, cite: (ref: string) => Citation): Declaration[] {
  const [, refs, kind, name] = /^(\S+) (grid|sequence) ([\w.-]+)$/.exec(head.text) ?? fail(head, "expected CLAUSE grid|sequence ID");
  const cites = refs!.split(",").map(cite);
  const source = kind === "grid"
    ? entries(head, body, ["fixture", "tolerance", "in", "region", "dominant", "exception", "reorder"], ["group", "row"])
    : entries(head, body, ["fixture", "tolerance", "actors", "rows", "stable"], ["frame", "arrow"]);
  const fixture_id = source.one("fixture");
  const px = source.one("tolerance");
  const tolerance = Number(px.slice(0, -2));
  if (!/^\d+(\.\d+)?px$/.test(px) || !Number.isFinite(tolerance)) fail(source.required("tolerance").line, "expected tolerance in px");
  const output: Declaration[] = [];
  const add = (id: string, subjects: string[], claim:
    { state: string; relation: SpatialRelation } | { transition: TransitionRef; stable_fields: RectField[] }) => {
    const spatial = "relation" in claim;
    const scope = spatial ? { state: claim.state } : { transition: claim.transition };
    const expected = spatial ? { relation: claim.relation } : { stable_fields: claim.stable_fields };
    output.push({
      rule_id: name + ":" + id, cites,
      operator: { id: spatial ? OperatorId.SpatialRelation : OperatorId.StableGeometry, version: OperatorVersion.V1 },
      applicability: { consumer, fixture_id, where: "all", ...scope },
      capability_required: ObservationCapability.LayoutBox, verifier_kind: VerifierKind.Measure,
      subjects: subjects.map(semantic_id => ({ semantic_id, cardinality: { kind: CardinalityKind.One } })),
      expected: { ...expected, unit: "css-px", tolerance, coordinate_frame: CoordinateFrame.Viewport },
    });
  };
  const spatial: Spatial = (id, state, relation, subjects) => add(id, subjects, { state, relation });
  if (kind === "grid") grid(head, source, spatial);
  else sequence(head, source, spatial, (id, row, transition, stable_fields) =>
    add(id, [row], { transition, stable_fields }));
  return output;
}
