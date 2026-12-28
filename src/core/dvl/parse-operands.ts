import type { Profile } from "../schema/profile-schema";
import { range } from "./assertion";
import type { Result } from "../result";
import type { SchemaError } from "../schema/decode";
import * as Schema from "effect/Schema";
import { ObservationCapability, VerifierKind } from "../enums";
import { elementStateCapability, elementStateKeys } from "../operators/element-state";
import { decodeWith } from "../schema/decode";
import { CitationSchema, ExpectedSchema, ForEachSchema, RuleApplicabilitySchema, RuleSubjectSchema, type Declaration } from "./operands";
import { compose, fail, parseLiteral, roleOf, type Line, type Style, type StyleScope } from "./style";

// Only the individual literals are untrusted. The parser constructs the declaration.
const citation = decodeWith(Schema.Array(CitationSchema));
const scope = decodeWith(RuleApplicabilitySchema);
const subjects = decodeWith(Schema.Array(RuleSubjectSchema));
const each = decodeWith(ForEachSchema);
const expected = decodeWith(ExpectedSchema);
const verifier = decodeWith(Schema.Enums(VerifierKind));
const capability = decodeWith(Schema.Enums(ObservationCapability));

export function declarationOf(
  input: {
    rule_id: string;
    operator: { id: string; version: string };
    cites: unknown;
    applicability: unknown;
    subjects: unknown;
    for_each?: unknown;
    expected: unknown;
    capability_required: unknown;
    verifier_kind: unknown;
  },
  line: Line,
): Declaration {
  function literal<T>(result: Result<T, SchemaError>): T {
    if (!result.ok) return fail(line, result.error.path + ": " + result.error.message);
    return result.value;
  }
  return {
    rule_id: input.rule_id,
    operator: input.operator,
    cites: literal(citation(input.cites)),
    subjects: literal(subjects(input.subjects)),
    applicability: literal(scope(input.applicability)),
    expected: literal(expected(input.expected)),
    capability_required: literal(capability(input.capability_required)),
    verifier_kind: literal(verifier(input.verifier_kind)),
    ...(input.for_each === undefined ? {} : { for_each: literal(each(input.for_each)) }),
  };
}

function expectations(id: string, namedStyle: (name: string, line: Line) => Style) {
  const args = new Map<string, unknown>();
  let usesStyle = false;
  return {
    add(field: string, value: unknown, line: Line) {
      const key = field.replaceAll("-", "_");
      if (key === "style") {
        if (id !== "computed-style" || typeof value !== "string") fail(line, "expected a named style for computed-style");
        if ([...args.keys()].some(k => k !== "tolerance")) fail(line, "a named style only accepts a tolerance");
        args.set("value", namedStyle(value, line));
        usesStyle = true;
        return;
      }
      if (usesStyle && key !== "tolerance") fail(line, "a named style only accepts a tolerance");
      if (args.has(key)) fail(line, "duplicate expectation " + key);
      args.set(key, value);
    },
    value: () => Object.fromEntries(args),
  };
}

// A grouped appearance is one assertion, but each declaration has an
// independent source position and an independent spelling or unit error.
export class AppearanceErrors extends Error {
  constructor(readonly issues: readonly { line: Line; error: Error }[]) {
    super(issues.map(issue => issue.error.message).join("\n"));
  }
}

// Version 1 fixes the defaults. Do not pick the latest version of an operator.
// Composite literals are still checked by the operator's own operand schema.
export function structured(
  line: Line, operands: Line[], styles: StyleScope,
  cite: (ref: string) => { id: string },
  profile: Profile,
) {
  const [, id, rest] = /^assert ([\w-]+)(?: (.+))?$/.exec(line.text) ?? fail(line, "expected assert OPERATOR [CARD SUBJECT ...]");
  const words = rest?.split(/ +/) ?? [];
  const subjects = [];
  for (let i = 0; i < words.length; i += 2) {
    const kind = words[i]!;
    const semantic_id = words[i + 1] ?? fail(line, "expected CARD SUBJECT");
    const cardinality = /^[1-9]\d*$/.test(kind) ? { kind: "exactly", n: Number(kind) } : { kind: kind === "every" ? "at-least-one" : kind };
    subjects.push({ semantic_id, cardinality });
  }
  const args = expectations(id!, styles.use);
  const values: Style = {};
  const issues: { line: Line; error: Error }[] = [];
  // Missing line decisions stay missing. The operator diagnoses them on this
  // claim, just as it does for the literal form.
  const decisions = new Map<string, unknown>();
  function decision(name: string, value: unknown, item: Line) {
    const key = name.replaceAll("-", "_");
    if (decisions.has(key)) fail(item, "duplicate line decision " + name);
    decisions.set(key, value);
  }
  // Missing roles normally invalidate one claim during profile resolution.
  // If syntax errors prevent that pass, report the role alongside them.
  let role: { name: string; line: Line; index: number } | undefined;
  function addField(item: Line) {
    const [, key, raw] = /^([\w-]+) (.+)$/.exec(item.text) ?? fail(item, "expected FIELD VALUE");
    if (key === "tolerance") {
      const tolerance = Number(raw);
      if (!Number.isFinite(tolerance) || tolerance < 0) fail(item, "expected a nonnegative tolerance such as 0.5px");
      args.add(key, tolerance, item);
      return;
    }
    const value = parseLiteral(raw!, item);
    args.add(key!, value, item);
    if (id === "computed-style" && key === "role-ref" && typeof value === "string")
      role = { name: value, line: item, index: issues.length };
  }
  for (const item of operands) {
    const css = /^css ([\w-]+) (.+)$/.exec(item.text);
    if (id === "computed-style") {
      try {
        if (css) compose(values, styles.property(css[1]!, css[2]!, item), item);
        else addField(item);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        issues.push({ line: { ...item, designProperty: css?.[1] ?? item.authored?.split(":")[0] ?? "matches" }, error });
      }
      continue;
    }
    if (id === "line" && item.text.startsWith("parts ")) {
      decision("parts", parseLiteral(item.text.slice(6), item), item);
      continue;
    }
    if (id === "line" && item.text.startsWith("unclaimed ")) {
      for (const key of item.text.slice(10).split(/ +/)) decision(key, "unclaimed", item);
      continue;
    }
    if (id === "line" && item.text.startsWith("claim ")) {
      const [, key, refs, raw] = /^claim ([\w-]+) (\S+)(?: (.+))?$/.exec(item.text) ?? fail(item, "expected claim NAME CLAUSES [PARAMETERS]");
      const params = raw ? parseLiteral(raw, item) : {};
      if (!params || typeof params !== "object" || Array.isArray(params) || Object.hasOwn(params, "cites")) fail(item, "expected claim parameters without cites");
      decision(key!, { cites: refs!.split(",").map(ref => cite(ref).id), ...params }, item);
      continue;
    }
    if (id === "spatial-relation") {
      const pair = /^(contains|disjoint) (x|y)$/.exec(item.text);
      const order = /^order (x|y) gap (-?\d+(?:\.\d+)?)px\.\.(-?\d+(?:\.\d+)?)px$/.exec(item.text);
      if (pair || order) {
        const a = subjects[0]?.semantic_id;
        const b = subjects[1]?.semantic_id;
        if (subjects.length !== 2 || a === b) fail(item, "a relation requires two distinct subjects");
        const relation = order
          ? { kind: "order", axis: order[1], before: a, after: b, min_gap: Number(order[2]), max_gap: Number(order[3]) }
          : pair![1] === "contains"
            ? { kind: "contains", axis: pair![2], outer: a, inner: b }
            : { kind: "disjoint", axis: pair![2], a, b };
        args.add("relation", relation, item);
        continue;
      }
    }
    const interval = /^([\w-]+) (\S+)\.\.(\S+)$/.exec(item.text);
    const metric = /^([\w-]+) (=|>=|<=|>|<) (\S+)$/.exec(item.text);
    const presence = /^count (\d+) -> (\d+)$/.exec(item.text);
    const attribute = /^attribute ([\w-]+) (changed|unchanged)$/.exec(item.text);
    if (interval && id === "numeric-range") {
      const { tolerance: _zero, ...lower } = range(item, interval[1]!, ">=", interval[2]!, profile, true);
      const upper = range(item, interval[1]!, "<=", interval[3]!, profile, true);
      if (typeof lower.min === "number" && typeof upper.max === "number" && lower.min > upper.max)
        fail(item, "range minimum exceeds maximum");
      // A count interval may bracket a whole value with non-integral limits.
      if (lower.unit === "count" && typeof lower.min === "number" && typeof upper.max === "number" && Math.ceil(lower.min) > upper.max)
        fail(item, "the interval must contain a whole count");
      for (const [key, value] of Object.entries(lower)) args.add(key, value, item);
      args.add("max", upper.max, item);
    } else if (metric && id === "numeric-range") {
      const { tolerance: _zero, ...fields } = range(item, metric[1]!, metric[2]!, metric[3]!, profile);
      for (const [key, value] of Object.entries(fields)) args.add(key, value, item);
    } else if (presence && id === "presence-transition") {
      args.add("before_count", Number(presence[1]), item);
      args.add("after_count", Number(presence[2]), item);
    } else if (attribute && id === "attribute-transition") {
      args.add("attribute_name", attribute[1], item);
      args.add("attribute_change", attribute[2], item);
    } else {
      addField(item);
    }
  }
  if (issues.length) {
    if (role) {
      try { roleOf(profile, role.name, role.line); }
      catch (error) {
        if (!(error instanceof Error)) throw error;
        issues.splice(role.index, 0, { line: role.line, error });
      }
    }
    throw new AppearanceErrors(issues);
  }
  if (Object.keys(values).length) args.add("value", values, line);
  if (decisions.size) args.add("line", Object.fromEntries(decisions), line);
  const geometry = id === "spatial-relation" || id === "stable-geometry";
  const presence = id === "presence-transition" || id === "attribute-transition";
  const text = id === "closed-outline" || id === "accessibility-outline" || id === "named-region-text";
  const expected = {
    ...(geometry && { unit: "css-px" }),
    ...((geometry || id === "same-as") && { coordinate_frame: "viewport" }),
    ...((geometry || id === "same-as" || id === "numeric-range" || id === "computed-style") && { tolerance: 0 }),
    ...args.value(),
  };
  const predicate = id === "element-state" && elementStateKeys.find(key => Object.hasOwn(expected, key));
  const capability = predicate ? elementStateCapability(predicate) : presence ? "presence" : text ? "visible-text" : "layout-box";
  return { operator: id!, subjects, expected, capability };
}

// Operators with structured operands (e.g. a sequence of named regions) share one
// long form. Each operand is a literal. There is no whole-rule or document literal.
export function operatorBlock(
  head: Line,
  body: Line[],
  consumer: string,
  bound: (id: string, line: Line) => void,
  styles: StyleScope,
  cite: (ref: string) => { id: string; revision: string },
  profile: Profile,
): Declaration {
  const match = /^assert (\S+) ([\w-]+)@(\S+) (\S+) (\S+)$/.exec(head.text) ?? fail(head, "expected assert ID OPERATOR@VERSION VERIFIER CAPABILITY");
  const [, rule_id, id, version, verifier_kind, capability_required] = match;
  const cites: { id: unknown; revision: unknown }[] = [];
  const subjects = [];
  const scope = new Map<string, unknown>();
  const args = expectations(id!, styles.use);
  const fields: Line[] = [];
  let each: unknown;
  for (const line of body) {
    const pinned = /^cite ([\w.:-]+)$/.exec(line.text);
    if (pinned) {
      cites.push(cite(pinned[1]!));
      continue;
    }
    const citation = /^cite ("(?:[^"\\]|\\.)*") (.+)$/.exec(line.text);
    if (citation) {
      cites.push({ id: parseLiteral(citation[1]!, line), revision: parseLiteral(citation[2]!, line) });
      continue;
    }
    const subject = /^subject (\S+) (.+)$/.exec(line.text);
    if (subject) {
      const kind = subject[1]!;
      const semantic_id = parseLiteral(subject[2]!, line);
      if (typeof semantic_id !== "string") fail(line, "expected a quoted subject name");
      bound(semantic_id, line);
      subjects.push({ semantic_id, cardinality: /^\d+$/.test(kind) ? { kind: "exactly", n: Number(kind) } : { kind } });
      continue;
    }
    if (line.text.startsWith("field ")) {
      fields.push({ ...line, text: line.text.slice(6) });
      continue;
    }
    const arg = /^expect ([\w-]+) (.+)$/.exec(line.text);
    if (arg) {
      args.add(arg[1]!, parseLiteral(arg[2]!, line), line);
      continue;
    }
    const option = /^(within|fixture|where|viewport|width|text-size|in|transition) (.+)$/.exec(line.text) ?? fail(line, "unknown assertion argument");
    const value = parseLiteral(option[2]!, line);
    if (option[1] === "within") {
      if (each !== undefined) fail(line, "duplicate scope");
      each = value;
      continue;
    }
    const key =
      option[1] === "in"
        ? Array.isArray(value) || value === "all"
          ? "states"
          : "state"
        : option[1] === "fixture"
          ? "fixture_id"
          : option[1]!.replaceAll("-", "_");
    if (scope.has(key) || (["state", "states", "transition"].includes(key) && ["state", "states", "transition"].some((k) => scope.has(k))))
      fail(line, "duplicate scope " + key);
    scope.set(key, value);
  }
  if (!cites.length) fail(head, "missing citation");
  const expected = fields.length
    ? structured({ ...head, text: ["assert", id, ...subjects.flatMap(s =>
      ["n" in s.cardinality ? s.cardinality.n : s.cardinality.kind, s.semantic_id])].join(" ") },
      fields, styles, ref => cites.some(c => c.id === ref) ? { id: ref } : cite(ref), profile).expected
    : args.value();
  return declarationOf(
    {
      rule_id: rule_id!,
      operator: { id: id!, version: version! },
      verifier_kind,
      capability_required,
      cites,
      subjects,
      applicability: { consumer, ...Object.fromEntries(scope) },
      ...(each === undefined ? {} : { for_each: each }),
      expected,
    },
    head,
  );
}
