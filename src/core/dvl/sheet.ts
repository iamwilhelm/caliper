import { caseDirective } from "./case-directives";
import { defectDirective } from "./defect-directives";
import { designSupport } from "./design-rules";
import { assertionModule } from "./design";
import { diagnostic, formatDiagnostic, type DesignDiagnostic } from "./design-syntax";
import type { Block } from "./source";
import { fail, parseLiteral } from "./style";
import { parseSheet, type Node } from "./syntax";

const headers = new Set(["source", "revision", "profile", "widths", "text-sizes", "consumer", "evidence", "fixture", "pin"]);

function directive(node: Node, diagnostics: DesignDiagnostic[]): Block[] | undefined {
  const { line, children } = node;
  const { text } = line;
  const single = (value: string): Block[] => {
    if (children) fail(line, "use a semicolon instead of a block here");
    return [{ head: { ...line, text: value }, body: [] }];
  };
  if (text === "@dvl 2") return single(text);
  if (/^@import\s/.test(text)) return single(text.slice(1));
  const support = designSupport(node);
  if (support) return [support];
  if (text.startsWith("@contract ")) {
    if (!children) fail(line, "expected @contract ID VERSION { source: DOCUMENT REVISION; profile: NAME VERSION; }");
    const blocks: Block[] = [{ head: { ...line, text: text.slice(1) }, body: [] }];
    for (const field of children) {
      const m = /^([\w-]+)\s*:\s*(.+)$/.exec(field.line.text);
      if (!m || !headers.has(m[1]!) || field.children) {
        diagnostics.push(diagnostic(field.line, "unknown or malformed contract declaration " + field.line.text,
          "Use property: value; with " + [...headers].join(", ") + "."));
        continue;
      }
      let value = m[2]!;
      if (m[1] === "pin") {
        const suggestion = 'Use pin: DOCUMENT:CLAUSE "REVISION";';
        const match = /^(\S+) (.+)$/.exec(value);
        if (!match) {
          diagnostics.push(diagnostic(field.line, "missing citation or revision", suggestion));
          continue;
        }
        if (match[2]!.startsWith('"')) {
          try {
            const revision = parseLiteral(match[2]!, field.line);
            if (typeof revision !== "string" || !revision.trim() || /[\r\n]/.test(revision)) fail(field.line, "invalid revision");
            value = match[1] + " " + revision;
          } catch {
            diagnostics.push(diagnostic(field.line, "invalid quoted revision", suggestion));
            continue;
          }
        }
      }
      blocks.push({ head: { ...field.line, text: m[1] + " " + value }, body: [] });
    }
    return blocks;
  }
  return caseDirective(node, diagnostics);
}

// Imports must retain their lexical position. Parse declarations as one module
// so a subject list, repeated ID or conflict can span multiple adjacent scopes.
export function blocks(text: string, path: string | undefined, errors: string[], editsOnly = false): Block[] {
  const { nodes, diagnostics } = parseSheet(text, path);
  const version = nodes[0]?.line;
  if ((editsOnly || !path) && version?.text !== "@dvl 2") {
    throw Error("Expected @dvl 2; on the first non-comment line. Use @contract ID VERSION { ... } for a case.");
  }
  const result: Block[] = [];
  const checks: Node[] = [];
  let designOnly = true;
  for (const node of nodes) {
    const { line } = node;
    try {
      if (line.text.startsWith("@dvl") && version !== line) fail(line, "declare @dvl 2; only once at the top");
      const defect = defectDirective(node);
      if (editsOnly && !defect && line !== version) fail(line, "expected only @defects and @defect, without imports");
      const entry = defect ? [defect] : directive(node, diagnostics);
      if (entry) {
        if (!/^@(style|states) /.test(line.text)) designOnly = false;
        result.push(...entry);
      } else checks.push(node);
    } catch (error) {
      diagnostics.push(diagnostic(line, error instanceof Error ? error.message : String(error), "Check the declaration against the DVL guide."));
    }
  }
  if (checks.length) result.push(...assertionModule(checks, diagnostics));
  errors.push(...diagnostics.map(formatDiagnostic));
  if (path && designOnly && nodes.length) result.unshift({ head: { text: "@dvl 2", number: 0, path }, body: [] });
  return result.sort((a, b) => a.head.number - b.head.number || (a.head.column ?? 1) - (b.head.column ?? 1));
}
