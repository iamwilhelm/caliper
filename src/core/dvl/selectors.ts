import { selectorProblem } from "../validate/locator-tests";
import type { Block } from "./source";
import { fail, type Line } from "./style";

// Prefixing a list would leave the second branch unscoped. A direct child
// combinator is allowed after the prefix, a sibling combinator is not.
export function singleChain(line: Line, css: string, child: boolean) {
  const problem = selectorProblem(child && css.startsWith(">") ? css.slice(1) : css);
  if (problem) fail(line, "expected a single CSS chain in scope (use :is(...) for alternatives): " + problem);
  return css;
}

export function selectors(blocks: readonly Block[]) {
  const definitions = new Map<string, { head: Line; css: string }>();
  const attributes = new Map<string, string>();
  const resolved = new Map<string, string>();
  const visiting = new Set<string>();
  for (const { head, body } of blocks) {
    if (/^attribute(?:\s|$)/.test(head.text)) {
      const alias = /^attribute ([\w-]+) = ([a-zA-Z_][\w-]*)$/.exec(head.text) ?? fail(head, "use @attributes { NAME: ATTRIBUTE; }");
      if (body.length || attributes.has(alias[1]!)) fail(head, "expected a unique attribute alias");
      attributes.set(alias[1]!, alias[2]!);
      continue;
    }
    if (!/^selector(?:\s|$)/.test(head.text)) continue;
    const match = /^selector ([\w-]+) = (.+)$/.exec(head.text) ?? fail(head, "use @selectors { NAME: CSS; }");
    const name = match[1]!;
    if (definitions.has(name)) fail(head, "duplicate selector " + name);
    definitions.set(name, { head, css: match[2]! });
  }
  function lookup(line: Line, name: string): string {
    const cached = resolved.get(name);
    if (cached !== undefined) return cached;
    const def = definitions.get(name) ?? fail(line, "unknown selector " + name);
    if (visiting.has(name)) fail(line, "selector cycle at " + name);
    visiting.add(name);
    const css = singleChain(def.head, expand(def.head, def.css), false);
    visiting.delete(name);
    resolved.set(name, css);
    return css;
  }
  function expand(line: Line, raw: string, within?: string): string {
    let size = 0;
    const css = raw.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\.|\/\*[\s\S]*?\*\/|:ref\(([\w-]+)\)|:ref\(|@\{|@([\w-]+)\(([\w.-]+)\)|@[\w-]+\(/g,
      (token, name: string | undefined, alias: string | undefined, value: string | undefined) => {
        if (alias) {
          const attribute = attributes.get(alias) ?? fail(line, "unknown attribute " + alias);
          return "[" + attribute + '="' + value + '"]';
        }
        if (token.startsWith("@") && token.endsWith("(")) fail(line, "expected @attribute(value)");
        if (token === ":ref(" || token === "@{") fail(line, "use :ref(selector-name) for a composed selector");
        if (!name) return token;
        const part = lookup(line, name);
        size += part.length;
        if (size > 1_000_000) fail(line, "selector expansion too large");
        return part;
      });
    if (!within) return css;
    return lookup(line, within) + " " + singleChain(line, css, true);
  }
  // Even an unused declaration must be valid. Lookup is independent of order.
  for (const [name, def] of definitions) lookup(def.head, name);
  return Object.assign(expand, { selectors: [...definitions.keys()], attributes: [...attributes.keys()] });
}
