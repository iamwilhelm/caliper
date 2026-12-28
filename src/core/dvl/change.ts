import type { Boundary } from "./boundaries";
import type { Binding } from "../schema/binding-schema";
import { err, ok, type Result } from "../result";
import { selectorProblem } from "../validate/locator-tests";

type Target = { readonly subject: string; readonly selector: string };
type Declaration = { readonly property: string; readonly value: string };
export type StyleChange = Target & {
  readonly op: "style";
  readonly boundary?: Boundary;
  readonly pseudo?: "hover" | "focus-visible";
  readonly max_width?: number;
  readonly min_width?: number;
  readonly declarations: readonly Declaration[];
};
export type Change = StyleChange | Target & (
  | { readonly op: "remove" }
  | { readonly op: "append-to"; readonly parent: string; readonly destination: string }
  | { readonly op: "text"; readonly value: string }
  | { readonly op: "attributes"; readonly values: Readonly<Partial<Record<"role" | "tabindex" | "class", string>>> }
);

// A small language for interventions, separate from measured style properties.
// The browser still checks the resulting stylesheet. Unsupported CSS remains
// available under the explicit css escape hatch.
const length = /^(?:0|\d+(?:\.\d+)?(?:px|em|rem|vw|vh|ch|%))$/;
const paint = /^(?:transparent|currentColor|inherit|#(?:[\da-fA-F]{3}|[\da-fA-F]{6})|var\(--[\w-]+(?:,\s*#(?:[\da-fA-F]{3}|[\da-fA-F]{6}))?\))$/;
const color = (v: string) => paint.test(v) || (/^rgb\(\d{1,3},\d{1,3},\d{1,3}\)$/.test(v) &&
  v.slice(4, -1).split(",").every(c => Number(c) <= 255));

function valid(property: string, value: string): boolean {
  const border = /^border(?:-(top|right|bottom|left))?(?:-(color|width|style))?$/.exec(property);
  if (border) {
    const style = /^(?:none|solid|dashed|dotted|double)$/;
    if (border[2] === "color") return color(value);
    if (border[2] === "width") return /^(?:0|\d+(?:\.\d+)?px)$/.test(value);
    if (border[2] === "style") return style.test(value);
    const line = /^(?:0|\d+(?:\.\d+)?px) (\w+) (.+)$/.exec(value);
    return value === "none" || !!(line && style.test(line[1]!) && color(line[2]!));
  }
  switch (property) {
    case "visibility": return /^(visible|hidden|collapse)$/.test(value);
    case "pointer-events": return /^(auto|none)$/.test(value);
    case "box-shadow": {
      const shadow = /^(-?(?:0|\d+(?:\.\d+)?px)) (-?(?:0|\d+(?:\.\d+)?px)) (?:0|\d+(?:\.\d+)?px) (.+)$/.exec(value);
      return value === "none" || !!(shadow && color(shadow[3]!));
    }
    case "background": case "background-color": case "color": return color(value);
    case "outline": {
      const line = /^(\d+(?:\.\d+)?px) solid (.+)$/.exec(value);
      return value === "none" || (line !== null && color(line[2]!));
    }
    case "width": case "height": case "min-width": case "min-height":
      return length.test(value) || value === "auto" || value === "max-content";
    case "max-width": case "max-height": return length.test(value) || value === "none";
    case "margin": case "margin-block": case "margin-inline": case "margin-bottom": case "margin-top": case "margin-right": case "margin-left":
    case "top": case "left": case "right": case "bottom": case "inset":
      return value === "auto" || length.test(value.replace(/^-/, ""));
    case "outline-offset": return /^-?\d+px$/.test(value);
    case "padding-inline": case "padding-block": {
      const lengths = value.split(/ +/);
      return lengths.length <= 2 && lengths.every(v => length.test(v));
    }
    case "padding": case "border-radius": {
      const lengths = value.split(/ +/);
      return lengths.length <= 4 && lengths.every(v => length.test(v));
    }
    case "font-size": case "padding-top": case "padding-bottom": case "padding-left":
    case "padding-right": case "gap": case "row-gap": case "column-gap": return length.test(value);
    case "font-weight": return /^(?:[1-9]00|normal|bold)$/.test(value);
    case "opacity": return /^(?:0(?:\.\d+)?|1)$/.test(value);
    case "order": case "z-index": return /^-?\d+$/.test(value);
    case "display": return /^(?:none|block|inline|inline-block|flex|inline-flex|grid)$/.test(value);
    case "position": return /^(?:static|fixed|relative|absolute|sticky)$/.test(value);
    case "overflow": case "overflow-x": case "overflow-y": return /^(?:auto|scroll|hidden|clip|visible)$/.test(value);
    case "white-space": return /^(?:nowrap|normal|pre-wrap|pre)$/.test(value);
    case "text-overflow": return /^(?:clip|ellipsis)$/.test(value);
    case "flex-direction": return /^(?:row|column)(?:-reverse)?$/.test(value);
    case "flex-shrink": case "flex-grow": return /^\d+$/.test(value);
    case "flex-wrap": return /^(?:wrap|nowrap)$/.test(value);
    default: return false;
  }
}

// Reject shorthand/longhand conflicts in either order. Otherwise a typo
// could turn one of the interventions into a silent no-op.
const expands = new Map<string, readonly string[]>([
  ["gap", ["row-gap", "column-gap"]],
  ["background", ["background-color"]],

  ["overflow", ["overflow-x", "overflow-y"]],
  ["inset", ["top", "right", "bottom", "left"]],
]);

// Logical and physical sides can coincide depending on writing mode.
for (const base of ["padding", "margin"]) {
  const sides = ["top", "bottom", "left", "right"].map(side => base + "-" + side);
  expands.set(base, [...sides, base + "-inline", base + "-block"]);
  expands.set(base + "-inline", sides);
  expands.set(base + "-block", sides);
}
const edges = ["top", "bottom", "left", "right"].map(side => "border-" + side);
const facets = ["color", "width", "style"];
for (const edge of edges) expands.set(edge, facets.map(f => edge + "-" + f));
for (const f of facets) expands.set("border-" + f, edges.map(edge => edge + "-" + f));
expands.set("border", edges.flatMap(edge => expands.get(edge)!));

function overlaps(a: string, b: string) {
  if (a === b) return true;
  if (a.startsWith("border") && b.startsWith("border")) {
    const other = expands.get(b) ?? [b];
    return (expands.get(a) ?? [a]).some(field => other.includes(field));
  }
  return expands.get(a)?.includes(b) || expands.get(b)?.includes(a);
}

function declarations(raw: string): Result<Declaration[], string> {
  const values: Declaration[] = [];
  const errors: string[] = [];
  for (const part of raw.replace(/;$/, "").split(";")) {
    const match = /^([a-z-]+):\s*(.+)$/.exec(part.trim());
    if (!match || !valid(match[1]!, match[2]!)) {
      errors.push("unsupported change declaration " + part.trim());
      continue;
    }
    const property = match[1]!;
    if (values.some(d => overlaps(property, d.property))) errors.push("overlapping change property " + property);
    values.push({ property, value: match[2]! });
  }
  return errors.length ? err(errors.join(". ")) : ok(values);
}

export function parseChange(source: string, binding: Binding): Result<Change, string> {
  const match = /^(?:(through|from) ([1-9]\d*)px )?(change|remove|text|attributes|append-to) ([\w-]+(?:,[\w-]+)*)(?::(hover|focus-visible))?(?: (.+))?$/.exec(source);
  if (!match) return err("expected change, remove, text, attributes, css or script");
  const [, limit, through, op, name, pseudo, raw] = match;
  const subject = name!;
  const names = subject.split(",");
  if (names.length > 1 && (op !== "change" || pseudo))
    return err("use one subject for a DOM change or pseudo-class");
  if (new Set(names).size !== names.length) return err("list each style target only once");
  // Validate each binding independently. A selector list in one binding
  // could silently add an extra target or escape a pseudo-class suffix.
  const selectors: string[] = [];
  for (const id of names) {
    const locator = binding.subjects.find(s => s.semantic_id === id)?.locator;
    if (locator === undefined) return err("unknown subject " + id);
    const problem = selectorProblem(locator, op === "change" ? "style" : "mutation");
    if (problem) return err("expected a single native CSS selector for " + id + ": " + problem);
    selectors.push(locator);
  }
  const selector = selectors.join(",");
  const target = { subject, selector };
  if (op === "change" && raw) {
    if (through && !Number.isSafeInteger(Number(through))) return err("invalid width");
    const movement = /^([xy]): beyond (\d+(?:\.\d+)?)px$/.exec(raw);
    if (movement) {
      if (names.length !== 1) return err("probe each subject and axis in its own movement defect");
      const tolerance = Number(movement[2]);
      if (through || pseudo || !Number.isFinite(tolerance) || tolerance + 0.5 === tolerance)
        return err("use an unqualified subject and a finite movement tolerance");
      const axis = movement[1] === "x" ? "x" : "y";
      const offset = (tolerance + 0.5) + "px";
      return ok({ op: "style", ...target, boundary: { axis, tolerance },
        declarations: [{ property: "translate", value: axis === "x" ? offset + " 0px" : "0px " + offset }] });
    }
    const values = declarations(raw);
    if (!values.ok) return values;
    return ok({ op: "style", ...target, declarations: values.value,
      ...(pseudo === "hover" || pseudo === "focus-visible" ? { pseudo } : {}),
      ...(through && (limit === "from" ? { min_width: Number(through) } : { max_width: Number(through) })) });
  }
  if (through || pseudo) return err("only a style change can be conditional");
  if (op === "append-to" && raw) {
    const destination = binding.subjects.find(s => s.semantic_id === raw)?.locator;
    if (!destination || selectorProblem(destination, "mutation")) return err("append-to needs a bound parent with a stable CSS selector");
    if (destination === selector) return err("a subject cannot contain itself");
    return ok({ op, ...target, parent: raw, destination });
  }
  if (op === "remove" && !raw) return ok({ op, ...target });
  if (op === "text" && raw) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === "string") return ok({ op, ...target, value });
    } catch { /* fall through to the syntax error */ }
    return err("expected quoted replacement text");
  }
  if (op === "attributes" && raw) {
    const values: Record<string, string> = {};
    let rest = raw;
    while (rest) {
      const attr = /^(role|tabindex|class)="([^"]*)"(?: +|$)/.exec(rest);
      if (!attr) return err('expected role, tabindex or class with a quoted value');
      const key = attr[1]!;
      if (Object.hasOwn(values, key)) return err("duplicate attribute " + key);
      if (key === "tabindex" && !/^-?\d+$/.test(attr[2]!)) return err("tabindex requires an integer");
      values[key] = attr[2]!;
      rest = rest.slice(attr[0].length);
    }
    return ok({ op, ...target, values });
  }
  return err("invalid " + op + " operands");
}

export function changeCss(change: StyleChange): string {
  const target = change.selector + (change.pseudo ? ":" + change.pseudo : "");
  const css = target + "{" + change.declarations.map(d => d.property + ":" + d.value + " !important").join(";") + "}";
  if (change.min_width) return "@media (min-width:" + change.min_width + "px){" + css + "}";
  return change.max_width ? "@media (max-width:" + change.max_width + "px){" + css + "}" : css;
}
