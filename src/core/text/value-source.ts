// NOTE SIS-1819 U2 / KTD3 / ADR-0094:D35 / ADR-0094:D90–D94 (PA-26–PA-28) — how a match value is written and where it
// comes from. A value is a TAGGED source, `{ quote }`, `{ record, change? }` or `{ fixture: { table, field }, change? }`
// (or `[]` for `numbers`), so the load check never guesses whether a literal was copied: any other shape — a bare
// string, a number, a non-empty list, an object of no known source, two sources at once — is a copied literal by its
// shape (ADR-0094:D91). `change` is ONE object, so a second change has nowhere to go (ADR-0094:D94). This module is the
// one reader of a match: the text forms' load checks and their operators both call `parseMatch`, so the two can never
// read one value two ways.
import { err, ok, type Result } from "../result";
import { ChangeKind, CHANGE_KINDS, type Change } from "./changes";
import { MATCH_MODES, MatchMode, normalizeText } from "./match";

export enum ValueSourceKind {
  Quote = "quote",
  Record = "record",
  Fixture = "fixture",
  /** `numbers`' empty list: the text holds no number (ADR-0094:D90). */
  NoNumbers = "no-numbers",
}

export type ValueSource =
  | { readonly kind: ValueSourceKind.Quote; readonly text: string }
  | { readonly kind: ValueSourceKind.Record; readonly path: readonly string[]; readonly change: Change | null }
  | { readonly kind: ValueSourceKind.Fixture; readonly table: string; readonly field: readonly string[]; readonly change: Change | null }
  | { readonly kind: ValueSourceKind.NoNumbers };

export type ValuedMode = Exclude<MatchMode, MatchMode.SomeText>;
export type Match = { readonly mode: MatchMode.SomeText } | { readonly mode: ValuedMode; readonly value: ValueSource };

/** plan-0652 U3's refusal codes, each rule-scoped (ADR-0094:D60). */
export enum ValueCode {
  CopiedLiteral = "value:copied-literal",
  NotQuoted = "value:not-quoted",
  WrongKind = "value:wrong-kind",
  ChangeInvalid = "value:change-invalid",
}

export type ValueProblem = { readonly code: ValueCode; readonly detail: string };

const problem = (code: ValueCode, detail: string): ValueProblem => ({ code, detail });
const show = (v: unknown): string => JSON.stringify(v) ?? String(v);
const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const isPath = (v: unknown): v is readonly string[] => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string" && s !== "");
const onlyKeys = (o: Readonly<Record<string, unknown>>, allowed: readonly string[]): boolean => Object.keys(o).every((k) => allowed.includes(k));

/** ADR-0094:D94 — one change object of a known kind, with exactly its parameter; a list or a nested change is refused. */
function parseChange(raw: unknown, mode: ValuedMode): Result<Change, ValueProblem> {
  const bad = (detail: string) => err(problem(ValueCode.ChangeInvalid, `change ${show(raw)}: ${detail} (ADR-0094:D94)`));
  if (Array.isArray(raw)) return bad("a value takes at most one change, written as one object, never a list");
  if (!isRecord(raw)) return bad("a change is one object `{ kind, … }`");
  const kind = raw["kind"];
  if (typeof kind !== "string" || !CHANGE_KINDS.includes(kind)) return bad(`unknown kind; the kinds are ${CHANGE_KINDS.join(", ")}`);
  const type = kind as ChangeKind;
  switch (type) {
    case ChangeKind.LastSegmentWithSlash:
    case ChangeKind.LastSegment:
    case ChangeKind.AllButLastSegment:
    case ChangeKind.UnderscoresAsSpaces:
    case ChangeKind.JsonPretty:
      if (!onlyKeys(raw, ["kind"])) return bad(`${kind} takes no parameter (a change inside a change does not combine)`);
      return ok({ kind: type });
    case ChangeKind.FirstChars: {
      const n = raw["n"];
      if (!onlyKeys(raw, ["kind", "n"])) return bad("first-chars takes only `n`");
      if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) return bad("first-chars needs `n`, a positive integer");
      return ok({ kind: ChangeKind.FirstChars, n });
    }
    case ChangeKind.NumbersFromTo: {
      const to = raw["to"];
      if (!onlyKeys(raw, ["kind", "to"])) return bad("numbers-from-to takes only `to`");
      if (!isPath(to)) return bad("numbers-from-to needs `to`, a field path (a non-empty list of names)");
      if (mode !== MatchMode.Numbers) return bad(`numbers-from-to feeds only \`numbers\`, and this part's mode is \`${mode}\``);
      return ok({ kind: ChangeKind.NumbersFromTo, to });
    }
  }
}

/** The change a source carries, or null; a `change` member that is not one valid change refuses the value. */
function changeOf(raw: Readonly<Record<string, unknown>>, mode: ValuedMode): Result<Change | null, ValueProblem> {
  if (!("change" in raw)) return ok(null);
  return parseChange(raw["change"], mode);
}

/** ADR-0094:D91 — exactly one tagged source, or a copied literal. */
function parseValue(raw: unknown, mode: ValuedMode): Result<ValueSource, ValueProblem> {
  if (Array.isArray(raw) && raw.length === 0) {
    return mode === MatchMode.Numbers ? ok({ kind: ValueSourceKind.NoNumbers }) : err(problem(ValueCode.WrongKind, `the empty list is a \`numbers\` value only, and this part's mode is \`${mode}\` (ADR-0094:D91)`));
  }
  const literal = err(problem(ValueCode.CopiedLiteral, `the value ${show(raw)} is a copied literal; write { quote }, { record } or { fixture } (ADR-0094:D91)`));
  if (!isRecord(raw)) return literal;
  const sources = Object.keys(raw).filter((k) => k === "quote" || k === "record" || k === "fixture");
  if (sources.length !== 1) return literal;
  const source = sources[0];
  if (source === "quote") {
    if (!onlyKeys(raw, ["quote", "change"])) return literal;
    if ("change" in raw) return err(problem(ValueCode.ChangeInvalid, `the quote ${show(raw["quote"])} takes no change; a quote is the brief's own words (ADR-0094:D92)`));
    const text = raw["quote"];
    if (typeof text !== "string" || normalizeText(text) === "") return err(problem(ValueCode.WrongKind, `a quote is a non-empty string; got ${show(text)}`));
    if (mode === MatchMode.Word && /\s/u.test(normalizeText(text))) return err(problem(ValueCode.WrongKind, `\`word\` takes a value with no whitespace; the quote ${show(text)} has some (ADR-0094:D90)`));
    return ok({ kind: ValueSourceKind.Quote, text });
  }
  if (source === "record") {
    if (!onlyKeys(raw, ["record", "change"])) return literal;
    const path = raw["record"];
    if (!isPath(path)) return err(problem(ValueCode.WrongKind, `a record value names a field path (a non-empty list of names); got ${show(path)}`));
    const change = changeOf(raw, mode);
    return change.ok ? ok({ kind: ValueSourceKind.Record, path, change: change.value }) : change;
  }
  if (!onlyKeys(raw, ["fixture", "change"])) return literal;
  const fixture = raw["fixture"];
  if (!isRecord(fixture) || !onlyKeys(fixture, ["table", "field"]) || typeof fixture["table"] !== "string" || fixture["table"] === "" || !isPath(fixture["field"])) {
    return err(problem(ValueCode.WrongKind, `a fixture value is { fixture: { table, field } }, field a non-empty list of names; got ${show(fixture)}`));
  }
  const change = changeOf(raw, mode);
  return change.ok ? ok({ kind: ValueSourceKind.Fixture, table: fixture["table"], field: fixture["field"], change: change.value }) : change;
}

/** ADR-0094:D90 / D91 — one match: a known mode, with exactly the value its mode takes. */
export function parseMatch(raw: unknown): Result<Match, ValueProblem> {
  if (!isRecord(raw) || !onlyKeys(raw, ["mode", "value"])) return err(problem(ValueCode.WrongKind, `a match is { mode, value? }; got ${show(raw)}`));
  const mode = raw["mode"];
  if (typeof mode !== "string" || !MATCH_MODES.includes(mode)) return err(problem(ValueCode.WrongKind, `unknown match mode ${show(mode)}; the modes are ${MATCH_MODES.join(", ")} (ADR-0094:D90)`));
  const m = mode as MatchMode;
  if (m === MatchMode.SomeText) return "value" in raw ? err(problem(ValueCode.WrongKind, "`some text` takes no value (ADR-0094:D90)")) : ok({ mode: m });
  if (!("value" in raw)) return err(problem(ValueCode.WrongKind, `\`${m}\` needs a value (ADR-0094:D90)`));
  const value = parseValue(raw["value"], m);
  return value.ok ? ok({ mode: m, value: value.value }) : value;
}

// ------------------------------------------------------------------ quotes (ADR-0094:D92)

const QUOTE_PAIRS: Readonly<Record<string, string>> = { '"': '"', "“": "”", "`": "`" };

/**
 * ADR-0094:D92 — the quotes of a reading: the text between a matching pair of straight double quotes, curly double
 * quotes or backticks, on one line. An unmatched mark opens no quote, and no other mark does (an apostrophe or a
 * single quote never opens one). Scanned left to right per line; a closed quote is consumed whole, so a backtick quote
 * may hold straight double quotes.
 */
export function quotesOf(reading: string): readonly string[] {
  const out: string[] = [];
  for (const line of reading.split(/\r?\n/)) {
    let i = 0;
    while (i < line.length) {
      const close = QUOTE_PAIRS[line[i]!];
      if (close === undefined) {
        i += 1;
        continue;
      }
      const end = line.indexOf(close, i + 1);
      if (end < 0) {
        i += 1;
        continue;
      }
      out.push(line.slice(i + 1, end));
      i = end + 1;
    }
  }
  return out;
}

/** ADR-0094:D92 — the value equals the WHOLE of one quote of the reading, both normalized; a part of a quote is not one. */
export function isWholeQuote(value: string, reading: string): boolean {
  const v = normalizeText(value);
  return quotesOf(reading).some((q) => normalizeText(q) === v);
}

/** The record and fixture paths a value reads: its field, and `numbers-from-to`'s second path from the same source. */
export function valuePaths(source: ValueSource): readonly (readonly string[])[] {
  switch (source.kind) {
    case ValueSourceKind.Quote:
    case ValueSourceKind.NoNumbers:
      return [];
    case ValueSourceKind.Record:
      return source.change?.kind === ChangeKind.NumbersFromTo ? [source.path, source.change.to] : [source.path];
    case ValueSourceKind.Fixture:
      return source.change?.kind === ChangeKind.NumbersFromTo ? [source.field, source.change.to] : [source.field];
  }
}
