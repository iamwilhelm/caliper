import { ChangeKind, CHANGE_KINDS } from "../text/changes";
import { MatchMode, MATCH_MODES } from "../text/match";
import { fail, parseLiteral, type Line } from "./style";
import { declaration, type Node } from "./syntax";

const fields = { accessibility: "aria-outline", outline: "outline", region: "equality" };

// Keep the source tagged. The text engine checks quotes against the brief
// and resolves each field on the record or fixture the capture actually used.
function source(raw: string, line: Line) {
  if (raw.startsWith('"')) return { quote: parseLiteral(raw, line) };
  if (raw === "[]") return [];
  const m = /^(record|fixture) ([\w-]+(?:\.[\w-]+)*)(?: ([\w-]+)(?: ([\w.-]+))?)?$/.exec(raw);
  if (!m) fail(line, 'use a quoted phrase, record FIELD.PATH or fixture TABLE.COLUMN');
  const [, from, path, kind, arg] = m;
  const parts = path!.split(".");
  if (from === "fixture" && parts.length < 2) fail(line, "name the table and column, e.g. fixture documents.title");
  const value = from === "record" ? { record: parts } : { fixture: { table: parts[0], field: parts.slice(1) } };
  if (!kind) return value;
  if (kind === ChangeKind.FirstChars) {
    if (!arg || !/^[1-9]\d*$/.test(arg) || !Number.isSafeInteger(+arg)) fail(line, "give first-chars a positive integer");
    return { ...value, change: { kind, n: +arg } };
  }
  if (kind === ChangeKind.NumbersFromTo) {
    if (!arg || !/^[\w-]+(?:\.[\w-]+)*$/.test(arg)) fail(line, "give numbers-from-to an end field");
    return { ...value, change: { kind, to: arg.split(".") } };
  }
  if (arg || !CHANGE_KINDS.includes(kind)) fail(line, "use a single field transformation from " + CHANGE_KINDS.join(", "));
  return { ...value, change: { kind } };
}

function match(key: string, raw: string, line: Line) {
  if (key === "integer") {
    const path = /^(record|fixture) ([\w-]+(?:\.[\w-]+)*)$/.exec(raw);
    if (!path) fail(line, "Use integer: record FIELD or integer: fixture TABLE.FIELD for one integer.");
    const field = path[1] === "record" ? path[2]! : path[2]!.split(".").slice(1).join(".");
    return { mode: MatchMode.Numbers, value: source(raw + " numbers-from-to " + field, line) };
  }
  const mode = key === "some-text" ? MatchMode.SomeText : key;
  if (!MATCH_MODES.includes(mode)) fail(line, "choose exact, lacks, word, numbers, integer or some-text");
  if (mode !== MatchMode.SomeText) return { mode, value: source(raw, line) };
  if (raw) fail(line, "some-text takes no comparison value");
  return { mode };
}

function part(node: Node, subject: (id: string) => void) {
  const { key, value, line } = declaration(node);
  const any = key === "some-text";
  if (any ? value === "true" : /^(?:"|\[\]|record |fixture )/.test(value))
    return { piece: match(key, any ? "" : value, line) };
  const m = /^([\w.-]+)(?: where-shown ([1-9]\d*))?(?: (.+))?$/.exec(value);
  if (!m || (m[2] && !Number.isSafeInteger(+m[2]))) fail(line, 'name the element, e.g. exact: title "Save";');
  subject(m[1]!);
  return { subject: m[1], match: match(key, m[3] ?? "", line), ...(m[2] && { where_it_shows: { count: +m[2] } }) };
}

function ariaMatch(value: string, line: Line) {
  const [mode, ...words] = value.split(" ");
  return match(mode!, words.join(" "), line);
}

// Each role may recur. A node's own name and states can be given only once.
// Omitting children leaves them unjudged, while "children: none" judges absence.
function aria(node: Node): object {
  if (!node.children) {
    const { key, value, line } = declaration(node);
    const expectation = ariaMatch(value, line);
    return key === "text" ? { text: expectation } : { role: key, name: expectation };
  }
  const role = node.line.text;
  if (!/^[\w-]+$/.test(role) || role === "text") fail(node.line, 'use a role block or text: exact "Save";');
  const children: object[] = [];
  const states = new Map<string, unknown>();
  let name;
  let empty = false;
  for (const child of node.children) {
    if (child.children) { children.push(aria(child)); continue; }
    const { key, value, line } = declaration(child);
    if (key === "name") {
      if (name) fail(line, "name the role only once");
      name = ariaMatch(value, line);
    } else if (key === "children") {
      if (empty || value !== "none") fail(line, "write children: none; once or list child roles");
      empty = true;
    } else if (/^(true|false|mixed|-?\d+)$/.test(value)) {
      if (states.has(key)) fail(line, "specify the " + key + " state once");
      states.set(key, value === "mixed" ? value : parseLiteral(value, line));
    } else children.push(aria(child));
  }
  if (empty && children.length) fail(node.line, "remove children: none; when listing child nodes");
  return { role, ...(name && { name }), ...(states.size && { states: Object.fromEntries(states) }), ...((empty || children.length) && { children }) };
}

export function textDeclaration(kind: keyof typeof fields, node: Node, subject: (id: string) => void): Line {
  const children = node.children ?? [];
  const field = fields[kind];
  const targets = children.filter(n => /^of\s*:/.test(n.line.text));
  if (targets.length !== 1) fail(node.line, "name the region once with of: SUBJECT;");
  const { value: of } = declaration(targets[0]!);
  if (!/^[\w.-]+$/.test(of)) fail(targets[0]!.line, "name one subject, e.g. of: toolbar;");
  subject(of);
  const rest = children.filter(n => n !== targets[0]);
  if (!rest.length) fail(node.line, "describe the expected contents after of: SUBJECT;");
  const asLine = (data: object) => ({ ...node.line, text: field + " " + JSON.stringify({ of, ...data }) });
  if (kind === "outline") return asLine({ parts: rest.map(n => part(n, subject)) });
  if (kind === "accessibility") {
    const modes = rest.filter(n => /^match\s*:/.test(n.line.text));
    const mode = modes[0] ? declaration(modes[0]).value : "exact";
    if (modes.length > 1 || (mode !== "exact" && mode !== "subset"))
      fail((modes[1] ?? modes[0])!.line, "use match: exact; (default) or match: subset; once per @accessibility block");
    const nodes = rest.filter(n => n !== modes[0]).map(aria);
    if (!nodes.length) fail(node.line, "list at least one accessibility node");
    return asLine({ nodes, ...(mode === "exact" && { exact: true }) });
  }
  const { key, value, line } = declaration(rest[0]!);
  const is = value.split(",").map(s => s.trim());
  if (rest.length !== 1 || key !== "is" || !is.every(s => /^[\w.-]+$/.test(s)))
    fail(line, "use one ordered list, e.g. is: first, last;");
  is.forEach(subject);
  return asLine({ is });
}
