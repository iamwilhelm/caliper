import { domain, domainKind } from "./domain";
import { checkBlock, propertyAssertion } from "./scoped";
import type { Block } from "./source";
import { fail, type Line } from "./style";
import { declaration, type Node } from "./syntax";

type Subject = (line: Line, name: string) => string;

export function readProperty(at: Line, key: string, value: string, target: { card: "one" | "every"; id: string }, subject: Subject) {
  return propertyAssertion(at, key, value, target, peer => subject(at, peer.replace(/^one /, "")));
}

function absolute({ line, children }: Node, name: string, subject: Subject): Block {
  const body: Line[] = [];
  let verify: string | undefined;
  let capability: string | undefined;
  let op;
  for (const child of children ?? []) {
    if (child.children) {
      if (op) fail(child.line, "expected one assertion per rule");
      op = domain(child, id => subject(child.line, id));
      continue;
    }
    const { key, value } = declaration(child);
    if (key === "verify" && !verify) verify = value;
    else if (key === "capability" && !capability) capability = value;
    else if (/^(cite|within|fixture|where|viewport|width|text-size|in|transition)$/.test(key))
      body.push({ ...child.line, text: key + " " + value });
    else fail(child.line, "unknown or repeated rule property " + key);
  }
  if (!op || !verify || !capability) fail(line, "a standalone rule requires verify, capability and an assertion");
  for (const { card, name } of op.targets)
    body.push({ ...line, text: "subject " + (card === "every" ? "at-least-one" : card) + " " + JSON.stringify(name) });
  for (const field of op.operands)
    body.push({ ...field, text: (op.literal ? "expect " : "field ") + field.text });
  return { head: { ...line, authored: line.text, text: `assert ${name} ${op.id}@${op.version} ${verify} ${capability}` }, body };
}

export function cssBlock(head: Line, node: Node): Block {
  const body: Line[] = [];
  function visit(nodes: Node[], indent: number) {
    if (!nodes.length) fail(node.line, "empty CSS scope");
    for (const child of nodes) {
      body.push({ ...child.line, indent });
      if (child.children) visit(child.children, indent + 2);
    }
  }
  visit(node.children ?? [], 2);
  return { head, body };
}

export function standaloneBlock(node: Node, subject: Subject): Block | undefined {
  const { line, children } = node;
  const standalone = /^@rule (\S+)$/.exec(line.text);
  if (standalone) return absolute(node, standalone[1]!, subject);
  const fixture = /^@(grid|sequence) ([\w.-]+) (\S+)$/.exec(line.text);
  if (fixture) return {
    head: { ...line, text: fixture[3] + " " + fixture[1] + " " + fixture[2] },
    body: (children ?? []).map(child => {
      const { key, value } = declaration(child);
      return { ...child.line, text: key + " " + value };
    }),
  };
}

export function ruleRow(child: Node, inherited: string | undefined, subject: Subject): Line[] {
  const { line: at, children } = child;
  if (!children) fail(at, "expected @rule ID CLAUSE { subject { property: value; } }");
  const [, id, explicit, flags] = /^@rule ([\w.:-]+)(?: ([^\s\[]+))?( \[[\w -]+\])?$/.exec(at.text)
    ?? fail(at, "expected @rule ID CLAUSE { subject { property: value; } }");
  if (explicit && inherited) fail(at, "cite the requirement once, on the rule or its enclosing @cite");
  const refs = explicit ?? inherited ?? fail(at, "expected @rule ID CLAUSE or an enclosing @cite");
  const [item] = children;
  if (!item?.children || children.length !== 1) fail(at, "expected a single subject or assertion block");
  let check: string;
  let operands: Line[] = [];
  if (domainKind(item.line.text)) {
    const form = domain(item, id => subject(item.line, id));
    if (form.literal) fail(item.line, "explicit versions require a standalone rule");
    ({ check, operands } = form);
  } else {
    const [, card, name] = /^(?:(one|every) )?([\w.-]+)$/.exec(item.line.text) ?? fail(item.line, "expected a semantic subject");
    if (item.children.length !== 1) fail(item.line, "use one declaration per pinned rule");
    const { key, value, line } = declaration(item.children[0]!);
    check = readProperty(line, key, value, { card: card === "every" ? "every" : "one", id: subject(item.line, name!) }, subject);
  }
  return [
    { ...at, indent: 2, authored: at.text, text: refs + " " + id + ":" + (flags ?? "") + " " + check },
    ...operands.map(field => ({ ...field, indent: 4 })),
  ];
}

export function domainBlock(node: Node, scope: Line, cite: string, options: Line[], subject: Subject): Block {
  const form = domain(node, id => subject(node.line, id));
  if (form.literal) fail(node.line, "explicit versions require a standalone rule");
  const key = node.line.text.split(" ")[0]!.slice(1);
  const target = { id: form.targets[0]?.name ?? key, card: "one" as const };
  const signature = JSON.stringify([form.check, ...form.operands.map(o => o.text)]);
  const row = checkBlock(scope, node.line, cite, target, key, options, signature);
  const id = row.head.text.split(" ")[2]!;
  return {
    head: scope, body: [
      ...options.map(o => ({ ...o, indent: 2 })),
      { ...node.line, indent: 2, designProperty: key, text: cite + " " + id + ": " + form.check },
      ...form.operands.map(o => ({ ...o, indent: 4 })),
    ],
  };
}

// The same reusable declarations are legal in a standalone design and an executable case.
export function designSupport({ line, children }: Node): Block | undefined {
  const states = /^@states ([\w-]+)\s*:\s*(.+)$/.exec(line.text);
  if (states) {
    if (children) fail(line, "use a semicolon instead of a block here");
    return { head: { ...line, text: "states " + states[1] + " = " + states[2] }, body: [] };
  }
  if (line.text.startsWith("@style ")) {
    const body = (children ?? []).map(field => {
      if (field.children || !/^[\w-]+\s*:\s*\S/.test(field.line.text)) fail(field.line, "write a style declaration such as color: #333;");
      return { ...field.line, text: field.line.text.replace(/^use\s*:\s*/, "use ") };
    });
    return { head: { ...line, text: line.text.slice(1) }, body };
  }
}
