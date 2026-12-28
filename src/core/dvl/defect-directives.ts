import type { Block } from "./source";
import { fail, type Line } from "./style";
import type { Node } from "./syntax";

function quoted(value: string) {
  // Opaque script and CSS literals may contain comments, strings and braces.
  if (value.startsWith('"""') && value.indexOf('"""', 3) === value.length - 3)
    return value.slice(3, -3);
  try {
    const literal: unknown = JSON.parse(value);
    return typeof literal === "string" ? literal : undefined;
  } catch {
    return undefined;
  }
}

function declaration({ line, children }: Node) {
  if (children) return;
  const match = /^([\w-]+)\s*:\s*([\s\S]+)$/.exec(line.text);
  if (match) return { key: match[1]!, value: match[2]!, line };
}

// Reuse the typed change validator after linking. Only lower one kind of
// mutation per defect so the report names exactly what broke the page.
function intervention(node: Node, broken: (line: Line, message: string) => Block, build: (line: Line, text: string) => Block) {
  const raw = declaration(node);
  if (raw?.key === "change" && raw.value === "choose")
    return broken(node.line, "Replace change: choose; with the bound change that builds this example and choose its state. Remove out-of-scope slots.");
  if (raw && (raw.key === "css" || raw.key === "script")) {
    const value = quoted(raw.value);
    if (!value?.trim()) return broken(raw.line, 'Use ' + raw.key + ': """nonempty source""";');
    return build(raw.line, raw.key + " " + value);
  }
  const media = /^@media\s*\(\s*(min|max)-width\s*:\s*([1-9]\d*px)\s*\)$/.exec(node.line.text);
  if (node.line.text.startsWith("@media") && (!media || node.children?.length !== 1))
    return broken(node.line, "Use @media (max-width: 767px) or @media (min-width: 768px) with one style block, e.g. { subject { height: 20px; } }.");
  const target = media ? node.children![0]! : node;
  const name = target.line.text.replace(/\s*,\s*/g, ",");
  if (!target.children?.length || !/^[\w-]+(?::(?:hover|focus-visible)|(?:,[\w-]+)+)?$/.test(name))
    return broken(target.line, "Use a bound name or a list of plain names for a shared style, e.g. save, cancel { height: 20px; }.");

  const values = [];
  for (const entry of target.children) {
    const value = declaration(entry);
    if (!value) return broken(entry.line, "Write each change as property: value; e.g. height: 20px;");
    if (value.value === "beyond APPROVED")
      return broken(entry.line, "Use the approved tolerance from the brief in px, independently of the assertion.");
    values.push(value);
  }
  const attr = ["role", "tabindex", "class"];
  const first = values[0]!;
  const mutation = values.find(({ key }) => attr.includes(key) || key === "text" || key === "remove" || key === "append-to");
  if (!mutation) {
    const prefix = media ? (media[1] === "min" ? "from " : "through ") + media[2] + " " : "";
    return build(target.line, prefix + "change " + name + " " + values.map(d => d.key + ": " + d.value).join("; "));
  }
  if (media || name.includes(":")) return broken(target.line, "Only style changes accept a media condition or pseudo-class. Remove the condition.");
  if (values.length === 1 && first.key === "append-to" && /^[\w-]+$/.test(first.value))
    return build(target.line, "append-to " + name + " " + first.value);
  if (values.length === 1 && first.key === "remove" && first.value === "true") return build(target.line, "remove " + name);
  if (values.length === 1 && first.key === "text") {
    const text = quoted(first.value);
    if (text === undefined) return broken(first.line, 'Use text: "replacement"; with a quoted value.');
    return build(target.line, "text " + name + " " + JSON.stringify(text));
  }
  const attributes = [];
  for (const { key, value, line } of values) {
    if (!attr.includes(key))
      return broken(line, 'Choose just one change per defect. Use remove: true; or text: "replacement"; or set attributes or styles.');
    const item = quoted(value);
    if (item === undefined || /["\r\n]/.test(item)) return broken(line, 'Use one quoted value for ' + key + ' without embedded double quotes or line breaks.');
    attributes.push(key + '="' + item + '"');
  }
  return build(target.line, "attributes " + name + " " + attributes.join(" "));
}

export function defectDirective(node: Node): Block | undefined {
  const { line, children } = node;
  if (/^@defects(?:\s|$)/.test(line.text)) {
    const id = /^@defects\s+for\s+(\S+)$/.exec(line.text)?.[1];
    if (!id || children) fail(line, "Use @defects for CONTRACT; before the defect list.");
    return { head: { ...line, text: "defects for " + id }, body: [] };
  }
  if (!/^@defect(?:\s|$)/.test(line.text)) return;
  const head = { ...line, text: line.text.slice(1).replace(/\s+/g, " ") };
  // Keep malformed edits local. Their identity still matters for duplicate
  // detection, while valid siblings and the clean program must stay runnable.
  const broken = (at: Line, defectError: string): Block => ({
    head: { ...head, number: at.number, defectError }, body: [],
  });
  if (!children || !/^defect \S+ for \S+ in \S+$/.test(head.text))
    return broken(head, "expected defect ID for CLAUSE in STATE. Use @defect ID for C1 in STATE { ... }.");
  const descriptions = children.filter(child => declaration(child)?.key === "builds");
  const description = descriptions[0];
  if (!description || descriptions.length !== 1)
    return broken((descriptions[1] ?? children[0])?.line ?? line, 'Use exactly one builds: "Description"; declaration.');
  const value = declaration(description)!.value;
  if (value === "choose") return broken(description.line, "Replace choose with the matching example(...) from check for this clause or quote its approved wrong-build sentence.");
  const example = /^example\([0-9a-f]{12}\)$/.test(value);
  const text = example ? value : quoted(value);
  if (!text?.trim() || /[\n\r]/.test(text)) return broken(description.line, 'Use builds: "Description"; with a nonempty single-line string or an example reference from check.');
  const payloads = children.filter(child => child !== description);
  if (payloads.length !== 1)
    return broken(payloads[1]?.line ?? line, "Supply one typed change or one css or script body per defect.");
  return intervention(payloads[0]!, broken, (at, value) => ({
    head, body: [{ ...description.line, text: (example ? "example " : "builds ") + text }, { ...at, text: value }],
  }));
}
