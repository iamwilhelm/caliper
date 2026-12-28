import { diagnostic, type DesignDiagnostic } from "./design-syntax";
import { words } from "./binding";
import type { Block } from "./source";
import { fail, type Line } from "./style";
import type { Node } from "./syntax";

// Lower only the surface grammar. Binding validation, selector scoping, setup
// routes and the execution matrix use their own typed compilers downstream.
function at(line: Line, text: string): Line {
  return { ...line, text, authored: line.text };
}

function nested(node: Node) {
  if (!node.children?.length) fail(node.line, "expected a nonempty block of property: value; declarations");
  return node.children;
}

function declaration(node: Node, allowed?: string, context = "block") {
  const { line } = node;
  const parts = /^((?:[^":]|"(?:[^"\\]|\\.)*")+)\s*:\s*(.+)$/.exec(line.text);
  if (node.children || !parts || !parts[2]!.trim()) fail(line,
    "expected property: value; inside " + context + (/^press\s*:/.test(line.text) ? ". Give press a key such as Enter" : ""));
  const key = parts[1]!.trim();
  if (allowed && !allowed.split(" ").includes(key)) fail(line, "unknown property " + key + " in " + context + ". Use one of " + allowed);
  return { line, key, value: parts[2]!.trim() };
}

// A malformed sibling must not erase the source position or prevent the
// remaining declarations from being checked. Any diagnostics block execution.
type Diagnostics = DesignDiagnostic[] | undefined;
function entries<T>(node: Node, diagnostics: Diagnostics, suggestion: string, parse: (child: Node) => T): T[] {
  const result: T[] = [];
  for (const child of nested(node)) {
    try {
      result.push(parse(child));
    } catch (error) {
      if (!diagnostics || !(error instanceof Error)) throw error;
      const reason = error.message.replace(/^.*?line \d+ \(.*?\): /, "");
      diagnostics.push(diagnostic(child.line, reason, suggestion));
    }
  }
  return result;
}

function aliases(node: Node, kind: string, args: string, diagnostics: Diagnostics): Block[] {
  if (args && (!["bind", "targets"].includes(kind) || !/^within [\w-]+$/.test(args)))
    fail(node.line, "only @bind and @targets accept a scope, written within NAME");
  const prefix = args ? " " + args : "";
  return entries(node, diagnostics, "Give each selector one name, e.g. submit: button;", child => {
    const { line, key, value } = declaration(child, undefined, "@" + kind + " selector list");
    let name;
    if (kind === "bind") {
      const m = /^(?:(one|every|absent|exactly [1-9]\d*) +)?("(?:[^"\\]|\\.)*"|[\w.-]+)( key .+)?$/.exec(key)
        ?? fail(line, "use NAME: CSS, every NAME: CSS, absent NAME: CSS or exactly N NAME: CSS");
      const card = m[1] === "every" ? "at-least-one" : m[1] ?? "one";
      if (m[3]) {
        const fields = words(at(line, m[3].trim()));
        const unquoted = m[3].replace(/"(?:[^"\\]|\\.)*"/g, "_");
        if (fields.length < 3 || /(?:^|\s)(?:=|within)(?:\s|$)/.test(unquoted)) fail(line, "use key TABLE FIELD after the subject");
      }
      name = "subject " + m[2] + " " + card + (m[3] ?? "") + prefix;
    } else if (kind === "targets") {
      const m = /^(first )?([\w.-]+)$/.exec(key) ?? fail(line, "use target NAME: CSS or first NAME: CSS");
      name = "target " + m[2] + (m[1] ? " first" : "") + prefix;
    } else {
      if (!/^[\w-]+$/.test(key)) fail(line, "use a single selector or attribute name");
      name = kind.slice(0, -1) + " " + key;
    }
    return { head: at(line, name + " = " + value), body: [] };
  });
}

function steps(node: Node, diagnostics: Diagnostics, prefix = ""): Line[] {
  return entries(node, diagnostics, "Write a step such as click: submit; or @below 768px { click: submit; }.", child => {
    if (child.children) {
      const guard = child.line.text.slice(1);
      const [key, ...args] = words(at(child.line, guard));
      const count = /^(below|from|if-visible|unless-visible)$/.test(key!) ? 1
        : /^(if-attribute|unless-attribute)$/.test(key!) ? 3 : 0;
      if (!child.line.text.startsWith("@") || !count || args.length !== count)
        fail(child.line, 'use a guard such as @below 768px, @if-visible NAME or @unless-attribute NAME ATTR "value"');
      return steps(child, diagnostics, prefix + guard + " ");
    }
    const { line, key, value } = declaration(child, "click hover focus scroll fill press type wait move use", "@setup operations");
    return [at(line, prefix + key + " " + value)];
  }).flat();
}

function single(line: Line, raw: string, what: string) {
  if (words(at(line, raw)).length !== 1) fail(line, "expected one " + what + ". Quote values containing spaces");
  return raw;
}

// Named fields have no ordering or precedence. Control sequences preserve
// every occurrence in author order and are handled separately in steps().
function fields(node: Node, allowed: string, diagnostics: Diagnostics) {
  const values = new Map<string, ReturnType<typeof declaration>>();
  entries(node, diagnostics, "Choose one of " + allowed + ".", child => {
    const entry = declaration(child, allowed, node.line.text);
    if (values.has(entry.key)) fail(child.line, "duplicate " + entry.key + ". Declare it once");
    values.set(entry.key, entry);
  });
  function get(key: string) {
    const item = values.get(key) ?? fail(node.line, "add the required property " + key + ": VALUE;");
    return single(item.line, item.value, key + " value");
  }
  function optional(key: string) {
    return values.has(key) ? " " + get(key) : "";
  }
  function lines(...keys: string[]) {
    return keys.flatMap(key => {
      const item = values.get(key);
      return item ? [at(item.line, key + " " + item.value)] : [];
    });
  }
  return { values, get, optional, lines };
}

export function caseDirective(node: Node, diagnostics?: DesignDiagnostic[]): Block[] | undefined {
  const { line } = node;
  const directive = /^@([\w-]+)(?:\s+(.+))?$/.exec(line.text);
  if (!directive) return undefined;
  const [, kind = "", args = ""] = directive;
  const block = (text: string, body: Line[] = []): Block[] => [{ head: at(line, text), body }];
  const none = () => { if (args) fail(line, "remove the arguments after @" + kind); };
  const name = () => single(line, args, "name after @" + kind);
  switch (kind) {
    case "bind": case "attributes": case "selectors": case "targets":
      return aliases(node, kind, args, diagnostics);
    case "binding": case "defaults": {
      if (kind === "defaults") none();
      else if (!args) fail(line, "use @binding NAME or @binding NAME for CONSUMER");
      const binding = kind === "binding" ? block("binding " + args) : [];
      if (binding.length && !node.children) return binding;
      return binding.concat(entries(node, diagnostics, "Use a binding option, e.g. inventory: main;", child => {
        const { line, key, value } = declaration(child, "inventory readiness state-entry assets triggers", node.line.text);
        return { head: at(line, key + " " + value), body: [] };
      }));
    }
    case "scene": case "matrix": {
      if (kind === "matrix") none();
      const allowed = kind === "matrix" ? "enter transition-only viewports defects"
        : "navigate viewport harness fault data-change scroll capture readiness confirm";
      return block(kind === "matrix" ? "matrix" : "state " + name(), entries(node, diagnostics, "Choose one of " + allowed + ".", child => {
        const { line, key, value } = declaration(child, allowed, node.line.text);
        return at(line, key + " " + value);
      }));
    }
    case "scenario-ready": {
      none();
      const f = fields(node, "timeout confirm", diagnostics);
      return block("scenario-ready " + f.get("timeout"), f.lines("confirm"));
    }
    case "asset": case "trigger": {
      if (kind === "asset") {
        const f = fields(node, "url boundary", diagnostics);
        return block("asset " + name() + " " + f.get("url") + f.optional("boundary"));
      }
      const f = fields(node, "fault mechanism url message", diagnostics);
      return block("trigger " + name() + " " + f.get("fault") + " " + f.get("mechanism") + " " + f.get("url") + f.optional("message"));
    }
    case "action": {
      const verbs = ["click", "hover", "keys", "native-disabled-activate"];
      const f = fields(node, verbs.join(" ") + " to pending complete native-suppressed immediate", diagnostics);
      const operations = f.lines(...verbs);
      if (operations.length !== 1) fail(line, "specify one action, e.g. click: submit;");
      return block("action " + name() + " " + operations[0]!.text + " -> " + f.get("to"),
        f.lines("pending", "complete", "native-suppressed", "immediate"));
    }
    case "setup":
      if (!/^[\w.:-]+(?: reduced-motion)?$/.test(args)) fail(line, "use @setup NAME [reduced-motion]");
      return block("setup " + args, steps(node, diagnostics));
    case "prepare": {
      if (!args) fail(line, "list the states after @prepare");
      const f = fields(node, "use mode", diagnostics);
      const setup = f.values.get("use");
      if (!setup || !/^[\w.:-]+$/.test(setup.value)) fail(line, "use a single setup name, e.g. use: open;");
      const mode = f.values.get("mode");
      if (mode && !["fresh", "isolated", "shared", "on-load"].includes(mode.value))
        fail(mode.line, "select one @prepare mode: fresh, shared, isolated or on-load");
      return block("prepare " + args + " with " + setup.value + (mode && mode.value !== "fresh" ? " " + mode.value : ""));
    }
  }
}
