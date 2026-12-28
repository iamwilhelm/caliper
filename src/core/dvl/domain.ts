import { OperatorId } from "../enums";
import { LINE_CLAIMS } from "../operators/line-shape";
import { UNIT_FOR } from "../operators/numeric-range";
import { visibleSequence } from "./assertion";
import { measurements } from "./metrics";
import { fail, type Line } from "./style";
import { declaration, type Node } from "./syntax";
import { textDeclaration } from "./text-declarations";

const forms = {
  range: OperatorId.NumericRange, appearance: OperatorId.ComputedStyle,
  layout: OperatorId.SpatialRelation, geometry: OperatorId.StableGeometry,
  presence: OperatorId.PresenceTransition, attribute: OperatorId.AttributeTransition,
  outline: OperatorId.ClosedOutline, accessibility: OperatorId.AccessibilityOutline,
  region: OperatorId.RegionEquality, text: OperatorId.NamedRegionText,
  element: OperatorId.ElementState, line: OperatorId.Line, "same-as": OperatorId.SameAs,
} as const;
type Form = keyof typeof forms;

const list = (value: string) => value.split(",").map(s => s.trim());
function lineDecision(line: Line, key: string, value: string) {
  if (key === "parts") {
    const parts = list(value).map(part => {
      const [, subject, floor, count] = /^([\w.-]+)(?: (\d+(?:\.\d+)?)px)?(?: where-shown ([1-9]\d*))?$/.exec(part)
        ?? fail(line, "expected parts: icon, title 32px, tag where-shown 2");
      if (!floor && !count) return subject;
      return { subject, ...(floor && { floor: Number(floor) }), ...(count && { where_it_shows: { count: Number(count) } }) };
    });
    return "parts " + JSON.stringify(parts);
  }
  if (key === "unclaimed") return "unclaimed " + list(value).join(" ");
  if (!LINE_CLAIMS.some(name => name.replaceAll("_", "-") === key)) fail(line, "unknown line property " + key);
  const [, refs, args] = /^(\S+)(?: (.*))?$/.exec(value)!;
  const claim = "claim " + key + " " + refs;
  if (!args) return claim;
  if (args.startsWith("{")) return claim + " " + args;
  let params;
  if (key === "equal") {
    const [, of, parts] = /^(width|height|font-size) of (.+)$/.exec(args) ?? fail(line, "expected equal: C1 width of a, b");
    params = { of: of!.replace("-", "_"), parts: list(parts!) };
  } else if (key === "gives-way") params = { order: list(args) };
  else if (key === "starts-at") params = { part: args };
  else if (key === "hides-only-when-not-fit") {
    const [, parts, within] = /^(.+) within (\S+)$/.exec(args) ?? fail(line, "expected hides-only-when-not-fit: C1 a, b within row");
    params = { parts: list(parts!), within };
  } else if (key === "nearer-than") {
    const [, nearer, than] = /^(.+) than (.+)$/.exec(args) ?? fail(line, "expected nearer-than: C1 a, b than b, c");
    params = { nearer: list(nearer!), than: list(than!) };
  } else fail(line, "expected only citations for " + key);
  return claim + " " + JSON.stringify(params);
}

// Composite assertions express one indivisible fact with several properties.
// Keep each operand's location for independent diagnostics and evidence spans.
function operand(kind: Form, { line, key, value }: ReturnType<typeof declaration>) {
  // Canonical numbers give equivalent assertions the same ID. Defer invalid
  // values to the operand pass so they cannot hide errors in nearby properties.
  if (key === "tolerance") {
    const number = /^(?:\d+|\d*\.\d+)(?:px)?$/.test(value) ? Number(value.replace(/px$/, "")) : NaN;
    return "tolerance " + number;
  }
  if (kind === "line" && key !== "line") return lineDecision(line, key, value);
  if (kind === "range" && measurements.has(key)) {
    const bound = value.replace(/^(>=|<=|>|<|=)\s*/, "$1 ");
    return key + " " + (/^[<>=]/.test(bound) || bound.includes("..") ? bound : "= " + bound);
  }
  if (kind === "appearance") {
    if (key === "matches") return value.startsWith("$") ? "role-ref " + JSON.stringify(value.slice(1)) : "style " + JSON.stringify(value);
    if (!["value", "role-ref", "style"].includes(key)) return "css " + key + " " + value;
  }
  if (kind === "element" && key === "contents") return "sequence " + JSON.stringify(visibleSequence(value, line));
  if (kind === "attribute" && /^(changed|unchanged)$/.test(value)) return "attribute " + key + " " + value;
  if (kind === "presence" && key === "count") return "count " + value.replace(/\s*->\s*/, " -> ");
  if (kind === "layout" && /^gap-[xy]$/.test(key)) return "order " + key.slice(-1) + " gap " + value;
  if (kind === "same-as" && key === "state") return "same-as " + JSON.stringify({ state: value });
  if ((kind === "same-as" || kind === "geometry") && key === "unchanged") return "stable-fields " + JSON.stringify(list(value));
  return key + " " + value;
}

export function domainKind(text: string) {
  const name = text.split(" ")[0]!.slice(1);
  return text.startsWith("@") && (Object.hasOwn(forms, name) || name === "operator");
}

export function domain(node: Node, subject: (id: string) => void) {
  const { line, children } = node;
  const raw = /^@operator ([\w-]+)@(\S+)(?: (.+))?$/.exec(line.text);
  const kind = line.text.split(" ")[0]!.slice(1) as Form;
  if (!raw && !Object.hasOwn(forms, kind)) fail(line, "expected an assertion such as @range control { height: 44px; }");
  if (!children || (!raw && !children.length)) fail(line, "expected assertion properties");
  const id = raw?.[1] ?? forms[kind];
  const names = raw ? raw[3] : line.text.slice(kind.length + 2);
  if (names && (kind === "line" || kind === "accessibility" || kind === "region" || kind === "outline"))
    fail(line, "name subjects in the assertion body");
  const targets = names ? list(names).map(item => {
    const [, card, name] = /^(?:(one|every|absent|at-least-one|[1-9]\d*) )?([\w.-]+)$/.exec(item)
      ?? fail(line, "expected comma-separated subjects, e.g. header, every row");
    subject(name!);
    return { card: card ?? "one", name: name! };
  }) : [];
  if (kind === "range") {
    const metric = children.map(child => measurements.get(child.line.text.split(":")[0]!.trim())).find(m => m !== undefined);
    const tolerance = children.find(child => /^tolerance\s*:.*px$/.test(child.line.text));
    if (tolerance && metric && UNIT_FOR[metric] !== "css-px")
      fail(tolerance.line, "use a unitless tolerance for " + UNIT_FOR[metric]);
  }
  const check = ["assert", id, ...targets.flatMap(t => [t.card, t.name])].join(" ");
  const operands = kind === "outline" || kind === "accessibility" || kind === "region"
    ? [textDeclaration(kind, node, subject)]
    : children.map(child => {
      const prop = declaration(child);
      return { ...child.line, authored: child.line.text, text: raw ? prop.key + " " + prop.value : operand(kind, prop) };
    });
  return { check, operands, id, targets, version: raw?.[2] ?? "1", literal: !!raw };
}
