// proves ADR-0094:D35 (a value comes from a quote in the brief's reading or a named fixture field; a copied literal
//        is refused at load) / ADR-0094:D91 (a match value is exactly one of `{ quote }`, `{ record }`, `{ fixture }`,
//        or `[]` for numbers; anything else — a bare string, number or non-empty list — is a copied literal: the rule
//        does not load, with a diagnostic naming the rule, the part and the literal, and each clause it names reads
//        contract-invalid) / ADR-0094:D92 (an obligation row's `reading`; a quote is the text between a matching pair
//        of straight double quotes, curly double quotes or backticks on one line; an unmatched mark opens nothing, no
//        other mark does; `complete_meaning` is never read; the value equals a WHOLE quote, normalized, in the reading
//        of at least one clause the rule cites; otherwise refused, naming the value and the clauses searched; a clause
//        with no reading supplies no quote; a quote takes no change) / ADR-0094:D93 (the controls: a copied literal does
//        not load; `exact` on clause wording the reading holds unquoted — "cut short" — does not load; a whole quote
//        loads and a part of one does not; existing literal fields load unchanged) / ADR-0094:D60 (refusals are
//        rule-scoped; a sibling rule is still judged) / ADR-0094:D27 · plan-0652 U3 / KTD3
// Plausible violators: a check that admits a bare string found anywhere in the reading (the looser check struck on
// 2026-11-25); a check that reads `complete_meaning` (an agent quotes itself); substring-of-a-quote acceptance ("cut"
// from "cut short"); single quotes or apostrophes opening a quote; a quote spanning a line break; a contract-scoped
// refusal (one bad value blocks every row); a check that also refuses named-region-text@1's literal `text` (D27).
//
// NOTE test_writer (SIS-1819): refusal codes are plan-0652 U3's `value:copied-literal`, `value:not-quoted`,
// `value:wrong-kind`, `value:change-invalid` (test-support SIS-1819 block).
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { RefusalScope } from "../validate/load-refusals";
import {
  answerTextRule,
  SAMPLE_REV,
  exactOf,
  fixtureValue,
  headerOutline,
  headerSnapshot,
  judgeText,
  numbersOf,
  outlineRule,
  partOf,
  pieceOf,
  q,
  refusalCodes,
  rowOfScoped,
  sayingOf,
  someText,
  T_C1_READING,
  textSnapshot,
  textVerdict,
  wordOf,
} from "../test-support";

const onePiece = (text: string, match: unknown, opts: Parameters<typeof judgeText>[1] = {}) =>
  judgeText([outlineRule({ of: "header", parts: [pieceOf(match)] })], { snapshots: [textSnapshot({ header: [{ text }] })], ...opts });

describe("value sources — a copied literal does not load (ADR-0094:D91 / ADR-0094:D93 / ADR-0094:D35)", () => {
  const literals: readonly [string, unknown][] = [
    ["a bare string", exactOf("Read")],
    ["a bare number", numbersOf(400)],
    ["a non-empty list", numbersOf([1, 400])],
    ["a bare string under `word`", wordOf("empty")],
    ["an object of no known source", exactOf({ text: "Read" })],
    ["two sources in one value", exactOf({ quote: "Read", fixture: { table: "documents", field: ["title"] } })],
  ];
  for (const [what, match] of literals) {
    test(`ADR-0094:D91: ${what} is a copied literal: the rule does not load (value:copied-literal) and T:C1 reads contract-invalid`, () => {
      const j = onePiece("Read", match);
      expect(refusalCodes(j, "header-outline")).toContain("value:copied-literal");
      expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
    });
  }

  test("ADR-0094:D91: the diagnostic names the rule, the part and the literal", () => {
    const j = judgeText([outlineRule(headerOutline([partOf("verb", exactOf("Read")), partOf("path", someText()), partOf("range", exactOf(q("L1–400")))]))]);
    const msg = j.refusals.filter((r) => r.code === "value:copied-literal").map((r) => r.message).join("\n");
    expect(msg).toContain("header-outline");
    expect(msg).toContain("verb");
    expect(msg).toContain("Read");
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("header-outline");
  });

  test("ADR-0094:D91 negative control: the same part written as a whole quote of the reading loads and passes", () => {
    const j = judgeText([outlineRule(headerOutline())]);
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D60: the refusal is rule-scoped, never contract-scoped: a sibling rule citing another clause is still judged", () => {
    const bad = outlineRule({ of: "header", parts: [pieceOf(exactOf("Read src/a.ts L1–400"))] }, { rule_id: "bad" });
    const good = outlineRule(headerOutline(), { rule_id: "good", source_obligation_id: "T:C2" });
    const j = judgeText([bad, good], { readings: { "T:C2": T_C1_READING } });
    expect(j.refusals.every((r) => r.scope === RefusalScope.Rule)).toBe(true);
    expect(textVerdict(j, "T:C1")).toBe(UnverifiedReason.ContractInvalid);
    expect(textVerdict(j, "T:C2")).toBe(InstanceState.Pass);
  });
});

describe("value sources — a quote is a whole quote of a cited clause's reading (ADR-0094:D92 / ADR-0094:D93)", () => {
  const READING = 'A truncated read says "cut short". It shows `L1–400`, then “done”.\nAn unmatched "mark here.\nIt never says \'stale\'; it\'s the user\'s file.\nNo "two\nlines" split.';
  const withReading = (text: string, value: unknown, reading: string | undefined = READING) => onePiece(text, exactOf(value), { readings: { "T:C1": reading } });

  test("ADR-0094:D93: `exact` on clause wording the reading holds unquoted (\"cut short\" in T_C1_READING) does not load (value:not-quoted)", () => {
    const j = onePiece("cut short", exactOf(q("cut short")));
    expect(refusalCodes(j, "header-outline")).toContain("value:not-quoted");
    expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D92: the diagnostic names the value and the clauses searched", () => {
    const j = onePiece("cut short", exactOf(q("cut short")));
    const msg = j.refusals.map((r) => r.message).join("\n");
    expect(msg).toContain("cut short");
    expect(msg).toContain("T:C1");
  });

  test("ADR-0094:D93: the same wording quoted in a reading loads and passes (\"cut short\")", () => {
    const j = withReading("cut short", q("cut short"));
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D92 / ADR-0094:D93: a part of a quote is not a quote: \"cut\" from \"cut short\" does not load", () => {
    expect(refusalCodes(withReading("cut", q("cut")), "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92: backticks and curly double quotes open quotes: `L1–400` and “done” load", () => {
    expect(textVerdict(withReading("L1–400", q("L1–400")))).toBe(InstanceState.Pass);
    expect(textVerdict(withReading("done", q("done")))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D92: an unmatched mark opens no quote (\"mark here. …\" is not a quote)", () => {
    expect(refusalCodes(withReading("mark here.", q("mark here.")), "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92: single quotes open no quote ('stale'), and an apostrophe opens nothing", () => {
    expect(refusalCodes(withReading("stale", q("stale")), "header-outline")).toContain("value:not-quoted");
    expect(refusalCodes(withReading("s the user", q("s the user")), "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92: a pair must be on one line: \"two\\nlines\" is no quote", () => {
    expect(refusalCodes(withReading("two lines", q("two lines")), "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92: the comparison is normalized on both sides (a reading quote \"Read   now\" admits the value \"Read now\")", () => {
    expect(withReading("Read now", q("Read now"), 'It says "Read   now".').refusals).toEqual([]);
  });

  test("ADR-0094:D92: `complete_meaning` is never read: a quote found only there does not load", () => {
    const j = onePiece("cut short", exactOf(q("cut short")), { readings: { "T:C1": undefined }, complete_meaning: { "T:C1": 'A truncated read says "cut short". — annotation: fixture-based operator evidence' } });
    expect(refusalCodes(j, "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92: a clause with no `reading` supplies no quote", () => {
    expect(refusalCodes(onePiece("Read", exactOf(q("Read")), { readings: { "T:C1": undefined } }), "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92: a rule citing two clauses loads when the quote is in the reading of at least one of them", () => {
    const { source_obligation_id: _i, source_revision: _r, ...rest } = outlineRule({ of: "header", parts: [pieceOf(exactOf(q("cut short")))] });
    const law = { ...rest, cites: [{ id: "T:C1", revision: SAMPLE_REV }, { id: "T:C2", revision: SAMPLE_REV }] };
    const j = judgeText([law], { snapshots: [textSnapshot({ header: [{ text: "cut short" }] })], readings: { "T:C1": T_C1_READING, "T:C2": READING } });
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j, "T:C1")).toBe(InstanceState.Pass);
    expect(textVerdict(j, "T:C2")).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D92: a quote in the reading of a clause the rule does NOT cite does not load", () => {
    const j = judgeText([outlineRule({ of: "header", parts: [pieceOf(exactOf(q("cut short")))] })], { snapshots: [textSnapshot({ header: [{ text: "cut short" }] })], readings: { "T:C1": T_C1_READING, "T:C2": READING } });
    expect(refusalCodes(j, "header-outline")).toContain("value:not-quoted");
  });

  test("ADR-0094:D92 / ADR-0094:D94: a quoted value takes no change (value:change-invalid)", () => {
    const j = withReading("cut", { quote: "cut short", change: { kind: "first-chars", n: 3 } });
    expect(refusalCodes(j, "header-outline")).toContain("value:change-invalid");
  });

  test("ADR-0094:D92: the quote check covers a quoted value under any mode (a `word` part's \"cut\" is refused too)", () => {
    expect(refusalCodes(onePiece("cut short", wordOf(q("cut")), { readings: { "T:C1": READING } }), "header-outline")).toContain("value:not-quoted");
  });
});

describe("value sources — fixture fields load with no reading (ADR-0094:D91 / ADR-0094:D93)", () => {
  test("ADR-0094:D93: a fixture value that matches passes, and one that differs fails", () => {
    const tables = (title: string) => ({ faithful: { documents: [{ title }] } });
    const pass = onePiece("Main", exactOf(fixtureValue("documents", ["title"])), { fixture_tables: tables("Main") });
    expect(pass.refusals).toEqual([]);
    expect(textVerdict(pass)).toBe(InstanceState.Pass);
    expect(textVerdict(onePiece("Main", exactOf(fixtureValue("documents", ["title"])), { fixture_tables: tables("Notes") }))).toBe(InstanceState.Fail);
  });
});

describe("value sources — existing literal fields load unchanged (ADR-0094:D93 / ADR-0094:D27)", () => {
  test("ADR-0094:D93 negative control (passes today and after): named-region-text@1's literal `text` loads with no `value:` refusal", () => {
    const j = judgeText([answerTextRule() as unknown as Record<string, unknown>], { snapshots: [headerSnapshot()] });
    expect(j.refusals.filter((r) => r.code.startsWith("value:"))).toEqual([]);
  });
});
