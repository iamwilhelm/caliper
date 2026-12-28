// NOTE SIS-1817 U5 / KTD10 / ADR-0094:D30 / ADR-0094:D77 / ADR-0094:D78 / ADR-0094:D79 — the line rule's shape. The
// contract decoder keeps `expected.line` an open record (one malformed line must not block the contract), so this
// module is the ONE typed reading of it: the load hook refuses with it and the operator judges with it, and the two
// can never read a line differently. Every claim is answered (cited or `unclaimed`) and is never defaulted: a parser
// that filled a missing claim with `unclaimed` would load the ticket's named violator. The claims are an enum and
// each has one parameter schema in an exhaustive record, so a claim added later (ADR-0094:D27) does not compile
// until its parameters, its refusals and its evaluator exist.
import * as Schema from "effect/Schema";
import { CardinalityKind, OperatorId, OperatorVersion } from "../enums";
import { err, ok, type Result } from "../result";
import { decodeWith, FiniteNumber, NonEmptyString, PositiveInteger } from "../schema/decode";
import type { Declaration, Source, Operands, RuleSubject } from "../dvl/operands";
import { RefusalScope, type LoadRefusal } from "../validate/refusal";

/** ADR-0094:D30's eight claims, in the member names a line writes. */
export enum LineClaim {
  InOrder = "in_order",
  OnOneLine = "on_one_line",
  EvenGaps = "even_gaps",
  StartsAt = "starts_at",
  GivesWay = "gives_way",
  Equal = "equal",
  NearerThan = "nearer_than",
  HidesOnlyWhenNotFit = "hides_only_when_not_fit",
}
export const LINE_CLAIMS: readonly LineClaim[] = Object.values(LineClaim);

/** ADR-0094:D79 — the quantity `equal` compares. */
export enum LineQuantity {
  Width = "width",
  Height = "height",
  FontSize = "font_size",
}

export const UNCLAIMED = "unclaimed";

const Cites = { cites: Schema.Array(NonEmptyString) };
const Floor = FiniteNumber.pipe(Schema.filter((n) => n >= 0, { message: () => "a floor is CSS px, 0 or more" }));
const PartPair = Schema.Tuple(NonEmptyString, NonEmptyString);

/**
 * Each claim's members: its `cites` and its parameters, nothing else. Excess members are refused (the decode helper
 * rejects them), which is how a claim that writes its own arithmetic (`gap`, `room`) fails to load
 * (ADR-0094:D-legacy-1): only parts, `within`, floors and the tolerance reach a claim.
 */
const CLAIM_SCHEMAS = {
  [LineClaim.InOrder]: Schema.Struct(Cites),
  [LineClaim.OnOneLine]: Schema.Struct(Cites),
  [LineClaim.EvenGaps]: Schema.Struct(Cites),
  [LineClaim.StartsAt]: Schema.Struct({ ...Cites, part: NonEmptyString }),
  [LineClaim.GivesWay]: Schema.Struct({ ...Cites, order: Schema.NonEmptyArray(NonEmptyString) }),
  [LineClaim.Equal]: Schema.Struct({ ...Cites, parts: Schema.Array(NonEmptyString).pipe(Schema.filter((ps) => ps.length >= 2, { message: () => "equal names two or more parts" })), of: Schema.Enums(LineQuantity) }),
  [LineClaim.NearerThan]: Schema.Struct({ ...Cites, nearer: PartPair, than: PartPair }),
  [LineClaim.HidesOnlyWhenNotFit]: Schema.Struct({ ...Cites, within: NonEmptyString, parts: Schema.NonEmptyArray(NonEmptyString) }),
} satisfies Readonly<Record<LineClaim, Schema.Schema.AnyNoContext>>;

export type ClaimParams = { readonly [K in LineClaim]: (typeof CLAIM_SCHEMAS)[K]["Type"] };
const CLAIM_DECODERS: { readonly [K in LineClaim]: (input: unknown) => Result<ClaimParams[K], { readonly message: string; readonly path: string }> } = {
  [LineClaim.InOrder]: decodeWith(CLAIM_SCHEMAS[LineClaim.InOrder]),
  [LineClaim.OnOneLine]: decodeWith(CLAIM_SCHEMAS[LineClaim.OnOneLine]),
  [LineClaim.EvenGaps]: decodeWith(CLAIM_SCHEMAS[LineClaim.EvenGaps]),
  [LineClaim.StartsAt]: decodeWith(CLAIM_SCHEMAS[LineClaim.StartsAt]),
  [LineClaim.GivesWay]: decodeWith(CLAIM_SCHEMAS[LineClaim.GivesWay]),
  [LineClaim.Equal]: decodeWith(CLAIM_SCHEMAS[LineClaim.Equal]),
  [LineClaim.NearerThan]: decodeWith(CLAIM_SCHEMAS[LineClaim.NearerThan]),
  [LineClaim.HidesOnlyWhenNotFit]: decodeWith(CLAIM_SCHEMAS[LineClaim.HidesOnlyWhenNotFit]),
};

export enum ClaimKind {
  Unclaimed = "unclaimed",
  Claimed = "claimed",
}
export type ClaimState<K extends LineClaim> = { readonly kind: ClaimKind.Unclaimed } | { readonly kind: ClaimKind.Claimed; readonly params: ClaimParams[K] };
export type LineClaims = { readonly [K in LineClaim]: ClaimState<K> };

export enum PartMarkKind {
  /** The part must be there in every scope element (ADR-0094:D78). */
  Unmarked = "unmarked",
  /** "Where it shows": judged only where it shows, present in `count` scope elements (ADR-0094:D76, ADR-0094:D78). */
  WhereItShows = "where-it-shows",
}
export type PartMark = { readonly kind: PartMarkKind.Unmarked } | { readonly kind: PartMarkKind.WhereItShows; readonly count: number };
/** One part of a line. `floor` is written only for a part a gives-way or fits claim names (ADR-0094:D79). */
export type LinePart = { readonly subject: string; readonly floor?: number; readonly mark: PartMark };
export type Line = { readonly parts: readonly LinePart[]; readonly claims: LineClaims };

/** One reason a line does not load; the code is stable, the detail names the claim or the part. */
export type LineProblem = { readonly code: string; readonly detail: string };

const PartEntrySchema = Schema.Union(
  NonEmptyString,
  Schema.Struct({ subject: NonEmptyString, floor: Schema.optional(Floor), where_it_shows: Schema.optional(Schema.Struct({ count: PositiveInteger })) }),
);
const decodePartEntry = decodeWith(PartEntrySchema);

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

function parsePart(entry: unknown, i: number): Result<LinePart, LineProblem> {
  const d = decodePartEntry(entry);
  if (!d.ok) return err({ code: "line:part-invalid", detail: `parts[${i}] is neither a subject id nor { subject, floor?, where_it_shows?: { count } }: ${d.error.path === "" ? "" : `${d.error.path}: `}${d.error.message}` });
  const v = d.value;
  if (typeof v === "string") return ok({ subject: v, mark: { kind: PartMarkKind.Unmarked } });
  const mark: PartMark = v.where_it_shows === undefined ? { kind: PartMarkKind.Unmarked } : { kind: PartMarkKind.WhereItShows, count: v.where_it_shows.count };
  return ok(v.floor === undefined ? { subject: v.subject, mark } : { subject: v.subject, floor: v.floor, mark });
}

function parseClaim<K extends LineClaim>(claim: K, raw: unknown): Result<ClaimState<K>, LineProblem> {
  if (raw === undefined) return err({ code: "line:claim-missing", detail: `claim ${claim} is missing; every claim is cited or written \`"unclaimed"\` (ADR-0094:D30)` });
  if (raw === UNCLAIMED) return ok({ kind: ClaimKind.Unclaimed });
  if (!isObject(raw) || !("cites" in raw)) return err({ code: "line:claim-unanswered", detail: `claim ${claim} is neither \`"unclaimed"\` nor an object with \`cites\` (ADR-0094:D77)` });
  const d = CLAIM_DECODERS[claim](raw);
  if (!d.ok) return err({ code: "line:claim-params", detail: `claim ${claim}: ${d.error.path === "" ? "" : `${d.error.path}: `}${d.error.message}` });
  return ok({ kind: ClaimKind.Claimed, params: d.value });
}

/** The repeated members of a list, each once. */
function repeated(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const i of items) (seen.has(i) ? out : seen).add(i);
  return [...out];
}

/** The subjects a claim's parameters name that must be parts of the line, with where each is written. */
function partRefs(claims: LineClaims): readonly { readonly claim: LineClaim; readonly subject: string }[] {
  const refs: { claim: LineClaim; subject: string }[] = [];
  const add = (claim: LineClaim, subjects: readonly string[]) => refs.push(...subjects.map((subject) => ({ claim, subject })));
  const gw = claims[LineClaim.GivesWay];
  if (gw.kind === ClaimKind.Claimed) add(LineClaim.GivesWay, gw.params.order);
  const eq = claims[LineClaim.Equal];
  if (eq.kind === ClaimKind.Claimed) add(LineClaim.Equal, eq.params.parts);
  const nt = claims[LineClaim.NearerThan];
  if (nt.kind === ClaimKind.Claimed) add(LineClaim.NearerThan, [...nt.params.nearer, ...nt.params.than]);
  const fit = claims[LineClaim.HidesOnlyWhenNotFit];
  if (fit.kind === ClaimKind.Claimed) add(LineClaim.HidesOnlyWhenNotFit, fit.params.parts);
  return refs;
}

/** The parts a claim names that must carry a floor (ADR-0094:D79): gives way's order and the fits claim's parts. */
function flooredRefs(claims: LineClaims): readonly { readonly claim: LineClaim; readonly subject: string }[] {
  const gw = claims[LineClaim.GivesWay];
  const fit = claims[LineClaim.HidesOnlyWhenNotFit];
  return [
    ...(gw.kind === ClaimKind.Claimed ? gw.params.order.map((subject) => ({ claim: LineClaim.GivesWay, subject })) : []),
    ...(fit.kind === ClaimKind.Claimed ? fit.params.parts.map((subject) => ({ claim: LineClaim.HidesOnlyWhenNotFit, subject })) : []),
  ];
}

/** The checks a line's own members allow, with no rule around it: parts, members, claims and their references. */
function crossChecks(parts: readonly LinePart[], claims: LineClaims): readonly LineProblem[] {
  const out: LineProblem[] = [];
  const index = new Map(parts.map((p, i) => [p.subject, i]));
  for (const { claim, subject } of partRefs(claims)) {
    if (!index.has(subject)) out.push({ code: "line:claim-unknown-part", detail: `claim ${claim} names "${subject}", which is not one of the line's parts` });
  }
  for (const { claim, subject } of flooredRefs(claims)) {
    const part = parts.find((p) => p.subject === subject);
    if (part !== undefined && part.floor === undefined) out.push({ code: "line:floor-missing", detail: `claim ${claim} names part "${subject}", which carries no floor; a part gives way or hides against a floor written in the rule (ADR-0094:D79)` });
  }
  const gw = claims[LineClaim.GivesWay];
  if (gw.kind === ClaimKind.Claimed && repeated(gw.params.order).length > 0) out.push({ code: "line:claim-params", detail: `claim gives_way names ${repeated(gw.params.order).join(", ")} more than once in \`order\`` });
  const eq = claims[LineClaim.Equal];
  if (eq.kind === ClaimKind.Claimed && repeated(eq.params.parts).length > 0) out.push({ code: "line:claim-params", detail: `claim equal names ${repeated(eq.params.parts).join(", ")} more than once in \`parts\`` });
  const nt = claims[LineClaim.NearerThan];
  if (nt.kind === ClaimKind.Claimed) {
    // ADR-0094:D79 — each pair is in list order: a gap is the later part's left edge less the earlier part's right edge.
    for (const [name, [a, b]] of [["nearer", nt.params.nearer], ["than", nt.params.than]] as const) {
      const ia = index.get(a);
      const ib = index.get(b);
      if (ia !== undefined && ib !== undefined && ia >= ib) out.push({ code: "line:claim-params", detail: `claim nearer_than: \`${name}\` [${a}, ${b}] is not a pair in list order` });
    }
  }
  return out;
}

/**
 * The ONE typed reading of `expected.line`: a `Line`, or every problem found (a writer sees all of them at once).
 * No problem is papered over: a missing claim is never `unclaimed`, an unknown member is never ignored.
 */
export function parseLine(raw: unknown): Result<Line, readonly LineProblem[]> {
  if (!isObject(raw)) return err([{ code: "line:missing", detail: "a line rule writes `expected.line`, an object holding `parts` and every claim (ADR-0094:D30)" }]);
  const problems: LineProblem[] = [];
  const known = new Set<string>(["parts", ...LINE_CLAIMS]);
  for (const member of Object.keys(raw)) {
    if (!known.has(member)) problems.push({ code: "line:unknown-member", detail: `the line holds \`${member}\`, which is none of its claims or parameters (ADR-0094:D77)` });
  }
  const rawParts = raw["parts"];
  const parts: LinePart[] = [];
  if (!Array.isArray(rawParts) || rawParts.length === 0) problems.push({ code: "line:parts-empty", detail: "`parts` must be a non-empty list of subjects (ADR-0094:D78)" });
  else {
    rawParts.forEach((entry: unknown, i) => {
      const p = parsePart(entry, i);
      if (p.ok) parts.push(p.value);
      else problems.push(p.error);
    });
    for (const subject of repeated(parts.map((p) => p.subject))) problems.push({ code: "line:part-repeated", detail: `part "${subject}" is listed more than once; each part is listed once (ADR-0094:D78)` });
  }
  const states: Partial<Record<LineClaim, ClaimState<LineClaim>>> = {};
  for (const claim of LINE_CLAIMS) {
    const s = parseClaim(claim, raw[claim]);
    if (s.ok) states[claim] = s.value;
    else problems.push(s.error);
  }
  if (problems.length > 0) return err(problems);
  const claims = states as LineClaims;
  const cross = crossChecks(parts, claims);
  return cross.length > 0 ? err(cross) : ok({ parts, claims });
}

/** The claims of a line that are cited, with their `cites`. */
export function citedClaims(line: Line): readonly { readonly claim: LineClaim; readonly cites: readonly string[] }[] {
  return LINE_CLAIMS.flatMap((claim) => {
    const s = line.claims[claim];
    return s.kind === ClaimKind.Claimed ? [{ claim, cites: s.params.cites }] : [];
  });
}

export const isLineRule = (rule: Pick<Operands, "operator">): boolean => rule.operator.id === OperatorId.Line && rule.operator.version === OperatorVersion.V1;

/**
 * SIS-1817 KTD3 — a line rule writes `subjects: []`; its subjects are its parts, its `starts_at` part and its fits
 * claim's `within`, less the scope subject (the scope is named once, in `for_each`, and the generic path adds it).
 * The generic binding, count and judged-zero checks read these, so a line with a part the binding lacks never
 * passes with nothing bound. A line that does not parse is refused at load, and reads as having no subjects.
 */
export function lineSubjectsOf(rule: Operands): readonly RuleSubject[] {
  const parsed = parseLine(rule.expected.line);
  if (!parsed.ok) return [];
  const line = parsed.value;
  const starts = line.claims[LineClaim.StartsAt];
  const fit = line.claims[LineClaim.HidesOnlyWhenNotFit];
  const ids = [
    ...line.parts.map((p) => p.subject),
    ...(starts.kind === ClaimKind.Claimed ? [starts.params.part] : []),
    ...(fit.kind === ClaimKind.Claimed ? [fit.params.within] : []),
  ];
  const scope = rule.for_each?.subject;
  return [...new Set(ids)].filter((id) => id !== scope).map((semantic_id) => ({ semantic_id, cardinality: { kind: CardinalityKind.AtLeastOne } }));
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
 * The line form's load check (ADR-0094:D77, D78, D79, KTD10), run on the AUTHORED rule: after D37's expansion each
 * instance names one clause, so "a clause no claim cites" would be invisible there. A mark's basis is read from the
 * other rules' TEXT (their subjects), never their results: a rule that depended on another rule's verdict would be
 * the stop-loss's "becoming a language" (ADR-0094:D-legacy-1). `subjectsOf` is the registry's `ruleSubjectsOf`.
 */
export function lineRefusals(rule: Declaration, contract: Source, subjectsOf: (rule: Operands) => readonly RuleSubject[]): readonly LoadRefusal[] {
  if (!isLineRule(rule)) return [];
  const refuse = (p: LineProblem): LoadRefusal => ({ scope: RefusalScope.Rule, rule_id: rule.rule_id, code: p.code, message: `rule ${rule.rule_id}: ${p.detail}` });
  const problems: LineProblem[] = [];
  // ADR-0094:D30 places the line inside a scope; `starts_at` and `within` may name the scope element itself.
  if (rule.for_each === undefined) problems.push({ code: "line:no-scope", detail: "a line rule ranges over the parts of a `for_each` scope, and names none (ADR-0094:D30)" });
  if (rule.subjects.length > 0) problems.push({ code: "line:subjects", detail: `a line rule writes \`subjects: []\`; its subjects are its parts (it lists ${rule.subjects.map((s) => s.semantic_id).join(", ")})` });
  const tolerance = rule.expected.tolerance;
  if (tolerance === undefined) problems.push({ code: "line:tolerance-missing", detail: "a line rule names `expected.tolerance` in CSS px, 0 or more (ADR-0094:D78)" });
  else if (tolerance < 0) problems.push({ code: "line:tolerance-negative", detail: `\`expected.tolerance\` is ${tolerance}; it is CSS px, 0 or more (ADR-0094:D78)` });
  const parsed = parseLine(rule.expected.line);
  if (!parsed.ok) return [...problems, ...parsed.error].map(refuse);
  const line = parsed.value;
  // ADR-0094:D77 — each claim cites clauses drawn from the rule's own, each once; every rule clause is cited by a claim.
  const clauses = rule.cites.map((c) => c.id);
  const cited = citedClaims(line);
  for (const { claim, cites } of cited) {
    if (cites.length === 0) problems.push({ code: "line:cites-empty", detail: `claim ${claim} has an empty \`cites\`; a cited claim names at least one of the rule's clauses (ADR-0094:D77)` });
    const twice = repeated(cites);
    if (twice.length > 0) problems.push({ code: "line:cites-repeated", detail: `claim ${claim} cites ${twice.join(", ")} more than once (ADR-0094:D77)` });
    for (const id of new Set(cites)) {
      if (!clauses.includes(id)) problems.push({ code: "line:cites-foreign", detail: `claim ${claim} cites ${id}, a clause the rule does not cite (it cites ${clauses.join(", ") || "none"}) (ADR-0094:D77)` });
    }
  }
  for (const id of clauses) {
    if (!cited.some((c) => c.cites.includes(id))) problems.push({ code: "line:clause-uncited", detail: `clause ${id} is cited by no claim of the line; each of the rule's clauses is cited by a claim (ADR-0094:D77)` });
  }
  // ADR-0094:D78 — a mark needs another rule that says when the part must show.
  const others = contract.declarations.filter((r) => r !== rule);
  for (const part of line.parts) {
    if (part.mark.kind !== PartMarkKind.WhereItShows) continue;
    if (!others.some((o) => mustShowOf(o, subjectsOf).includes(part.subject))) problems.push({ code: "line:mark-unfounded", detail: `part "${part.subject}" is marked "where it shows", and no other rule names it as an unmarked line part or with a cardinality other than absent (ADR-0094:D78)` });
  }
  return problems.map(refuse);
}
