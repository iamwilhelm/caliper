import { sha256Hex } from "../identity";
import type { declaredSubjects } from "./binding";
import { measurements } from "./metrics";
import { singleChain, type selectors } from "./selectors";
import type { Block } from "./source";
import { fail, type Line } from "./style";

type Target = {
  id: string;
  card: "one" | "every";
  // Only CSS can be concatenated with a child selector. Named subjects may be arbitrary locators.
  css?: string;
  parent?: string;
};
type Context = { options: Line[]; cite?: string; target?: Target; row?: { id: string; css?: string } };

function slug(text: string) {
  return text.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(-36) || "element";
}

function at(line: Line, text: string) {
  return { ...line, authored: line.text, text };
}

export function requireSinglePart(line: Line, target: Target, key: string) {
  if (target.card === "one") return;
  const repair = target.css
    ? "remove 'all' from the selector"
    : "replace 'every " + target.id + "' with 'one " + target.id + "' in the assertion, keeping its binding";
  fail(line, key + " needs one match per scope. If the part occurs once per row, " + repair +
    ". Keep the existing row scope or add @within ROW COUNT if missing");
}

// A relation points to a peer in the same selector scope. Only an explicit
// subject reference can denote an existing binding instead of a CSS selector.
export function propertyAssertion(line: Line, key: string, raw: string, target: Target, peer: (css: string) => string) {
  let value = raw;
  if (measurements.has(key) || /^(align-|center-|gap-|above$|below$|left-of$|right-of$|contains$|inside$|spans$|connects$|x$|y$)/.test(key))
    value = value.replace(/\s*±\s*/, " tolerance ").replace(/(^| )\.(\d+)px/g, (_, before, digits) => before + "0." + digits + "px");
  const { card, id } = target;
  const one = card + " " + id + " ";
  if (/^(x|y|width|height)$/.test(key) && value.startsWith("unchanged")) return one + key + ": " + value;
  if (key === "count" && /^(\d+)\s*->\s*(\d+)$/.test(value)) return "count " + id + " " + value.replace(/\s*->\s*/, " -> ");
  if (key === "instances") {
    const [, op, limit] = /^(>=|<=|>|<|=)?\s*(\S+)$/.exec(value) ?? fail(line, "expected instances: >= 1");
    return one + "count " + (op ?? "=") + " " + limit;
  }
  if (key === "spans" || key === "connects") {
    requireSinglePart(line, target, key);
    const [, members, tolerance] = /^(.+?)( tolerance \d+(?:\.\d+)?px)?$/.exec(value)!;
    return (key === "spans" ? "span" : "connects") + " " + id + " " +
      members!.split(",").map(item => peer(item.trim())).join(" ") + (tolerance ?? "");
  }
  if (key === "absent") {
    if (value !== "true") fail(line, "expected absent: true (or count: >= 1 to require presence)");
    return "count " + id + " = 0";
  }
  if (key === "matches" || key === "text" || key === "text-exact") return one + key + " " + value;
  // overflow-x and overflow-y can denote either a CSS keyword or measured excess.
  if (measurements.has(key) && (!/^overflow-[xy]$/.test(key) || /^[<>=\d$]/.test(value))) {
    const [, op, limit, tolerance] = /^(stays |>=|<=|>|<|=)?\s*(\S+)( tolerance \d+(?:\.\d+)?px)?$/.exec(value) ?? fail(line, "expected a measurement such as height: >= 44px");
    if (tolerance && (key === "count" || op === "stays ")) fail(line, "use a pixel tolerance only on a pixel measurement");
    return (key === "count" ? "count " + id : one + key) + " " + (op?.trim() ?? "=") + " " + limit +
      (tolerance ?? "");
  }
  if (key === "center-x" || key === "center-y") key = "align-" + key;
  const exact = /^gap-(above|below|left|right)$/.exec(key);
  if (exact) {
    requireSinglePart(line, target, key);
    const [, gap, selector, tolerance] = /^(\d+(?:\.\d+)?px) from (.+?)( tolerance \d+(?:\.\d+)?px)?$/.exec(value)
      ?? fail(line, "expected a gap such as 8px from surface ± 0.5px");
    const other = peer(selector!);
    const pair = ["above", "left"].includes(exact[1]!) ? other + " " + id : id + " " + other;
    return "order " + (["above", "below"].includes(exact[1]!) ? "y " : "x ") + pair + " gap exact " + gap + (tolerance ?? "");
  }
  const align = /^align-(top|bottom|left|right|center-x|center-y)$/.exec(key);
  if (align || /^(above|below|left-of|right-of|contains|inside)$/.test(key)) {
    requireSinglePart(line, target, key);
    const [, selector, gap, tolerance] = /^(.+?)(?: (\d+(?:\.\d+)?px))?( tolerance \d+(?:\.\d+)?px)?$/.exec(value)!;
    const other = peer(selector!);
    const pair = ["below", "right-of", "inside"].includes(key) ? other + " " + id : id + " " + other;
    const order = /^(above|below|left-of|right-of)$/.test(key);
    if (!order && gap) fail(line, "a minimum gap requires above, below, left-of or right-of");
    const op = align ? "align " + align[1] : order ? "order " + (key.endsWith("-of") ? "x" : "y") : "contains";
    return op + " " + pair + (gap ? " gap " + gap : "") + (tolerance ?? "");
  }
  return one + key + ": " + value;
}

export function checkBlock(scope: Line, line: Line, clauses: string, target: Target, key: string, options: Line[], check: string): Block {
  const identity = [scope.text, options.map(o => o.text).sort(), clauses, check];
  const id = slug(target.css ?? target.id) + "-" + key + "-" + sha256Hex(JSON.stringify(identity)).slice(0, 12);
  // Never reinterpret a citation named "selector" or "attribute" as a declaration.
  return { head: at(line, "@check " + clauses + " " + id), body: [scope, ...options, at(line, check)] };
}

// Lower immediately to the same rule blocks as named checks. No second lookup
// table survives compilation. Generated subjects go through binding validation,
// including the restrictions on text locators used to prove absence.
export function lexicalScopes(blocks: Block[], expand: ReturnType<typeof selectors>, declared: ReturnType<typeof declaredSubjects>) {
  const namedSubjects = new Map(declared.map(({ subject }) => [subject.semantic_id, subject.locator]));
  const generated: ReturnType<typeof declaredSubjects> = [];
  const implicit = new Map<string, string>();
  const result: Block[] = [];
  function bind(line: Line, css: string) {
    const known = implicit.get(css);
    if (known) return known;
    const id = "css-" + slug(css) + "-" + sha256Hex(css).slice(0, 12);
    implicit.set(css, id);
    generated.push({ head: line, body: [], subject: {
      semantic_id: id, locator: css, expected_cardinality: { kind: "one" },
    } });
    return id;
  }
  function cssOf(line: Line, selector: string, parent?: string) {
    const fragment = singleChain(line, expand(line, selector), !!parent);
    return parent ? parent + " " + fragment : fragment;
  }
  function child(line: Line, context: Context): Context {
    const { target, options } = context;
    const cite = /^@cite (\S+)$/.exec(line.text);
    if (cite) {
      if (context.cite) fail(line, "repeated @cite, combine clauses with commas");
      return { ...context, cite: cite[1]! };
    }
    if (/^@(mobile|desktop|measure|browser)$/.test(line.text)) {
      const key = /^@(mobile|desktop)$/.test(line.text) ? "where" : "verify";
      return { ...context, options: [...options, at(line, key + " " + line.text.slice(1))] };
    }
    if (/^@(width|fixture|text-size|viewport|capability|evidence) .+$/.test(line.text))
      return { ...context, options: [...options, at(line, line.text.slice(1))] };
    const each = /^@within ([\w.-]+) ([1-9]\d*)$/.exec(line.text);
    const rows = /^@within ([1-9]\d*) (.+)$/.exec(line.text);
    if (each || rows) {
      if (target) fail(line, "place @within outside the selector");
      const css = rows ? cssOf(line, rows[2]!) : undefined;
      const id = css ? bind(line, css) : each![1]!;
      const n = rows ? rows[1] : each![2];
      if (!Number.isSafeInteger(Number(n))) fail(line, "expected a safe row count");
      return { ...context, row: { id, ...(css && { css }) }, options: [...options, at(line, "within " + id + " " + n)] };
    }
    if (/^@[\w-]+(?:\s|$)/.test(line.text))
      fail(line, "expected @mobile, @desktop, @cite CLAUSE, @measure, @browser or @within NAME COUNT");
    const named = /^(one|every) ([\w.-]+)$/.exec(line.text);
    if (named) {
      if (target) fail(line, "named subjects belong at the outer selector level, use @within NAME COUNT for descendants");
      return { ...context, target: { id: named[2]!, card: named[1] === "one" ? "one" : "every" } };
    }
    if (target && context.row)
      fail(line, "only one parent scope is supported, use a single selector per element under @within and check any container separately");
    if (target && (!target.css || target.card !== "one"))
      fail(line, "use @within NAME COUNT or @within COUNT CSS for repeated or named parents");
    const all = line.text.startsWith("all ");
    // The inventory sees all bound controls before per-row projection. Keep the
    // locator local too, or a button outside these rows would escape inventory.
    const parent = target?.css ?? rowCss(line, context.row);
    const css = cssOf(line, all ? line.text.slice(4) : line.text, parent);
    const next: Target = { id: bind(line, css), css, card: all ? "every" : "one", ...(parent && { parent }) };
    return { ...context, target: next };
  }
  function rowCss(line: Line, row: Context["row"]) {
    if (!row) return;
    return row.css ?? singleChain(line, namedSubjects.get(row.id) ?? fail(line, "unknown subject " + row.id), false);
  }
  function emit(scope: Line, line: Line, { target, cite, options, row }: Context) {
    if (!target) fail(line, "expected a selector block containing property: value");
    const clauses = cite ?? fail(line, "add @cite CLAUSE around this declaration");
    const [, key, value] = /^([\w-]+):\s*(.+)$/.exec(line.text)
      ?? fail(line, "expected property: value under @cite CLAUSE, for example height: >= 44px");
    const check = propertyAssertion(line, key!, value!, target, raw => {
      const named = /^one ([\w.-]+)$/.exec(raw);
      if (named && target.parent && !row) fail(line, "use a sibling CSS selector or @within NAME COUNT for named peers");
      return named?.[1] ?? bind(line, cssOf(line, raw, target.parent ?? rowCss(line, row)));
    });
    // A missing parent cannot make a nested absence pass. Explicit per-row
    // scopes already check their count and project every peer onto that row.
    if (target.parent && !row)
      options = [...options, at(line, "within " + bind(line, target.parent) + " 1")];
    result.push(checkBlock(scope, line, clauses, target, key!, options, check));
  }
  for (const block of blocks) {
    const { head, body } = block;
    if (!/^@(state|from)(?:\s|$)/.test(head.text)) {
      result.push(block);
      continue;
    }
    if (!/^@(state .+|from \S+ after \S+)$/.test(head.text)) fail(head, "expected @state STATES or @from STATE after ACTION");
    if (!body.length) fail(head, "empty scope");
    const scope = at(head, head.text.replace(/^@state /, "in ").replace(/^@from /, "from "));
    // Indentation belongs to the block immediately above it. Siblings always
    // start with the same context, regardless of what the previous one checked.
    const stack: { indent: number; context: Context }[] = [{ indent: body[0]!.indent!, context: { options: [] } }];
    for (const [i, line] of body.entries()) {
      while (stack.length && stack.at(-1)!.indent > line.indent!) stack.pop();
      const frame = stack.at(-1);
      if (!frame || frame.indent !== line.indent) fail(line, "inconsistent indentation in expectation block");
      const next = body[i + 1];
      if (next && next.indent! > line.indent!) stack.push({ indent: next.indent!, context: child(line, frame.context) });
      else emit(scope, line, frame.context);
    }
  }
  return { blocks: result, generated };
}
