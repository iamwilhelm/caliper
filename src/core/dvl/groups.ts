import type { Block } from "./source";
import { fail, type Line } from "./style";

type Row = { line: Line; clause: string; name: string; assertion: string; operands: Line[] };
type Group = { head: Line; options: Line[]; rows: Row[] };
export type RuleBlock = Block & { operands?: Line[]; use?: Line };

// Only the leading lines of a scope can set options. Rows never change how a
// sibling is interpreted. An indented continuation belongs to exactly one row.
function rows(block: Block, named?: Map<string, Group>, used?: Set<string>) {
  const options: Line[] = [];
  const result: (Row & { use?: Line; options?: Line[] })[] = [];
  const margin = block.body[0]?.indent;
  for (const line of block.body) {
    if (line.indent !== margin) {
      const last = result.at(-1);
      if (!last || last.use || !/^(?:\[[\w -]+\] )?assert /.test(last.assertion) || line.indent! < margin!)
        fail(line, "unexpected indentation");
      last.operands.push(line);
      continue;
    }
    if (!result.length && /^(where|width|text-size|fixture|within|verify|capability|viewport|evidence) /.test(line.text)) {
      options.push(line);
      continue;
    }
    const use = named && /^use ([\w-]+)(?: for ([\w.-]+))? as ([\w.-]+)$/.exec(line.text);
    if (use) {
      const [, name, subject, prefix] = use;
      const group = named!.get(name!) ?? fail(line, "unknown checks " + name);
      used!.add(name!);
      let referenced = false;
      for (const row of group.rows) {
        // A subject argument binds only a subject slot. Never interpolate
        // into CSS, quoted text, a citation, or a structural operand.
        const assertion = row.assertion.replace(/^((?:\[[\w -]+\] )?(?:one|every|count)) self /, (_, verb) => {
          if (!subject) fail(line, "expected use " + name + " for SUBJECT as PREFIX");
          referenced = true;
          return verb + " " + subject + " ";
        });
        result.push({ ...row, assertion, name: prefix + "-" + row.name, use: line, options: group.options });
      }
      if (subject && !referenced) fail(line, "unused subject " + subject);
      continue;
    }
    const match = /^(\S+) ([\w.:-]+): (.+)$/.exec(line.text) ?? fail(line, "expected CLAUSE ID: assertion");
    result.push({ line, clause: match[1]!, name: match[2]!, assertion: match[3]!, operands: [] });
  }
  if (!result.length) fail(block.head, "empty checks");
  return { head: block.head, options, rows: result };
}

export function scopedRules(blocks: Block[], states: ReadonlyMap<string, string[]>): RuleBlock[] {
  const named = new Map<string, Group>();
  const used = new Set<string>();
  for (const block of blocks) {
    if (!block.head.text.startsWith("checks ")) continue;
    const name = /^checks ([\w-]+)$/.exec(block.head.text)?.[1] ?? fail(block.head, "expected checks NAME");
    if (named.has(name)) fail(block.head, "duplicate checks " + name);
    named.set(name, rows(block));
  }
  const out: RuleBlock[] = [];
  for (const block of blocks) {
    const { head } = block;
    if (head.text.startsWith("checks ")) continue;
    if (!/^(in|from|each) /.test(head.text)) {
      out.push(block);
      continue;
    }
    const group = rows(block, named, used);
    const each = head.text.startsWith("each ");
    const names = each ? stateNames(head.text.slice(5), head, states) : [""];
    for (const state of names) {
      const scope = each ? { ...head, text: "in " + state } : head;
      for (const row of group.rows) {
        const { line, clause, name, assertion, operands, use } = row;
        const options = [...group.options];
        if (row.options) options.push(...row.options);
        const check = assertion.replace(/^\[([\w -]+)\] /, (_, flags: string) => {
          for (const word of flags.split(" ")) {
            const key = /^(measure|browser)$/.test(word) ? "verify" : /^(mobile|desktop|all)$/.test(word) ? "where" : "capability";
            options.push({ ...line, text: key + " " + word });
          }
          return "";
        });
        const id = each ? name + "-" + state : name;
        out.push({
          head: { ...line, text: clause + " " + id },
          body: [scope, ...options, { ...line, text: check }],
          ...(operands.length && { operands }),
          ...(use && { use }),
        });
      }
    }
  }
  for (const [name, group] of named) if (!used.has(name)) fail(group.head, "unused checks " + name);
  return out;
}

export function stateNames(list: string, scope: Line, groups: ReadonlyMap<string, string[]>) {
  const names = list.split(",").flatMap(item => {
    const id = item.trim();
    if (!id) fail(scope, "expected a state name");
    return id.startsWith("@") ? (groups.get(id.slice(1)) ?? fail(scope, "unknown group " + id)) : [id];
  });
  if (new Set(names).size !== names.length) fail(scope, "repeated state");
  return names;
}
