import { diagnostic, type DesignDiagnostic } from "./design-syntax";
import { fail, type Line } from "./style";

export type Node = { line: Line; children?: Node[] };

export function declaration({ line, children }: Node) {
  const match = /^([\w-]+)\s*:\s*(.+)$/.exec(line.text);
  if (!match || children) fail(line, "expected property: value");
  return { key: match[1]!, value: match[2]!, line };
}

// One scanner owns all delimiters, including those inside selectors or literal
// defects. Keep locations on the original text even when a declaration expands.
export function parseSheet(text: string, path?: string) {
  const nodes: Node[] = [];
  const diagnostics: DesignDiagnostic[] = [];
  const frames: { line: Line; children: Node[] }[] = [];
  const delimiters: string[] = [];
  const source = text.split(/\r?\n/);
  let comment: Line | undefined;
  let literal: Line | undefined;
  let chunk = "";
  let start: Line | undefined;
  for (const [index, raw] of source.entries()) {
    const here = (pos: number): Line => ({ number: index + 1, column: pos + 1, text: "", ...(path && { path }) });
    const emit = (pos: number, open = false) => {
      const line = { ...(start ?? here(pos)), text: chunk.trim() };
      const siblings = frames.at(-1)?.children ?? nodes;
      if (open) {
        const node = { line, children: [] };
        frames.push(node);
        siblings.push(node);
      } else if (line.text) siblings.push({ line });
      start = undefined;
      chunk = "";
    };
    let quote = "";
    const offset = !literal && chunk.trim() ? raw.length - raw.trimStart().length : 0;
    for (let j = offset; j < raw.length; j++) {
      const ch = raw[j]!;
      if (comment) {
        if (raw.startsWith("*/", j)) { comment = undefined; j++; }
        continue;
      }
      if (literal) {
        if (raw.startsWith('"""', j)) { chunk += '"""'; literal = undefined; j += 2; }
        else chunk += ch;
        continue;
      }
      if (ch === "\\" && j + 1 < raw.length) {
        start ??= here(j);
        chunk += ch + raw[++j];
        continue;
      }
      if (quote) {
        if (quote === ch) quote = "";
        chunk += ch;
        continue;
      }
      if (ch === "/" && raw[j + 1] === "/" && (!j || /[\s;}]/.test(raw[j - 1]!))) break;
      if (ch === "/" && raw[j + 1] === "*") {
        comment = here(j++);
        chunk += " ";
        continue;
      }
      if (ch === '"' || ch === "'") {
        start ??= here(j);
        if (raw.startsWith('"""', j)) { literal = here(j); chunk += '"""'; j += 2; }
        else { quote = ch; chunk += ch; }
        continue;
      }
      if (ch === "[" || ch === "(" || (ch === "{" && (delimiters.length || /:\s*$/.test(chunk)))) {
        delimiters.push(ch === "[" ? "]" : ch === "(" ? ")" : "}");
      } else if (ch === delimiters.at(-1)) {
        delimiters.pop();
      } else if (!delimiters.length && "{};".includes(ch)) {
        emit(j, ch === "{");
        if (ch === "}" && !frames.pop()) diagnostics.push(diagnostic(here(j), "unexpected }", "Remove the unmatched closing brace."));
        continue;
      }
      if (ch.trim()) start ??= here(j);
      chunk += ch;
    }
    if (literal) { chunk += "\n"; continue; }
    if (quote || delimiters.length) {
      const end = quote || delimiters.at(-1);
      diagnostics.push(diagnostic(start ?? here(0), quote ? "unterminated string" : "unclosed delimiter", "Close the value with " + end + "."));
      start = undefined;
      chunk = "";
      delimiters.length = 0;
    } else if (/[:,]\s*$/.test(chunk) && index + 1 < source.length) {
      chunk = chunk.trimEnd() + " ";
    } else emit(raw.length);
  }
  if (literal) diagnostics.push(diagnostic(literal, "unterminated literal", 'Close the payload with """.'));
  if (comment) diagnostics.push(diagnostic(comment, "unterminated comment", "Close the comment with */."));
  for (const { line } of frames) diagnostics.push(diagnostic(line, "unclosed " + line.text, "Close this block with }."));
  return { nodes, diagnostics };
}
