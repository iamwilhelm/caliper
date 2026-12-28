// NOTE SIS-1819 U6 / KTD6 / ADR-0094:D88 / ADR-0094:D89 (PA-25) — the engine's own parser for the text
// `locator.ariaSnapshot()` returns, accepting EXACTLY the line forms Playwright 1.58.2 writes:
//   - `- <role>` with an optional double-quoted name (JSON string escapes), zero or more `[state]` / `[state=value]`
//     attributes, and an optional `:` followed by an inline text (bare, or double-quoted);
//   - `- text: <text>`;
//   - `- /<property>: <value>`;
//   - each child indented two spaces deeper than its parent.
// Every other line, a skipped indentation level, an unterminated quoted string and an unknown escape give an `Err`
// naming the line, which the operator reads as `unverified: capability-unsupported`. A general YAML reader is the
// rejected alternative: it would turn some surprises into a parse that matches (ADR-0094:PA-25), and it is a new
// dependency. The parse is iterative over lines with an explicit stack of open parents.
import { err, ok, type Result } from "../result";

export enum AriaNodeKind {
  Role = "role",
  Text = "text",
}

/** A state attribute: written bare (`[expanded]`) or with a value (`[level=3]`, `[pressed=mixed]`). */
export type AriaStateValue = { readonly bare: true } | { readonly bare: false; readonly value: string };

export type AriaSnapshotNode =
  | {
      readonly kind: AriaNodeKind.Role;
      readonly role: string;
      /** `""` when the line writes no name (ADR-0094:D86). */
      readonly name: string;
      readonly states: Readonly<Record<string, AriaStateValue>>;
      /** Direct child nodes, the inline text first; `/` property lines are not nodes and are not kept. */
      readonly children: readonly AriaSnapshotNode[];
    }
  | { readonly kind: AriaNodeKind.Text; readonly text: string };

export type AriaParseFailure = { readonly line: number; readonly detail: string };

type MutableRole = { kind: AriaNodeKind.Role; role: string; name: string; states: Record<string, AriaStateValue>; children: AriaSnapshotNode[] };

const JSON_ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);

/** Read a JSON double-quoted string starting at `start` (the opening quote): its value and the index after it. */
function readQuoted(s: string, start: number): Result<{ readonly value: string; readonly end: number }, string> {
  let i = start + 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      const raw = s.slice(start, i + 1);
      // NOTE ADR-0094:D89 — the escapes are checked above, but JSON also refuses a raw control character (a literal
      // tab) inside a string; that is an unparseable line (an `Err` the operator reads as unverified), never a throw.
      try {
        return ok({ value: JSON.parse(raw) as string, end: i + 1 });
      } catch {
        return err("a quoted string holding a raw control character");
      }
    }
    if (c === "\\") {
      const e = s[i + 1];
      if (e === "u") {
        if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) return err("an invalid \\u escape");
        i += 6;
        continue;
      }
      if (e === undefined || !JSON_ESCAPES.has(e)) return err(`an unknown escape \\${e ?? ""}`);
      i += 2;
      continue;
    }
    i += 1;
  }
  return err("an unterminated quoted string");
}

const ROLE = /^[A-Za-z][A-Za-z0-9_-]*/;
const PROPERTY = /^\/[A-Za-z][A-Za-z0-9_-]*:( .*)?$/;

/** An inline text after `: `: a quoted string that must end the line, or the bare rest. */
function inlineText(rest: string): Result<string, string> {
  if (!rest.startsWith('"')) return ok(rest);
  const q = readQuoted(rest, 0);
  if (!q.ok) return q;
  if (q.value.end !== rest.length) return err("text after a quoted inline text");
  return ok(q.value.value);
}

/** One line's content after `- `: a node to attach, or a property line (null), or why it is not one of D88's forms. */
function parseItem(item: string): Result<AriaSnapshotNode | MutableRole | null, string> {
  if (item.startsWith("/")) return PROPERTY.test(item) ? ok(null) : err("a property line that is not `/<property>: <value>`");
  if (item.startsWith("text:")) {
    if (item !== "text:" && !item.startsWith("text: ")) return err("a `text:` line without a space after the colon");
    const t = inlineText(item.slice("text: ".length));
    return t.ok ? ok({ kind: AriaNodeKind.Text, text: t.value }) : t;
  }
  const role = ROLE.exec(item)?.[0];
  if (role === undefined) return err("a line that names no role");
  const node: MutableRole = { kind: AriaNodeKind.Role, role, name: "", states: {}, children: [] };
  let i = role.length;
  if (item.startsWith(' "', i)) {
    const q = readQuoted(item, i + 1);
    if (!q.ok) return q;
    node.name = q.value.value;
    i = q.value.end;
  }
  while (item.startsWith(" [", i)) {
    const close = item.indexOf("]", i + 2);
    if (close < 0) return err("an unterminated state bracket");
    const body = item.slice(i + 2, close);
    const eq = body.indexOf("=");
    const key = eq < 0 ? body : body.slice(0, eq);
    if (!/^[a-z][a-z-]*$/.test(key)) return err(`a state ${JSON.stringify(body)} that is not \`[state]\` or \`[state=value]\``);
    node.states[key] = eq < 0 ? { bare: true } : { bare: false, value: body.slice(eq + 1) };
    i = close + 1;
  }
  const rest = item.slice(i);
  if (rest === "" || rest === ":") return ok(node);
  if (!rest.startsWith(": ")) return err(`unexpected text ${JSON.stringify(rest)} after the role`);
  const t = inlineText(rest.slice(2));
  if (!t.ok) return t;
  node.children.push({ kind: AriaNodeKind.Text, text: t.value });
  return ok(node);
}

/** Parse a whole snapshot into its top-level nodes. The caller has already refused the empty string (ADR-0094:D89). */
export function parseAriaSnapshot(snapshot: string): Result<readonly AriaSnapshotNode[], AriaParseFailure> {
  const top: AriaSnapshotNode[] = [];
  // stack[d] is the role node open at depth d; a line at depth d attaches to stack[d - 1].
  const stack: (MutableRole | null)[] = [];
  const lines = snapshot.split("\n");
  for (const [index, line] of lines.entries()) {
    const fail = (why: string) => err({ line: index + 1, detail: `line ${index + 1} ${JSON.stringify(line)}: ${why} (ADR-0094:D88)` });
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    if (!line.startsWith("- ", indent)) return fail("not a `- ` item line");
    if (indent % 2 !== 0) return fail("an indentation that is not a multiple of two spaces");
    const depth = indent / 2;
    if (depth > stack.length) return fail("an indentation that skips a level");
    const parsed = parseItem(line.slice(indent + 2));
    if (!parsed.ok) return fail(parsed.error);
    stack.length = depth;
    const node = parsed.value;
    if (node === null) {
      // A property line belongs to its parent and is not a node; it opens nothing beneath it.
      if (depth === 0) return fail("a property line with no parent node");
      stack.push(null);
      continue;
    }
    if (depth === 0) top.push(node);
    else {
      const parent = stack[depth - 1];
      if (parent === null || parent === undefined) return fail("a child of a line that holds no node");
      parent.children.push(node);
    }
    stack.push(node.kind === AriaNodeKind.Role ? (node as MutableRole) : null);
  }
  return ok(top);
}
