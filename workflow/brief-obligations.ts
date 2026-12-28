import { createHash } from "node:crypto";
import { decodeObligationList, err, ok, VerifierKind, type ObligationList, type Result } from "../src/index";

// A deliberate subset of Markdown. Parse only the brief template, never a DVL
// citation, screenshot, tool output or the illustrative examples after it.
const HEADER = /^- \*\*(C[1-9]\d*)\*\* `((?:\[[a-z_]+:[^\[\]\n]+\])+)`(?: (.+))?$/;
const TAGS = new Set(["introduced", "amended", "surface", "state", "viewport", "where", "width", "text_size", "verify"]);
const list = (value: string) => value.split(",");
const distinctWords = (items: readonly string[]) => items.every(i => i.trim() === i && i.length > 0) && new Set(items).size === items.length;

// Count definition sites, including appended
// labels, as obligations. A qualified reference in a table is just a citation.
const id = String.raw`(?:[CD]-legacy-[\w-]+|PA-\d+|[A-Z]{1,3}\d+)`;
const definition = new RegExp(String.raw`^(?:[-*+]\s+\*\*${id}(?=[:*\s(])|#{1,6}\s+${id}(?=\s|$|[:.])|\|\s*${id}\s*\|)`);

function clauseOf(lines: string[], document: string, revision: number, consumer: string): Result<Record<string, unknown>, string> {
  const header = HEADER.exec(lines[0]!);
  if (!header) return err("expected - **Cn** followed by backtick-quoted metadata");
  const [, id, metadata, title] = header;
  const tags = new Map<string, string>();
  for (const [, name, value] of metadata!.matchAll(/\[([a-z_]+):([^\]]+)\]/g)) {
    if (!TAGS.has(name!) || tags.has(name!) || !distinctWords(list(value!))) return err(`unknown, duplicate or empty tag [${name}:${value}]`);
    tags.set(name!, value!);
  }
  const { introduced, amended, verify, surface, state, where, viewport, width, text_size } = Object.fromEntries(tags);
  if (!introduced || !verify || !surface || !state) return err("missing introduced, surface, state or verify");
  for (const tag of [introduced, amended]) {
    if (tag && (!/^r[1-9]\d*$/.test(tag) || Number(tag.slice(1)) > revision)) return err(`invalid revision ${tag} at r${revision}`);
  }
  if (amended && Number(amended.slice(1)) < Number(introduced.slice(1))) return err("amendment precedes introduction");
  if (viewport ? where || width || text_size : !where) return err("write either viewport or where with optional width and text_size");
  if (state !== "all" && list(state).includes("all")) return err("all cannot be combined with named states");
  const kinds = list(verify);
  const measured = kinds.some(k => k === VerifierKind.Measure || k === VerifierKind.Browser);
  const visual = kinds.some(k => k === VerifierKind.Rendered || k === VerifierKind.Perceptual);

  // A text rule can only cite quotes from the reading. Keep examples of broken
  // behavior and the reviewer's argument out of that string.
  const readings: string[] = [];
  const wrong: string[] = [];
  let items: string[] | undefined;
  let review: string | undefined;
  let summary = title ?? "";
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    if (/^  - Reading(?:[., (].*)?:$/.test(line) && !items && !review) items = readings;
    else if (/^  - Wrong builds(?: \(.*\))?:$/.test(line) && items === readings && !review) items = wrong;
    else if (line.startsWith("  - Reviewer-only: ") && !review) review = line.slice("  - Reviewer-only: ".length).trim();
    else if (/^  [^\s*-]/.test(line) && !items && !review) summary += " " + line.trim();
    else if (/^    - \S/.test(line) && items && !review) items.push(line.slice(6));
    else if (/^      \S/.test(line) && items?.length && !review) {
      if (items === wrong && line.startsWith("      - ")) return err("nested wrong build");
      items[items.length - 1] += (line.startsWith("      - ") ? "\n" : " ") + line.trim();
    } else if (/^    [^\s*-]/.test(line) && review) review += " " + line.trim();
    else return err("unexpected or misplaced clause content: " + line.trim().slice(0, 60));
  }
  if (!summary.trim()) return err("missing promise");
  if (measured !== (readings.length > 0) || measured !== (wrong.length > 0) || (!measured && items)) {
    return err("mechanical kinds require Reading and Wrong builds with sub-items");
  }
  if (wrong.some(text => !/^[^:\n]+: \S/.test(text))) return err("wrong builds must name a claim before the sentence");
  if (visual !== !!review || review === "") return err("visual kinds require a Reviewer-only question");
  const question = review?.split(/(?<=[.?!]) (?:No measurement\b|Argument: )/u);
  if (question && (question.length !== 2 || !question[1]?.trim())) return err("write Reviewer-only as a question followed by Argument: and its reason");
  const details = lines.slice(lines.findIndex(line => line.startsWith("  - ")));
  const layouts = where?.includes(",") ? list(where) : where;
  return ok({
    source_obligation_id: document + ":" + id,
    source_revision: "r" + revision,
    complete_meaning: [summary.trim(), ...details].join("\n").trim().replaceAll("**", ""),
    ...(measured ? { reading: readings.join("\n"), wrong_builds: wrong } : {}),
    ...(question ? { reviewer_only: question[0] } : {}),
    applicability: {
      surface, state, consumer,
      ...(viewport ? { viewport } : { where: layouts, ...(width && { width }), ...(text_size && { text_size }) }),
    },
    verifier_kinds: kinds,
  });
}

/** Generate the complete source denominator before routing a single consumer. */
export function obligationsFromBrief(body: string, input: { consumer: string; sha256: string }): Result<ObligationList, string> {
  if (createHash("sha256").update(body).digest("hex") !== input.sha256) return err("brief hash differs from the frozen register");
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  const end = lines.indexOf("---", 1);
  const revisions = lines.slice(1, end).filter(l => /^Revision:/.test(l));
  const revision = Number(/^Revision: ([1-9]\d*)$/.exec(revisions[0] ?? "")?.[1]);
  const document = /^# ([A-Za-z][\w.-]*): .+$/.exec(lines[end + 1] ?? "")?.[1];
  if (lines[0] !== "---" || end < 1 || revisions.length !== 1 || !Number.isSafeInteger(revision) || !document)
    return err("expected brief frontmatter with one Revision and a # DOCUMENT: title");
  const heading = "### Contract (must match)";
  if (lines.slice(0, end).some(line => line.trim() === heading))
    return err("Contract heading inside frontmatter");
  const clauses: string[][] = [];
  let section: "before" | "contract" | "after" = "before";
  let fence: string | undefined;
  for (const line of lines.slice(end + 2)) {
    const text = line.trim();
    const delimiter = text.match(/^(?:`{3,}|~{3,})/)?.[0];
    if (fence) {
      if (text === delimiter && delimiter.startsWith(fence)) fence = undefined;
      continue;
    }
    if (delimiter) {
      if (section === "contract") return err("code fence inside Contract");
      fence = delimiter;
      continue;
    }
    if (/^#+\s+.*\b(?:Amendments?|Obligation\s+IDs?)\b/i.test(text))
      return err("resolve amendments and appended obligation labels in the source register before generating");
    // Count headings only in prose. Illustrative snippets can contain shell
    // comments and even a complete example of a different brief.
    if (/^# [A-Za-z][\w.-]*:/.test(text)) return err("ambiguous brief title");
    if (text === heading) {
      if (line !== heading || section !== "before") return err("expected one Contract (must match) section");
      section = "contract";
      continue;
    }
    if (/^### Illustrative\b/.test(line) || /^## Verification Obligations\b/.test(line)) section = "after";
    if (section === "contract" && line.startsWith("- ")) {
      clauses.push([line]);
      continue;
    }
    if (definition.test(text)) return err("definition outside a top-level Contract clause: " + text.slice(0, 60));
    if (section === "contract" && text) {
      if (!clauses.length || !line.startsWith("  ")) return err("unexpected Contract content: " + line.slice(0, 60));
      clauses.at(-1)!.push(line);
    }
  }
  if (fence) return err("unclosed code fence");
  if (!clauses.length) return err("empty Contract section");
  const obligations = [];
  for (const lines of clauses) {
    const item = clauseOf(lines, document, revision, input.consumer);
    if (!item.ok) return err(lines[0]!.split(" ").slice(0, 2).join(" ") + " " + item.error);
    obligations.push(item.value);
  }
  if (!distinctWords(obligations.map(o => String(o["source_obligation_id"])))) return err("duplicate clause id");
  const decoded = decodeObligationList({ schema_version: "1", ledger_ref: `${document} r${revision} sha256:${input.sha256}`, obligations });
  return decoded.ok ? decoded : err(decoded.error.path + " " + decoded.error.message);
}

/** The same clause can be owed on several surfaces. Every clause needs an owner.
 * Filter whole entries so an outcome control, disposition or evidence kind is never dropped. */
export function partitionsOf(list: ObligationList, owners: Readonly<Record<string, readonly string[]>>): Result<Map<string, ObligationList>, string> {
  const short = (id: string) => id.split(":").at(-1)!;
  const fullIds = new Set(list.obligations.map(o => o.source_obligation_id));
  if (list.review_evidence_routes?.some(r => !fullIds.has(r.obligation_id))) return err("review route refers to an unknown obligation");
  const ids = list.obligations.map(o => short(o.source_obligation_id));
  if (!ids.length || !distinctWords(ids)) return err("expected one non-empty brief with unique clause ids");
  const remaining = new Set(ids);
  const result = new Map<string, ObligationList>();
  for (const [owner, clauses] of Object.entries(owners)) {
    if (!owner.trim() || !clauses.length || !distinctWords(clauses)) return err(owner + " has duplicate or empty assignments");
    for (const id of clauses) {
      if (!ids.includes(id)) return err("unknown source clause " + id);
      remaining.delete(id);
    }
    const owns = (id: string) => clauses.includes(short(id));
    const obligations = list.obligations.filter(o => owns(o.source_obligation_id));
    for (const o of obligations) {
      const control = o.outcome?.healthy_control_ref;
      if (control && (!fullIds.has(control) || !owns(control))) return err(owner + " lacks healthy control " + control);
    }
    const routes = list.review_evidence_routes?.filter(r => owns(r.obligation_id));
    result.set(owner, { ...list, obligations, ...(routes && { review_evidence_routes: routes }) });
  }
  if (remaining.size) return err("unassigned clauses: " + [...remaining].join(", "));
  return ok(result);
}
