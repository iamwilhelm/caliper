// NOTE SIS-1819 U5 / U6 / KTD2 / ADR-0094:D84–D86 — the ONE typed reading of the three text forms' bodies. The contract
// decoder keeps `expected.outline`, `expected.equality` and `expected.aria_outline` open records (one malformed part
// must not block the contract), so this module reads them: the form's load check (`textFormRefusals`) and its operator
// both call the same parser, and the two can never read one body two ways. A text-form rule writes `subjects: []`; its
// subjects come from its body (`textSubjectsOf`), as a line's do.
import { CardinalityKind, OperatorId, OperatorVersion } from "../enums";
import { isLineRule, parseLine, PartMarkKind } from "../operators/line-shape";
import { err, ok, type Result } from "../result";
import type { Declaration, Source, Operands, RuleSubject } from "../dvl/operands";
import type { ObligationList } from "../schema/obligations-schema";
import { RefusalScope, type LoadRefusal } from "../validate/refusal";
import { matchValueRefusals, type LabeledMatch } from "./value-refusals";
import { parseMatch, ValueSourceKind, valuePaths, type Match, type ValueProblem } from "./value-source";

/** A shape problem (`text:…`) or a value problem (`value:…`), with where in the body it sits. */
export type TextProblem = { readonly code: string; readonly where: string; readonly detail: string };

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v !== "";
const onlyKeys = (o: Readonly<Record<string, unknown>>, allowed: readonly string[]): boolean => Object.keys(o).every((k) => allowed.includes(k));
const shape = (where: string, detail: string): TextProblem => ({ code: "text:shape-invalid", where, detail });
const fromValue = (where: string, p: ValueProblem): TextProblem => ({ code: p.code, where, detail: p.detail });

/** The parsed body plus every match it holds, labeled, so the load check can read the quotes. */
type Parsed<T> = { readonly body: T; readonly matches: readonly LabeledMatch[] };

function readMatch(raw: unknown, where: string, problems: TextProblem[], matches: LabeledMatch[]): Match | undefined {
  const m = parseMatch(raw);
  if (!m.ok) {
    problems.push(fromValue(where, m.error));
    return undefined;
  }
  matches.push({ where, match: m.value });
  return m.value;
}

// ------------------------------------------------------------------ the closed outline (ADR-0094:D84)

export enum OutlinePartKind {
  Element = "element",
  Piece = "piece",
}

/** D78's mark, as a line part carries it: a marked part is judged only where it shows, and names its scope count. */
export type OutlineMark = { readonly kind: PartMarkKind.Unmarked } | { readonly kind: PartMarkKind.WhereItShows; readonly count: number };

export type OutlinePart =
  | { readonly kind: OutlinePartKind.Element; readonly subject: string; readonly match: Match; readonly mark: OutlineMark }
  | { readonly kind: OutlinePartKind.Piece; readonly match: Match };

export type Outline = { readonly of: string; readonly parts: readonly OutlinePart[] };

/** How a failure names a part: an element part by its subject, a text piece by its 1-based position. */
export const partName = (part: OutlinePart, i: number): string => (part.kind === OutlinePartKind.Element ? `part "${part.subject}"` : `text piece #${i + 1}`);

function parseOutlinePart(raw: unknown, i: number, problems: TextProblem[], matches: LabeledMatch[]): OutlinePart | undefined {
  const at = `outline parts[${i}]`;
  if (!isRecord(raw)) {
    problems.push(shape(at, `a part is { subject, match, where_it_shows? } or { piece }; got ${JSON.stringify(raw)}`));
    return undefined;
  }
  if ("piece" in raw) {
    if (!onlyKeys(raw, ["piece"])) {
      problems.push(shape(at, "a text piece is { piece: <match> } and nothing else"));
      return undefined;
    }
    const match = readMatch(raw["piece"], `outline text piece #${i + 1}`, problems, matches);
    return match === undefined ? undefined : { kind: OutlinePartKind.Piece, match };
  }
  const subject = raw["subject"];
  if (!isId(subject) || !onlyKeys(raw, ["subject", "match", "where_it_shows"])) {
    problems.push(shape(at, `an element part is { subject, match, where_it_shows? }; got ${JSON.stringify(raw)}`));
    return undefined;
  }
  let mark: OutlineMark = { kind: PartMarkKind.Unmarked };
  if ("where_it_shows" in raw) {
    const w = raw["where_it_shows"];
    const count = isRecord(w) && onlyKeys(w, ["count"]) ? w["count"] : undefined;
    if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) {
      problems.push(shape(`outline part "${subject}"`, "`where_it_shows` is { count }, a positive integer (ADR-0094:D76 / D78)"));
      return undefined;
    }
    mark = { kind: PartMarkKind.WhereItShows, count };
  }
  const match = readMatch(raw["match"], `outline part "${subject}"`, problems, matches);
  return match === undefined ? undefined : { kind: OutlinePartKind.Element, subject, match, mark };
}

export function parseOutline(raw: unknown): Result<Parsed<Outline>, readonly TextProblem[]> {
  const problems: TextProblem[] = [];
  const matches: LabeledMatch[] = [];
  if (!isRecord(raw)) return err([shape("outline", "a closed-outline rule writes `expected.outline: { of, parts }` (ADR-0094:D84)")]);
  if (!onlyKeys(raw, ["of", "parts"])) problems.push(shape("outline", `the outline holds \`of\` and \`parts\` only; it holds ${Object.keys(raw).join(", ")}`));
  const of = raw["of"];
  if (!isId(of)) problems.push(shape("outline", "`of` names the region's subject (ADR-0094:D84)"));
  const rawParts = raw["parts"];
  if (!Array.isArray(rawParts) || rawParts.length === 0) {
    problems.push(shape("outline", "`parts` is a non-empty list (ADR-0094:D84)"));
    return err(problems);
  }
  const parts = rawParts.map((p, i) => parseOutlinePart(p, i, problems, matches));
  const subjects = parts.flatMap((p) => (p?.kind === OutlinePartKind.Element ? [p.subject] : []));
  for (const s of new Set(subjects)) {
    if (subjects.filter((x) => x === s).length > 1) problems.push(shape(`outline part "${s}"`, "an element part is listed once"));
    if (s === of) problems.push(shape(`outline part "${s}"`, "a part is not the region itself"));
  }
  if (problems.length > 0 || !isId(of)) return err(problems);
  return ok({ body: { of, parts: parts as OutlinePart[] }, matches });
}

// ------------------------------------------------------------------ region equality (ADR-0094:D85)

export type Equality = { readonly of: string; readonly is: readonly string[] };

export function parseEquality(raw: unknown): Result<Parsed<Equality>, readonly TextProblem[]> {
  if (!isRecord(raw)) return err([shape("equality", "a region-equality rule writes `expected.equality: { of, is }` (ADR-0094:D85)")]);
  const problems: TextProblem[] = [];
  if (!onlyKeys(raw, ["of", "is"])) problems.push(shape("equality", `the equality holds \`of\` and \`is\` only; it holds ${Object.keys(raw).join(", ")}`));
  const of = raw["of"];
  const is = raw["is"];
  if (!isId(of)) problems.push(shape("equality", "`of` names a subject (ADR-0094:D85)"));
  if (!Array.isArray(is) || is.length === 0 || !is.every(isId)) problems.push(shape("equality", "`is` is a non-empty ordered list of subjects (ADR-0094:D85)"));
  else {
    if (new Set(is).size !== is.length) problems.push(shape("equality", "`is` names each region once"));
    if (isId(of) && is.includes(of)) problems.push(shape("equality", `\`is\` names "${of}", the region it is compared with`));
  }
  if (problems.length > 0 || !isId(of) || !Array.isArray(is)) return err(problems);
  return ok({ body: { of, is: is as string[] }, matches: [] });
}

// ------------------------------------------------------------------ the accessibility outline (ADR-0094:D86)

export enum AriaOutlineNodeKind {
  Role = "role",
  Text = "text",
}

/** ADR-0094:D86's closed state set. `checked` and `pressed` may also be "mixed"; `level` is an integer. */
export type AriaStates = {
  readonly checked?: boolean | "mixed";
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly pressed?: boolean | "mixed";
  readonly selected?: boolean;
  readonly level?: number;
};
const BOOLEAN_STATES = ["checked", "disabled", "expanded", "pressed", "selected"] as const;
const MIXED_STATES: readonly string[] = ["checked", "pressed"];

export type AriaOutlineNode =
  | {
      readonly kind: AriaOutlineNodeKind.Role;
      readonly role: string;
      /** No `name` key: the name is not judged. */
      readonly name: Match | null;
      readonly states: AriaStates;
      /** No `children` key: the children are not judged; `[]` says the node has none. */
      readonly children: readonly AriaOutlineNode[] | null;
    }
  | { readonly kind: AriaOutlineNodeKind.Text; readonly text: Match };

export type AriaOutline = { readonly exact?: true; readonly of: string; readonly nodes: readonly AriaOutlineNode[] };

/** How a failure names a listed node: its role and name quote, or its text. */
export function nodeName(node: AriaOutlineNode): string {
  const valueOf = (m: Match | null): string => (m === null || m.mode === "some text" ? "" : m.value.kind === ValueSourceKind.Quote ? ` ${JSON.stringify(m.value.text)}` : "");
  return node.kind === AriaOutlineNodeKind.Role ? `${node.role}${valueOf(node.name)}` : `text${valueOf(node.text)}`;
}

function parseStates(raw: unknown, where: string, problems: TextProblem[]): AriaStates | undefined {
  if (!isRecord(raw)) {
    problems.push(shape(where, "`states` is an object"));
    return undefined;
  }
  const out: Record<string, boolean | "mixed" | number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "level") {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        problems.push(shape(where, `\`level\` is an integer; got ${JSON.stringify(value)} (ADR-0094:D86)`));
        continue;
      }
      out[key] = value;
      continue;
    }
    if (!(BOOLEAN_STATES as readonly string[]).includes(key)) {
      problems.push(shape(where, `state \`${key}\` is not one of ${[...BOOLEAN_STATES, "level"].join(", ")} (ADR-0094:D86)`));
      continue;
    }
    if (typeof value === "boolean" || (value === "mixed" && MIXED_STATES.includes(key))) {
      out[key] = value;
      continue;
    }
    problems.push(shape(where, `state \`${key}\` is true or false${MIXED_STATES.includes(key) ? ' or "mixed"' : ""}; got ${JSON.stringify(value)} (ADR-0094:D86)`));
  }
  return out as AriaStates;
}

/**
 * One authored node and its children. NOTE recursive over the AUTHORED outline only, whose depth is the rule's own
 * nesting (a handful of levels), never the page's; the snapshot itself is parsed iteratively (`aria-snapshot.ts`).
 */
function parseAriaNode(raw: unknown, where: string, problems: TextProblem[], matches: LabeledMatch[]): AriaOutlineNode | undefined {
  if (!isRecord(raw)) {
    problems.push(shape(where, `a node is { role, name?, states?, children? } or { text }; got ${JSON.stringify(raw)}`));
    return undefined;
  }
  if ("text" in raw) {
    if (!onlyKeys(raw, ["text"])) {
      problems.push(shape(where, "a text node is { text: <match> } and nothing else"));
      return undefined;
    }
    const text = readMatch(raw["text"], `${where} text`, problems, matches);
    return text === undefined ? undefined : { kind: AriaOutlineNodeKind.Text, text };
  }
  const role = raw["role"];
  if (!isId(role) || !onlyKeys(raw, ["role", "name", "states", "children"])) {
    problems.push(shape(where, `a role node is { role, name?, states?, children? }; got ${JSON.stringify(raw)}`));
    return undefined;
  }
  const here = `${where} ${role}`;
  const name = "name" in raw ? readMatch(raw["name"], `${here} name`, problems, matches) : null;
  const states = "states" in raw ? parseStates(raw["states"], here, problems) : {};
  let children: AriaOutlineNode[] | null = null;
  if ("children" in raw) {
    const list = raw["children"];
    if (!Array.isArray(list)) problems.push(shape(here, "`children` is a list of nodes"));
    else children = list.flatMap((c, i) => parseAriaNode(c, `${here} > children[${i}]`, problems, matches) ?? []);
  }
  if (name === undefined || states === undefined) return undefined;
  return { kind: AriaOutlineNodeKind.Role, role, name, states, children };
}

export function parseAriaOutline(raw: unknown): Result<Parsed<AriaOutline>, readonly TextProblem[]> {
  if (!isRecord(raw)) return err([shape("aria_outline", "an accessibility-outline rule writes `expected.aria_outline: { of, nodes }` (ADR-0094:D86)")]);
  const problems: TextProblem[] = [];
  const matches: LabeledMatch[] = [];
  if (!onlyKeys(raw, ["of", "nodes", "exact"]) || ("exact" in raw && raw.exact !== true))
    problems.push(shape("aria_outline", "the outline holds of, nodes and optionally exact: true"));
  const of = raw["of"];
  if (!isId(of)) problems.push(shape("aria_outline", "`of` names a subject (ADR-0094:D86)"));
  const list = raw["nodes"];
  if (!Array.isArray(list) || list.length === 0) {
    problems.push(shape("aria_outline", "`nodes` is a non-empty list (ADR-0094:D86)"));
    return err(problems);
  }
  const nodes = list.flatMap((n, i) => parseAriaNode(n, `aria node #${i + 1}`, problems, matches) ?? []);
  if (problems.length > 0 || !isId(of)) return err(problems);
  return ok({ body: { of, nodes, ...(raw.exact === true && { exact: true as const }) }, matches });
}

// ------------------------------------------------------------------ the forms' members (ADR-0094:D62)

const isForm = (rule: Pick<Operands, "operator">, id: OperatorId): boolean => rule.operator.id === id && rule.operator.version === OperatorVersion.V1;
const one = { kind: CardinalityKind.One } as const;

/**
 * KTD2 — the subjects the evaluator's generic checks read for a text-form rule: the `of` region, and for an outline its
 * unmarked element parts, for an equality its `is` regions, each `one`. A marked part is left out: it may be absent or
 * not show (ADR-0094:D84 / D78), so a zero count of it is never the judged zero ADR-0094:D61 refuses; the operator
 * still requires its subject in the capture.
 */
export function textSubjectsOf(rule: Operands): readonly RuleSubject[] {
  const ids = (() => {
    if (isForm(rule, OperatorId.ClosedOutline)) {
      const p = parseOutline(rule.expected.outline);
      return p.ok ? [p.value.body.of, ...p.value.body.parts.flatMap((x) => (x.kind === OutlinePartKind.Element && x.mark.kind === PartMarkKind.Unmarked ? [x.subject] : []))] : [];
    }
    if (isForm(rule, OperatorId.RegionEquality)) {
      const p = parseEquality(rule.expected.equality);
      return p.ok ? [p.value.body.of, ...p.value.body.is] : [];
    }
    if (isForm(rule, OperatorId.AccessibilityOutline)) {
      const p = parseAriaOutline(rule.expected.aria_outline);
      return p.ok ? [p.value.body.of] : [];
    }
    return [];
  })();
  return [...new Set(ids)].map((semantic_id) => ({ semantic_id, cardinality: one }));
}

/**
 * KTD4 — the subjects whose containment and document order the collector records: a closed outline's `of` and every
 * element part (a marked one included), and region equality's `of` and `is` regions. An accessibility outline reads
 * neither, and a text piece names no subject.
 */
export function textSubjectIdsOf(rule: Operands): readonly string[] {
  if (isForm(rule, OperatorId.ClosedOutline)) {
    const p = parseOutline(rule.expected.outline);
    return p.ok ? [p.value.body.of, ...p.value.body.parts.flatMap((x) => (x.kind === OutlinePartKind.Element ? [x.subject] : []))] : [];
  }
  if (isForm(rule, OperatorId.RegionEquality)) {
    const p = parseEquality(rule.expected.equality);
    return p.ok ? [p.value.body.of, ...p.value.body.is] : [];
  }
  return [];
}

/** KTD5 — the subject an accessibility outline snapshots: its `of`, and nothing else (ADR-0094:PA-25). */
export function ariaSubjectIdsOf(rule: Operands): readonly string[] {
  if (!isForm(rule, OperatorId.AccessibilityOutline)) return [];
  const p = parseAriaOutline(rule.expected.aria_outline);
  return p.ok ? [p.value.body.of] : [];
}

/** Every match a text-form rule's body holds (none when it does not parse; its refusal says why). */
function matchesOf(rule: Operands): readonly LabeledMatch[] {
  if (isForm(rule, OperatorId.ClosedOutline)) {
    const p = parseOutline(rule.expected.outline);
    return p.ok ? p.value.matches : [];
  }
  if (isForm(rule, OperatorId.AccessibilityOutline)) {
    const p = parseAriaOutline(rule.expected.aria_outline);
    return p.ok ? p.value.matches : [];
  }
  return [];
}

/** KTD9 — the record paths a rule's `{ record }` values read (numbers-from-to's `to` included), declared to the hook. */
export function textRecordReads(rule: Operands): readonly (readonly string[])[] {
  return matchesOf(rule).flatMap(({ match }) => (match.mode !== "some text" && match.value.kind === ValueSourceKind.Record ? valuePaths(match.value) : []));
}

/** KTD9 — one `{ table, field }` a rule's `{ fixture }` values read; the evaluator resolves each once per capture. */
export type FixtureRead = { readonly table: string; readonly field: readonly string[] };

export const fixtureReadKey = (read: FixtureRead): string => `${read.table}|${read.field.join(".")}`;

export function textFixtureReads(rule: Operands): readonly FixtureRead[] {
  return matchesOf(rule).flatMap(({ match }) => {
    if (match.mode === "some text" || match.value.kind !== ValueSourceKind.Fixture) return [];
    const table = match.value.table;
    return valuePaths(match.value).map((field) => ({ table, field }));
  });
}

/** ADR-0094:D78 — the subjects another rule says must show: a line's unmarked parts, or any rule's non-absent subjects. */
function mustShowOf(other: Operands, subjectsOf: (rule: Operands) => readonly RuleSubject[]): readonly string[] {
  if (isLineRule(other)) {
    const parsed = parseLine(other.expected.line);
    return parsed.ok ? parsed.value.parts.filter((p) => p.mark.kind === PartMarkKind.Unmarked).map((p) => p.subject) : [];
  }
  return subjectsOf(other).filter((s) => s.cardinality.kind !== CardinalityKind.Absent).map((s) => s.semantic_id);
}

/**
 * The text forms' load check (ADR-0094:D62's hook), run on the AUTHORED rule. Every refusal is rule-scoped: the shape
 * of the body, its match values (ADR-0094:D90–D94), each quote against the cited clauses' readings (ADR-0094:D92),
 * `subjects: []` (KTD2), and a marked part's basis (ADR-0094:D78, read from the other rules' text, never their verdicts).
 * `subjectsOf` is the registry's `ruleSubjectsOf`, handed in so this module does not import the registry.
 */
export function textFormRefusals(rule: Declaration, contract: Source, obligations: ObligationList | undefined, subjectsOf: (rule: Operands) => readonly RuleSubject[]): readonly LoadRefusal[] {
  const { issues, matches } = textFormStructure(rule, contract, subjectsOf);
  // A quote is checked against the readings; with no obligation list handed in there is no reading, so none loads.
  return [...issues, ...matchValueRefusals(rule, matches, obligations ?? { schema_version: "1", ledger_ref: "-", obligations: [] })];
}

// Designer lint can check part membership and visibility witnesses before the
// brief is linked. Quotation is checked only with the actual cited readings.
export function textFormStructure(rule: Declaration, contract: Source, subjectsOf: (rule: Operands) => readonly RuleSubject[]) {
  const refuse = (p: TextProblem): LoadRefusal => ({ scope: RefusalScope.Rule, rule_id: rule.rule_id, code: p.code, message: `rule ${rule.rule_id}: ${p.where}: ${p.detail}` });
  const out: LoadRefusal[] = [];
  if (rule.subjects.length > 0) out.push(refuse(shape("subjects", `a text-form rule writes \`subjects: []\`; its subjects come from its body (it lists ${rule.subjects.map((s) => s.semantic_id).join(", ")})`)));
  const parsed = isForm(rule, OperatorId.ClosedOutline) ? parseOutline(rule.expected.outline) : isForm(rule, OperatorId.RegionEquality) ? parseEquality(rule.expected.equality) : parseAriaOutline(rule.expected.aria_outline);
  if (!parsed.ok) return { issues: [...out, ...parsed.error.map(refuse)], matches: [] };
  if (isForm(rule, OperatorId.ClosedOutline)) {
    const outline = parsed.value.body as Outline;
    const others = contract.declarations.filter((r) => r !== rule);
    for (const part of outline.parts) {
      if (part.kind !== OutlinePartKind.Element || part.mark.kind !== PartMarkKind.WhereItShows) continue;
      if (!others.some((o) => mustShowOf(o, subjectsOf).includes(part.subject))) out.push(refuse({ code: "text:mark-unfounded", where: `outline part "${part.subject}"`, detail: `part "${part.subject}" is marked "where it shows", and no other rule names it as an unmarked line part or with a cardinality other than absent (ADR-0094:D78)` }));
    }
  }
  return { issues: out, matches: parsed.value.matches };
}

/** Whether a rule is one of the three text forms, so each form's check runs on its own rules only. */
export const isTextFormRule = (rule: Operands, id: OperatorId): boolean => isForm(rule, id);

