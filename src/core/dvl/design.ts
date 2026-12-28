import type { Profile } from "../schema/profile-schema";
import { diagnostic, type DesignDiagnostic } from "./design-syntax";
import { measurements } from "./metrics";
import { lintBlocks } from "./lint-design";
import { declaration, parseSheet, type Node } from "./syntax";
import { designSupport, domainBlock, readProperty, standaloneBlock, ruleRow, cssBlock } from "./design-rules";
import { domainKind } from "./domain";
import { checkBlock, requireSinglePart } from "./scoped";
import type { Block } from "./source";
import { fail, styleNames, type Line } from "./style";

export type { DesignDiagnostic } from "./design-syntax";
type Context = {
  cite?: string;
  verify?: "measure" | "browser";
  scope?: Line;
  defaults?: Line[];
  layout?: "mobile" | "desktop";
  within?: { subject: string; count: number };
  targets?: { id: string; card: "one" | "every" }[];
};
const name = /^[a-zA-Z_][\w.-]*$/;
const names = (s: string) => s.split(",").map(n => n.trim());
const properties = [...styleNames, ...measurements.keys(), "visible", "actionable", "text", "text-exact", "contents", "absent",
  "align-left", "align-right", "align-top", "align-bottom", "center-x", "center-y", "below", "above", "left-of", "right-of",
  "gap-above", "gap-below", "gap-left", "gap-right", "contains", "inside", "x", "y", "matches", "instances", "spans", "connects", "span-x", "movement", "content", "visible-text", "content-order", "visible-order"];

// Suggest a close spelling only. Never silently reinterpret a typo.
function closest(word: string, choices: Iterable<string>) {
  if (word.length > 80) return;
  let best: string | undefined;
  let limit = 3;
  for (const s of choices) {
    if (Math.abs(s.length - word.length) >= limit) continue;
    const row = Array.from({ length: s.length + 1 }, (_, i) => i);
    for (const [i, ch] of [...word].entries()) {
      let previous = i;
      row[0] = i + 1;
      for (let j = 1; j <= s.length; j++) {
        const diagonal = previous;
        previous = row[j]!;
        row[j] = Math.min(diagonal + Number(ch !== s[j - 1]), previous + 1, row[j - 1]! + 1);
      }
    }
    if (row[s.length]! < limit) { best = s; limit = row[s.length]!; }
  }
  return best;
}

export function correction(message: string, property: string) {
  if (message.includes("@rows")) return "Use @cite C1 { @rows ready within item 1, open within entry 2 { ... } } instead of nesting @rows inside @state.";
  if (property === "span-x") return "Use two subject names, e.g. span-x: first to last ± 0.5px; or a single containing subject.";
  if (property === "movement") return "Use movement: unchanged ± 0.5px; on a transition, with the approved tolerance.";
  if (message.includes("repeated evidence kind")) return "Use one @measure or @browser scope per assertion. Separate them as siblings.";
  if (message.includes("nested subjects")) return "Write the subjects side by side. Use a peer name as the value of a relation.";
  const axis = /for (x|y)\. Expected unchanged/.exec(message);
  if (axis) return "Try " + axis[1] + ": unchanged ± 0.5px; with the approved tolerance.";
  if (message.includes("unknown style property")) {
    const match = closest(/unknown style property ([\w-]+)/.exec(message)?.[1] ?? property, properties);
    if (match && measurements.has(match) && !styleNames.includes(match))
      return "Try " + match + ": VALUE; on the subject or inside @range.";
    return match ? "Try " + match + ": VALUE." : "Use a supported property such as color, font-size or height.";
  }
  if (message.includes("malformed directive @each")) return "Inside a citation use @state a, b { ... }. Place @each at the top level.";
  if (message.includes("repeated option")) return "Set this once on the enclosing scope or the state. Separate conflicting scopes.";
  if (message.includes("one declaration per pinned rule")) return "Remove @rule and group the subject properties inside @cite C1 { ... }. Each declaration gets its own ID.";
  if (message.includes("cite the requirement once")) return "Inside @cite C1, write @rule NAME { ... } without another citation.";
  if (message.includes("choose exact")) return 'Inside @outline use word: "Save"; or integer: record body.line; for one number.';
  if (message.includes("unknown style ")) return "Define the named @style first or correct the name in matches: NAME.";
  if (message.includes("minimum exceeds")) return "Put the smaller bound first, e.g. width: 20px..40px.";
  if (message.includes("nonnegative tolerance")) return "Use tolerance: 0.5px; or another nonnegative value.";
  if (message.includes("unitless tolerance")) return "Use tolerance: 0 or another number without units.";
  if (message.includes("unknown subject")) return "Bind this semantic subject to a locator or correct its spelling.";
  if (message.includes("unknown state")) return "Declare this state in the fixture or correct the state name.";
  if (message.includes("unknown action")) return "Bind the action to a trigger and its destination state.";
  if (message.includes("unknown profile role")) return "Supply the approved profile defining this role or use a literal.";
  if (message.includes("transition") || message.includes("@from")) return "Write @from STATE after ACTION { ... } around this declaration.";
  if (property === "opacity") return "Use a number from 0 to 1, such as opacity: 0.7.";
  if (property === "text" || property === "text-exact") return 'Use a quoted string such as text: "Save".';
  if (property === "letter-spacing") return "Write letter-spacing in em, for example letter-spacing: 0.02em.";
  if (message.includes("sRGB")) return "Use an sRGB color such as #402900 or transparent.";
  if (message.includes("conflicting expectations")) return "Use compatible constraints or disjoint states. Later declarations cannot override earlier ones.";
  if (message.includes("duplicate rule")) return "Remove the duplicate declaration or combine its citations.";
  if (property.startsWith("gap-")) return "Use a gap and reference such as gap-above: 8px from surface ± 0.5px.";
  if (message.includes("px") || message.includes("measurement")) return "Use a pixel length such as " + property + ": 8px.";
  if (message.includes("count")) return "Use a nonnegative integer such as count: 1.";
  if (message.includes("text") || message.includes("string")) return 'Use a quoted string such as text: "Save".';
  if (message.includes("expected ")) return "Use the indicated form for " + property + ".";
  return "Check " + property + " against its subject and expected value.";
}

function context(line: Line, parent: Context, subject: (id: string) => void): Context {
  const s = line.text;
  if (s === "@measure" || s === "@browser") {
    if (parent.verify) fail(line, "repeated evidence kind");
    return { ...parent, verify: s === "@measure" ? "measure" : "browser" };
  }
  if (s === "@mobile" || s === "@desktop") {
    if (parent.layout) fail(line, "repeated layout");
    return { ...parent, layout: s === "@mobile" ? "mobile" : "desktop" };
  }
  if (s.startsWith("@cite ")) {
    const refs = names(s.slice(6));
    if (parent.cite || new Set(refs).size !== refs.length || refs.some(ref => !/^[\w.:-]+(?:@[\w.-]+)?$/.test(ref))) fail(line, "expected unique citations");
    return { ...parent, cite: refs.join(",") };
  }
  if (s.startsWith("@state ") || s.startsWith("@from ")) {
    if (parent.scope) fail(line, "repeated state or transition");
    const list = /^@state \[(.*)\]$/.exec(s);
    const states = names(list?.[1] ?? s.slice(7)).map(item => item.replace(/^"([\w. -]+)"$/, "$1"));
    if (s.startsWith("@state ") ? states.some(n => !/^(?:@[\w-]+|[\w.-]+(?: +[\w.-]+)*)$/.test(n)) || new Set(states).size !== states.length
      : !/^@from [\w.-]+ after [\w.-]+$/.test(s)) fail(line, "expected @state NAME or @from STATE after ACTION");
    return { ...parent, scope: { ...line, text: s.startsWith("@state ") ? "in " + (list ? "[" + states.join(",") + "]" : states.join(",")) : s.slice(1) } };
  }
  const row = /^@within ([\w.-]+) ([1-9]\d*)$/.exec(s);
  if (row) {
    if (parent.within || !Number.isSafeInteger(Number(row[2]))) fail(line, "expected one row scope with a positive integer count");
    subject(row[1]!);
    return { ...parent, within: { subject: row[1]!, count: Number(row[2]) } };
  }
  if (s.startsWith("@")) fail(line, "unknown or malformed directive " + s);
  if (parent.targets) fail(line, "nested subjects are ambiguous");
  const targets = names(s).map(item => {
    const every = item.startsWith("every ");
    const id = item.replace(/^(one|every) +/, "");
    subject(id);
    return { id, card: every ? "every" as const : "one" as const };
  });
  return { ...parent, targets };
}

const emptyProfile: Profile = {
  schema_version: "1", profile_id: "unbound", profile_version: "unbound", roles: {}, transcriptions: [],
  source: { document_id: "unbound", document_revision: "unbound" },
};

function options(at: Line, { layout, verify, within, defaults }: Context) {
  const result: Line[] = [...(defaults ?? [])];
  function inherit(text: string) {
    if (!defaults?.some(d => d.text === text)) result.push({ ...at, text });
  }
  if (layout) inherit("where " + layout);
  if (verify) inherit("verify " + verify);
  if (within) inherit("within " + within.subject + " " + within.count);
  return result;
}

// Text properties use the existing outline evaluator. In particular,
// complete order and containment cannot degrade to substring matching.
function contentParts(at: Line, ctx: Context, key: string, value: string) {
  const capability = "capability " + (key.startsWith("visible-") ? "visible-text" : "css-visible");
  const opts = options(at, ctx);
  const explicit = opts.find(o => o.text.startsWith("capability "));
  if (explicit && explicit.text !== capability) fail(at, "remove the conflicting capability or choose the matching text property");
  if (!explicit) opts.push({ ...at, text: capability });
  const field = (text: string) => ({ line: { ...at, text } });
  let parts: Node[];
  if (key.endsWith("-order")) {
    const ids = names(value);
    if (ids.length < 2 || ids.some(id => !name.test(id)) || new Set(ids).size !== ids.length)
      fail(at, "list the complete ordered contents, e.g. content-order: heading, body, note;");
    parts = ids.map(id => field("some-text: " + id));
  } else {
    const [, mode, source] = /^(word|exact|integer|lacks|numbers) (.+)$/.exec(value.startsWith('"') ? "exact " + value : value)
      ?? fail(at, 'use content: exact record body.title; or visible-text: word "Open";');
    if (!/^(?:"|record |fixture |\[\])/.test(source!)) fail(at, "use a record field, fixture field or approved quotation");
    parts = [field(mode + ": " + source)];
  }
  return { field, parts, opts };
}

function read(nodes: Node[], diagnostics: DesignDiagnostic[], standalone = false) {
  const subjects = new Set<string>();
  const blocks: Block[] = [];
  const support: Block[] = [];
  const ids = new Set<string>();
  let declared = false;
  let started = false;
  function subject(line: Line, id: string) {
    if (!name.test(id)) fail(line, "expected a semantic subject name, got " + id);
    if (declared && !subjects.has(id)) fail(line, "undeclared subject " + id);
    subjects.add(id);
    return id;
  }
  function problem(at: Line, error: unknown, fallback?: string) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/^.*?line \d+ \(.*?\): /, "");
    const typo = /^undeclared subject (.*)$/.exec(message);
    const candidate = typo && closest(typo[1]!, subjects);
    const key = at.designProperty ?? /^([\w-]+):/.exec(at.authored ?? at.text)?.[1] ?? "assertion";
    if (/^content:\s*nonempty$/.test(at.text))
      fallback = "For a complete sequence use content-order on its parent. Each named part must have nonempty content.";
    const suggestion = typo ? candidate ? "Try " + candidate + "." : "Add this name to @subjects or correct it."
      : fallback ?? correction(message, key);
    const issue = diagnostic(at, message, suggestion);
    // A single declaration can fan out to several subjects.
    if (!diagnostics.some(d => d.line === issue.line && d.column === issue.column && d.message === message)) diagnostics.push(issue);
  }
  function property(node: Node, ctx: Context) {
    const at = node.line;
    const { targets, scope, cite } = ctx;
    if (!scope || !cite || !targets)
      return problem(at, "missing " + (!scope ? "state" : !cite ? "citation" : "subject"),
        "Nest the declaration in @cite C1 { @state NAME { SUBJECT { ... } } }.");
    const { key, value } = declaration(node);
    // Compound declarations expand before ID generation. A stable position
    // still needs two independent measurements, verdicts and defect targets.
    const emit = (key: string, value: string) => property({ line: { ...at, text: key + ": " + value } }, ctx);
    if (key === "movement") {
      if (!/^unchanged(?:\s*±\s*(?:\d*\.)?\d+px)?$/.test(value))
        fail(at, "use movement: unchanged ± 0.5px; for both axes");
      emit("x", value);
      emit("y", value);
      return;
    }
    if (key === "span-x") {
      const [, left, right, tolerance = ""] = /^([a-zA-Z_][\w.-]*)(?: to ([a-zA-Z_][\w.-]*))?(\s*±\s*(?:\d*\.)?\d+px)?$/.exec(value)
        ?? fail(at, "use span-x: container; or span-x: first to last ± 0.5px;");
      emit("align-left", left + tolerance);
      emit("align-right", (right ?? left) + tolerance);
      return;
    }
    if (["content", "visible-text", "content-order", "visible-order"].includes(key)) {
      const { field, parts, opts } = contentParts(at, ctx, key, value);
      for (const target of targets) {
        requireSinglePart(at, target, key);
        blocks.push(domainBlock({ line: { ...at, text: "@outline" }, children: [field("of: " + target.id), ...parts] },
          scope, cite, opts, subject));
      }
      return;
    }
    for (const target of targets) {
      try {
        const check = readProperty(at, key, value, target, subject);
        const block = checkBlock(scope, { ...at, designProperty: key }, cite, target, key, options(at, ctx), check);
        if (ids.has(block.head.text)) fail(at, "duplicate rule for " + target.id);
        ids.add(block.head.text);
        if (scope.text.startsWith("each ")) {
          const [state, ...values] = block.body;
          const last = values.pop()!;
          const id = block.head.text.slice("@check ".length);
          blocks.push({ head: state!, body: [
            ...values.map(o => ({ ...o, indent: 2 })), { ...last, indent: 2, text: id + ": " + last.text },
          ] });
        } else blocks.push(block);
      } catch (error) { problem(at, error); }
    }
  }
  function visit(node: Node, parent?: Context) {
    const { line, children } = node;
    try {
      if (!parent && !children && line.text.startsWith("@subjects ")) {
        const list = names(line.text.slice(10));
        if (declared || started || list.some(n => !name.test(n)) || new Set(list).size !== list.length)
          return problem(line, "invalid subject list", "Declare unique names once before the first rule, e.g. @subjects add, cancel;");
        for (const id of list) subjects.add(id);
        declared = true;
        return;
      }
      if (!parent && standalone) {
        const entry = designSupport(node);
        if (entry) { support.push(entry); return; }
      }
      if (!children) {
        if (!parent) return problem(line, "expected a block", "Open a block with @cite C1 { ... }.");
        return property(node, parent);
      }
      // Pair a fixture state with its own row instead of applying every
      // declaration to every permutation of states and rows.
      if (line.text.startsWith("@rows ")) {
        if (!parent?.cite || parent.scope || parent.within || parent.targets)
          fail(line, "put @rows directly under a citation, outside any state or row");
        const rows = names(line.text.slice(6));
        const seen = new Set<string>();
        for (const row of rows) {
          const match = /^([\w.-]+) within ([\w.-]+) ([1-9]\d*)$/.exec(row);
          if (!match || seen.has(match[1] + " " + match[2]) || !Number.isSafeInteger(Number(match[3])))
            fail(line, "use unique state and row pairs, e.g. @rows ready within item 1, open within entry 2");
          seen.add(match[1] + " " + match[2]);
          const [, state, name, count] = match;
          visit({ line: { ...line, text: "@state " + state }, children: [
            { line: { ...line, text: "@within " + name + " " + count }, children },
          ] }, parent);
        }
        return;
      }
      started = true;
      if (!parent) {
        const result = standaloneBlock(node, subject);
        if (result) { blocks.push(result); return; }
        if (/^@(checks|each) /.test(line.text)) {
          const scope = { ...line, authored: line.text, text: line.text.slice(1) };
          return scopeBody(children, { scope });
        }
      }
      if (line.text.startsWith("@rule ") && parent?.scope && !parent.targets) {
        blocks.push({ head: parent.scope, body: [
          ...options(line, parent).map(o => ({ ...o, indent: 2 })),
          ...ruleRow(node, parent.cite, subject),
        ] });
        return;
      }
      if (domainKind(line.text)) {
        if (!parent?.scope || !parent.cite) fail(line, "place this assertion under a citation and a state");
        if (parent.targets) {
          const [target] = parent.targets;
          if (!/^@(outline|accessibility|region)$/.test(line.text))
            fail(line, "place " + line.text + " directly in the state, outside the subject");
          if (parent.targets.length !== 1 || target?.card !== "one")
            fail(line, "nest this assertion under a single subject or use of: SUBJECT; directly inside a state-level assertion");
          const of = children.find(n => /^of\s*:/.test(n.line.text));
          if (of && declaration(of).value !== target.id)
            fail(of.line, "omit of: or match the enclosing subject " + target.id);
          if (!of) node = { line, children: [{ line: { ...line, text: "of: " + target.id } }, ...children] };
        }
        blocks.push(domainBlock(node, parent.scope, parent.cite, options(line, parent), subject));
        return;
      }
      const ctx = context(line, parent ?? {}, id => subject(line, id));
      if (!children.length) return problem(line, "empty block", "Add a subject with at least one assertion.");
      if (ctx.scope && !parent?.scope) return scopeBody(children, ctx);
      for (const child of children) visit(child, ctx);
    } catch (error) { problem(line, error); }
  }
  function scopeBody(children: Node[], ctx: Context) {
    const scope = ctx.scope!;
    const checks = scope.text.startsWith("checks ");
    const each = scope.text.startsWith("each ");
    const defaults: Line[] = [];
    const collected: Line[] = [];
    let hasRule = false;
    for (const child of children) {
      const at = child.line;
      try {
        if (!child.children && !at.text.startsWith("@use ")) {
          if (scope.text.startsWith("from ") && /^(?:@to\s|to\s*:)/.test(at.text)) {
            problem(at, "unexpected transition destination", "The fixture action owns its destination. Put only checks inside @from STATE after ACTION.");
            continue;
          }
          const { key, value } = declaration(child);
          if (hasRule || !/^(where|width|text-size|fixture|within|verify|capability|viewport|evidence)$/.test(key))
            fail(at, "expected a scope property before any rule");
          defaults.push({ ...at, indent: 2, authored: at.text, text: key + " " + value });
          continue;
        }
        hasRule = true;
        if (at.text === "@css") {
          if (!/^(in|from) /.test(scope.text) || defaults.length || ctx.cite || options(at, ctx).length)
            fail(at, "put @css directly in its own state or transition block");
          blocks.push(cssBlock({ ...scope, text: scope.text.replace(/^in /, "@state ").replace(/^from /, "@from ") }, child));
        } else if (!child.children && at.text.startsWith("@use ")) {
          if (checks || ctx.cite) fail(at, "expected @use directly in a state or transition");
          const use = { ...at, indent: 2, authored: at.text, text: at.text.slice(1) };
          if (each) collected.push(use);
          else blocks.push({ head: scope, body: [...options(at, { ...ctx, defaults }).map(o => ({ ...o, indent: 2 })), use] });
        } else if (checks || each && at.text.startsWith("@rule ")) {
          collected.push(...ruleRow(child, ctx.cite, (line, id) => checks && id === "self" ? id : subject(line, id)));
        } else visit(child, { ...ctx, defaults });
      } catch (error) { problem(at, error); }
    }
    if (!hasRule) return problem(scope, "empty scope", "Add at least one design declaration.");
    if (collected.length) blocks.push({ head: scope, body: [...defaults, ...collected] });
  }
  for (const node of nodes) visit(node);
  return { blocks, support, subject, subjects, problem };
}

export function lintDesign(text: string, profile?: Profile) {
  const { nodes, diagnostics } = parseSheet(text);
  if (nodes[0]?.line.text === "@dvl 2" && !nodes[0].children) nodes.shift();
  const { blocks, support, subject, subjects, problem } = read(nodes, diagnostics, true);
  const states = new Set<string>();
  const actions = new Set<string>();
  const every = new Set<string>();
  const rules = lintBlocks(blocks, support, profile ?? emptyProfile, { states, actions, every, subject, problem });
  if (!diagnostics.length && !rules) problem({ number: 1, text: "" }, "no rules", "Add @cite C1 { @state NAME { SUBJECT { height: 44px; } } }.");
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return { diagnostics, subjects: [...subjects], states: [...states], actions: [...actions], ...(every.size ? { every: [...every] } : {}), rules };
}

export function assertionModule(nodes: Node[], diagnostics: DesignDiagnostic[]): Block[] {
  return read(nodes, diagnostics).blocks;
}
