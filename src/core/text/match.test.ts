// proves ADR-0094:D34 (every part's text is answered with one of five match modes) / ADR-0094:D90 (each mode reads
//        the text and its value NFC-normalized, whitespace runs collapsed, ends trimmed, case-sensitive; `exact`
//        equality; `word` bounded by non-letters/digits; `numbers` as maximal ASCII digit runs with one `.` as a
//        decimal point and no sign, compared element by element; `some text` non-empty with no value; `lacks` does not
//        contain; a mode written with a value of the wrong kind does not load; a value of the wrong kind at run time is
//        capability-unsupported) / ADR-0094:D29 (a faithful and a violating control per mode) · plan-0652 U2 / U3
// Each mode is judged through a closed outline of ONE text piece over the `header` region, so the piece's segment is
// the whole region text and the verdict is the mode's alone.
// Plausible violators: `word` as a substring ("empty" in "nonempty"); `word` with an ASCII `\b` (a letter like "é"
// beside the value counts as a boundary); `numbers` reading a sign (`1-400` as 1 and −400) or thousands separators;
// case-insensitive `exact`; no NFC (a decomposed "é" fails); a no-break space kept (a word split); `some text` true
// on whitespace; `lacks` case-insensitive.
//
// NOTE test_writer (SIS-1819): values are tagged sources (ADR-0094:D91); every quote used here is a whole quote in
// the reading below (ADR-0094:D92), so no test depends on the quote check except where it says so.
import { MatchMode, matches, numberEnds, stringEnds } from "./match";
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { exactOf, fixtureValue, judgeText, lacksOf, numbersOf, outlineRule, pieceOf, q, rowOfScoped, sayingOf, someText, textSnapshot, textVerdict, wordOf } from "../test-support";

const READING = 'It says "Read now" and "Café"; an empty list says "empty"; the lines `L720–762`, `1-400`, `1.2.3`, `1,024` and `v2`; it never says "error". A "cut short" read is marked.';
const judgeMode = (text: string, match: unknown, tables?: Record<string, Record<string, readonly unknown[]>>) =>
  judgeText([outlineRule({ of: "header", parts: [pieceOf(match)] })], { snapshots: [textSnapshot({ header: [{ text }] })], readings: { "T:C1": READING }, ...(tables === undefined ? {} : { fixture_tables: tables }) });
const verdict = (text: string, match: unknown, tables?: Record<string, Record<string, readonly unknown[]>>) => textVerdict(judgeMode(text, match, tables));
const docs = (row: Record<string, unknown>) => ({ faithful: { documents: [row] } });

describe("match — `exact` (ADR-0094:D90)", () => {
  test("ADR-0094:D90: \"Read now\" equals the quote: pass", () => expect(verdict("Read now", exactOf(q("Read now")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: case counts: \"read now\" fails the quote \"Read now\"", () => expect(verdict("read now", exactOf(q("Read now")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: equality, not containment: \"Read now!\" fails", () => expect(verdict("Read now!", exactOf(q("Read now")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: whitespace runs (incl. a no-break space and a line break) collapse, ends trim: \"  Read\\u00a0\\n now \" passes", () =>
    expect(verdict("  Read \n now ", exactOf(q("Read now")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: NFC on both sides: a decomposed \"Cafe\\u0301\" passes the composed quote \"Café\"", () => expect(verdict("Café", exactOf(q("Café")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: whitespace is collapsed, never removed: \"Readnow\" fails \"Read now\"", () => expect(verdict("Readnow", exactOf(q("Read now")))).toBe(InstanceState.Fail));
});

describe("match — `word` (ADR-0094:D90)", () => {
  test("ADR-0094:D90: \"empty\" in \"empty file\" passes", () => expect(verdict("empty file", wordOf(q("empty")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: \"empty\" at the end after punctuation (\"(empty)\") passes", () => expect(verdict("list (empty)", wordOf(q("empty")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: not a substring: \"empty\" in \"nonempty\" fails", () => expect(verdict("nonempty", wordOf(q("empty")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: a digit neighbor is not a boundary: \"empty2\" fails", () => expect(verdict("empty2", wordOf(q("empty")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: a Unicode letter neighbor is not a boundary (no ASCII \\b): \"éempty\" fails \"empty\"", () =>
    expect(verdict("éempty", wordOf(q("empty")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: case counts: \"Empty file\" fails \"empty\"", () => expect(verdict("Empty file", wordOf(q("empty")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: a `word` value with whitespace does not load (the quote \"Read now\")", () => expect(verdict("Read now", wordOf(q("Read now")))).toBe(UnverifiedReason.ContractInvalid));
  test("ADR-0094:D90: a `word` value with whitespace that arrives at run time (a fixture field) is capability-unsupported, naming the value", () => {
    const j = judgeMode("two words", wordOf(fixtureValue("documents", ["title"])), docs({ title: "two words" }));
    expect(textVerdict(j)).toBe(UnverifiedReason.CapabilityUnsupported);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("two words");
  });
});

describe("match — `numbers` (ADR-0094:D90)", () => {
  test("ADR-0094:D90: the numbers of `L720–762` are [720, 762]; \"lines 720–762\" passes", () => expect(verdict("lines 720–762", numbersOf(q("L720–762")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: no sign is read: \"L1–400\" matches the quote `1-400` (both [1, 400]); a sign-reading violator gets [1, −400]", () =>
    expect(verdict("L1–400", numbersOf(q("1-400")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: one `.` between two runs is a decimal point: \"1.2.3\" is [1.2, 3], equal to the quote `1.2.3`; \"1.2 3\" too", () => {
    expect(verdict("v 1.2.3", numbersOf(q("1.2.3")))).toBe(InstanceState.Pass);
    expect(verdict("1.2 and 3", numbersOf(q("1.2.3")))).toBe(InstanceState.Pass);
    expect(verdict("1 2 3", numbersOf(q("1.2.3")))).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D90: no thousands separator: \"1,024\" is [1, 24]; \"1024\" fails the quote `1,024`", () => {
    expect(verdict("1,024", numbersOf(q("1,024")))).toBe(InstanceState.Pass);
    expect(verdict("1024", numbersOf(q("1,024")))).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D90: same length: an extra number fails (\"720–762 of 900\")", () => expect(verdict("720–762 of 900", numbersOf(q("L720–762")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90 / ADR-0094:D91: the empty list says the text holds no number: \"empty\" passes, \"1 file\" fails", () => {
    expect(verdict("empty", numbersOf([]))).toBe(InstanceState.Pass);
    expect(verdict("1 file", numbersOf([]))).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D90: only ASCII digits: an Arabic-Indic \"٧٢٠\" is no number (so `[]` passes on it)", () => expect(verdict("٧٢٠", numbersOf([]))).toBe(InstanceState.Pass));
});

describe("match — `some text` (ADR-0094:D90)", () => {
  test("ADR-0094:D90: a non-empty text passes", () => expect(verdict("x", someText())).toBe(InstanceState.Pass));
  test("ADR-0094:D90: an empty text fails (never vacuously true)", () => expect(verdict("", someText())).toBe(InstanceState.Fail));
  test("ADR-0094:D90: a whitespace-only text is empty after trimming and fails", () => expect(verdict("  \n ", someText())).toBe(InstanceState.Fail));
  test("ADR-0094:D90: `some text` written with a value does not load", () => expect(verdict("x", { mode: "some text", value: q("Read now") })).toBe(UnverifiedReason.ContractInvalid));
});

describe("match — `lacks` (ADR-0094:D90)", () => {
  test("ADR-0094:D90: \"all good\" lacks \"error\": pass", () => expect(verdict("all good", lacksOf(q("error")))).toBe(InstanceState.Pass));
  test("ADR-0094:D90: \"an error occurred\" contains it: fail", () => expect(verdict("an error occurred", lacksOf(q("error")))).toBe(InstanceState.Fail));
  test("ADR-0094:D90: `lacks` is a substring test, case-sensitive: \"errors\" fails, \"Error\" passes", () => {
    expect(verdict("2 errors", lacksOf(q("error")))).toBe(InstanceState.Fail);
    expect(verdict("Error", lacksOf(q("error")))).toBe(InstanceState.Pass);
  });
});

describe("match — mode and value kind refused at load (ADR-0094:D90 / ADR-0094:D62's hook)", () => {
  test("ADR-0094:D90: an unknown mode (\"regex\") does not load", () => expect(verdict("x", { mode: "regex", value: q("Read now") })).toBe(UnverifiedReason.ContractInvalid));
  test("ADR-0094:D90: `exact` with no value does not load", () => expect(verdict("x", { mode: "exact" })).toBe(UnverifiedReason.ContractInvalid));
  test("ADR-0094:D90 / ADR-0094:D91: the empty list is a `numbers` value only: `exact: []` does not load", () => expect(verdict("x", exactOf([]))).toBe(UnverifiedReason.ContractInvalid));
  test("ADR-0094:D90: an `exact` value that reaches the run as an object (a fixture field holding JSON) is capability-unsupported", () => {
    expect(verdict("[object Object]", exactOf(fixtureValue("documents", ["meta"])), docs({ meta: { a: 1 } }))).toBe(UnverifiedReason.CapabilityUnsupported);
  });
});

test("reachable string and number ends agree with trying every normalized substring", () => {
  for (const text of ["xRead2 Read!Read", "𐐀Read𐐀", "éRead 命Read9", "x12.34.5,00-07x", "1 2-3.4..56", "", "123 45", "0002.005 0.2", "00.12.3"]) {
    for (let offset = 0; offset <= text.length; offset++) {
      const starts = new Set([offset, Math.floor(offset / 2)]);
      for (const mode of [MatchMode.Word, MatchMode.Numbers, MatchMode.Lacks, MatchMode.Exact] as const) {
        const values = mode === MatchMode.Numbers ? [[], [1], [12.34], [2, 3.4], [0, 7]] : ["Read", "𐐀", "1", "2-3.4"];
        for (const value of values) {
          const actual = new Set<number>();
          if (typeof value === "string" && mode !== MatchMode.Numbers) stringEnds(text, starts, mode, value, end => actual.add(end));
          else if (typeof value !== "string") numberEnds(text, starts, value, end => actual.add(end));
          const expected = new Set<number>();
          for (const start of starts) for (let end = start; end <= text.length; end++) {
            const result = matches(mode, text.slice(start, end), value);
            if (result.ok && result.value.matched) expected.add(end);
          }
          expect(actual).toEqual(expected);
        }
      }
    }
  }
});

test("a long run of digits doesn't repeatedly parse prefixes that are already too large", () => {
  const text = "1".repeat(900);
  const starts = new Set(Array.from({ length: text.length }, (_, i) => i));
  const ends = new Set<number>();
  const start = performance.now();
  numberEnds(text, starts, [1], end => ends.add(end));
  expect(ends.size).toBe(text.length);
  expect(performance.now() - start).toBeLessThan(500);
});
