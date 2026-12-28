import type { Profile } from "../schema/profile-schema";
import { measurements } from "./metrics";
import { elementStateCapability } from "../operators/element-state";
import { measurementCapability, UNIT_FOR } from "../operators/numeric-range";
import { compose, fail, parseLiteral, roleOf, type StyleScope, type Line } from "./style";

export function range(line: Line, property: string, op: string, raw: string, profile: Profile, interval = false) {
  const measurement = measurements.get(property) ?? fail(line, "unknown measurement " + property);
  const unit = UNIT_FOR[measurement];
  let value: number | { role_ref: string };
  if (raw.startsWith("$")) {
    const role = roleOf(profile, raw.slice(1), line);
    if (typeof role.value !== "number" || role.unit !== unit) fail(line, "expected a numeric role in " + unit);
    value = { role_ref: raw.slice(1) };
  } else {
    const match = /^(\d+|\d*\.\d+)(px)?$/.exec(raw);
    if (!match || (Boolean(match[2]) !== (unit === "css-px") && (match[2] || Number(match[1]) !== 0))) fail(line, "expected a value in " + unit);
    value = Number(match[1]);
    if (!Number.isFinite(value) || (unit === "count" && !Number.isSafeInteger(interval ? Math.ceil(value) : value))) fail(line, "invalid " + unit);
  }
  return {
    measurement,
    unit,
    tolerance: 0,
    ...(op.startsWith("<") ? {} : { min: value }),
    ...(op.startsWith(">") ? {} : { max: value }),
    ...(op === "<" ? { max_exclusive: true } : {}),
    ...(op === ">" ? { min_exclusive: true } : {}),
  };
}

export function visibleSequence(raw: string, line: Line) {
  const values = /^sequence\((.*)\)$/.exec(raw) ?? fail(line, 'expected contents: sequence("first", "·", "last")');
  const sequence = parseLiteral("[" + values[1] + "]", line);
  if (!Array.isArray(sequence) || !sequence.length || sequence.some(item => typeof item !== "string" || !item.trim()))
    fail(line, "sequence needs non-empty quoted strings in reading order");
  return sequence;
}

export function assertion(line: Line, styles: StyleScope, profile: Profile, transition: boolean) {
  const delta = /^count (\S+) (\d+) -> (\d+)$/.exec(line.text);
  if (delta) {
    if (!transition || !delta.slice(2).every(n => Number.isSafeInteger(Number(n))))
      fail(line, "count changes require @from STATE after ACTION and whole counts");
    return {
      subject: delta[1]!, kind: "absent", capability: "presence", verifier: "browser", operator: "presence-transition",
      expected: { before_count: Number(delta[2]), after_count: Number(delta[3]) },
    };
  }
  const count = /^count (\S+) (stays|=|>=|<=|>|<) (\S+)$/.exec(line.text);
  if (count) {
    const [, subject, op, raw] = count;
    const base = { subject: subject!, kind: "absent", capability: "presence", verifier: "browser" };
    if (op === "stays") {
      if (!transition || !/^\d+$/.test(raw!) || !Number.isSafeInteger(Number(raw))) fail(line, "stays requires a transition and a whole count");
      return { ...base, operator: "presence-transition", expected: { before_count: Number(raw), after_count: Number(raw) } };
    }
    return { ...base, operator: "numeric-range", expected: range(line, "count", op!, raw!, profile) };
  }
  const multi = /^(span|connects) (\S+) (.+?)(?: tolerance (\d+(?:\.\d+)?)px)?$/.exec(line.text);
  if (multi) {
    const subject = multi[2]!;
    const members = multi[3]!.split(/ +/);
    if (multi[1] === "connects" && members.length !== 2) fail(line, "connects requires an edge and two endpoints");
    if (new Set([subject, ...members]).size !== members.length + 1) fail(line, "a relation requires distinct subjects");
    const relation =
      multi[1] === "span" ? { kind: "span", header: subject, members } : { kind: "connects", edge: subject, from: members[0], to: members[1] };
    return {
      subject,
      members,
      kind: "one",
      verifier: transition ? "browser" : "measure",
      operator: "spatial-relation",
      capability: "layout-box",
      expected: { relation, unit: "css-px", coordinate_frame: "viewport", tolerance: Number(multi[4] ?? 0) },
    };
  }
  const pair =
    /^(?:align (top|bottom|left|right|center-x|center-y)|order (x|y)|contains) (\S+) (\S+)(?: gap (exact )?(\d+(?:\.\d+)?)px)?(?: tolerance (\d+(?:\.\d+)?)px)?$/.exec(
      line.text,
    );
  if (pair) {
    const [, edge, axis, a, b, exact, gap, tolerance] = pair;
    if (gap && !axis) fail(line, "gap requires order");
    if (a === b) fail(line, "a relation requires two distinct subjects");
    const relation = edge
      ? { kind: "align", edge, of: a, to: b }
      : axis
        ? { kind: "order", axis, before: a, after: b, min_gap: Number(gap ?? 0), ...(exact && { max_gap: Number(gap) }) }
        : { kind: "contains", outer: a, inner: b };
    return {
      subject: a!,
      other: b!,
      kind: "one",
      verifier: transition ? "browser" : "measure",
      operator: "spatial-relation",
      capability: "layout-box",
      expected: { relation, unit: "css-px", coordinate_frame: "viewport", tolerance: Number(tolerance ?? 0) },
    };
  }
  const target = /^(one|every) (\S+) (.+)$/.exec(line.text) ?? fail(line, "expected one, every or count");
  const base = { subject: target[2]!, kind: target[1] === "one" ? "one" : "at-least-one", verifier: transition ? "browser" : "measure" };
  const text = /^text(?:-exact)? (".*")$/.exec(target[3]!);
  if (text) {
    if (base.kind !== "one") fail(line, "text requires exactly one region");
    let value: string;
    try {
      value = JSON.parse(text[1]!);
    } catch {
      return fail(line, "expected a quoted string");
    }
    if (!value.trim()) fail(line, "expected nonempty text");
    return {
      ...base,
      capability: "visible-text",
      operator: "named-region-text",
      expected: { text: value, normalize_whitespace: !target[3]!.startsWith("text-exact ") },
    };
  }
  const inline = /^([\w-]+):\s*(.+?)\s*;?$/.exec(target[3]!);
  if (inline) {
    const [, property, raw] = inline;
    if (/^(x|y|width|height)$/.test(property!) && raw!.startsWith("unchanged")) {
      const stable = /^unchanged(?: tolerance (\d+(?:\.\d+)?)px)?$/.exec(raw!) ?? fail(line, "expected unchanged or unchanged ± 0.5px");
      if (!transition) fail(line, "unchanged requires @from STATE after ACTION");
      if (base.kind !== "one") fail(line, "unchanged requires a single subject");
      return {
        ...base, operator: "stable-geometry", capability: "layout-box",
        expected: { stable_fields: [property!], unit: "css-px", coordinate_frame: "viewport", tolerance: Number(stable[1] ?? 0) },
      };
    }
    if (property === "x" || property === "y")
      fail(line, "unknown value " + JSON.stringify(raw!.split(" ")[0]) + " for " + property + ". Expected unchanged");
    if (property === "visible" || property === "actionable") {
      if (raw !== "true" && raw !== "false") fail(line, "expected " + property + ": true or false");
      return {
        ...base, operator: "element-state", capability: elementStateCapability(property),
        verifier: transition || property === "actionable" ? "browser" : "measure",
        expected: { [property]: raw === "true" },
      };
    }
    if (property === "contents") {
      const sequence = visibleSequence(raw!, line);
      return { ...base, operator: "element-state", capability: elementStateCapability("sequence"), expected: { sequence } };
    }
    const value = styles.property(property!, raw!, line);
    return { ...base, operator: "computed-style", capability: "css-visible", expected: { value, tolerance: 0 } };
  }
  const style = /^matches (\S+)(?: with ([\w-]+) (.+))?$/.exec(target[3]!);
  if (style) {
    const name = style[1]!;
    const value = { ...styles.use(name, line) };
    if (style[2]) compose(value, styles.property(style[2], style[3]!, line), line);
    const expectation = name.startsWith("$") && !style[2] ? { role_ref: name.slice(1) } : { value };
    return { ...base, operator: "computed-style", capability: "css-visible", expected: { ...expectation, tolerance: 0 } };
  }
  const metric = /^([\w-]+) (=|>=|<=|>|<) (\S+)(?: tolerance (\d+(?:\.\d+)?)px)?$/.exec(target[3]!) ?? fail(line, "expected matches or a measurement and bound");
  const expected = range(line, metric[1]!, metric[2]!, metric[3]!, profile);
  if (metric[4]) {
    const tolerance = Number(metric[4]);
    if (expected.unit !== "css-px" || !Number.isFinite(tolerance)) fail(line, "expected a finite tolerance on a pixel measurement");
    expected.tolerance = tolerance;
  }
  return { ...base, operator: "numeric-range", capability: measurementCapability(expected.measurement), expected };
}
