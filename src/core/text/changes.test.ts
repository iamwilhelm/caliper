// proves ADR-0094:D35 (a value the product changes before showing it takes at most one change from a closed set of
//        seven, and changes do not combine) / ADR-0094:D94 (`change` is ONE object on a `{ record }` or `{ fixture }`
//        value; `last-segment`, `all-but-last-segment`, `first-chars` (UTF-16 code units, as slice(0, n)),
//        `underscores-as-spaces`, `json-pretty` (JSON.stringify(value, null, 2), parsing a string of JSON text first),
//        `numbers-from-to` (the integers from a to the value at `to`, inclusive, ≤ 10,000, feeding only `numbers`); an
//        input it cannot change is subject-missing naming the field and the change, never the unchanged input; a list,
//        a nested change, a change on a quote, an unknown kind, and numbers-from-to on another mode do not load; a
//        passing and a failing control per change, and a control that two changes on one value do not load) /
//        ADR-0094:D-legacy-1 (no combined change: two changes cannot be written) · plan-0652 U2 / U3
// Every change is applied to a field of the one-row `documents` table (ADR-0094:D93) and judged by a closed outline of
// one text piece over `header`, so the verdict is the changed value's alone.
// Plausible violators: an unchangeable input passed through unchanged (it then equals a text that shows the raw
// field); `first-chars` by code points ("a😀" kept whole); `json-pretty` printing compact JSON or re-ordering keys;
// `numbers-from-to` producing the text "a–b", accepting a > b, a fraction, or truncating past 10,000; a list of
// changes applied in sequence; a nested change applied.
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { exactOf, fixtureValue, judgeText, numbersOf, outlineRule, pieceOf, refusalCodes, rowOfScoped, sayingOf, textSnapshot, textVerdict, wordOf } from "../test-support";

type Row = Record<string, unknown>;
const judgeChange = (text: string, row: Row, field: string, change: unknown, mode: (v: unknown) => unknown = exactOf) =>
  judgeText([outlineRule({ of: "header", parts: [pieceOf(mode(fixtureValue("documents", [field], change as Record<string, unknown>)))] })], {
    snapshots: [textSnapshot({ header: [{ text }] })],
    fixture_tables: { faithful: { documents: [row] } },
  });
const verdict = (text: string, row: Row, field: string, change: unknown, mode?: (v: unknown) => unknown) => textVerdict(judgeChange(text, row, field, change, mode));
const DOC = { path: "notes/daily/main.md", trailing: "notes/daily/", bare: "main.md", tool: "tool_use_view", input: '{"path":"src/a.ts","limit":2}', start: 1, end: 4, start_text: "3", end_text: "5", frac: 1.5, big: 10001, ten_k: 10000, none: 7 };

describe("changes — last-segment (ADR-0094:D94)", () => {
  const c = { kind: "last-segment" };
  test("ADR-0094:D94: \"notes/daily/main.md\" → \"main.md\": a header \"main.md\" passes", () => expect(verdict("main.md", DOC, "path", c)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: the unchanged path fails (\"notes/daily/main.md\")", () => expect(verdict("notes/daily/main.md", DOC, "path", c)).toBe(InstanceState.Fail));
  test("ADR-0094:D94: a trailing `/` cannot be changed: subject-missing, naming the field and the change — never the unchanged input", () => {
    const j = judgeChange("notes/daily/", DOC, "trailing", c);
    expect(textVerdict(j)).toBe(UnverifiedReason.SubjectMissing);
    const s = sayingOf(rowOfScoped(j, "T:C1"));
    expect(s).toContain("trailing");
    expect(s).toContain("last-segment");
  });
});

describe("changes — all-but-last-segment (ADR-0094:D94)", () => {
  const c = { kind: "all-but-last-segment" };
  test("ADR-0094:D94: \"notes/daily/main.md\" → \"notes/daily\": pass", () => expect(verdict("notes/daily", DOC, "path", c)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: \"notes/daily/\" (a kept trailing slash) fails", () => expect(verdict("notes/daily/", DOC, "path", c)).toBe(InstanceState.Fail));
  test("ADR-0094:D94: a string with no `/` cannot be changed: subject-missing, even when the header shows that string", () =>
    expect(verdict("main.md", DOC, "bare", c)).toBe(UnverifiedReason.SubjectMissing));
});

describe("changes — first-chars (ADR-0094:D94)", () => {
  test("ADR-0094:D94: n = 5 on \"notes/daily/main.md\" → \"notes\": pass; \"notes/\" fails", () => {
    expect(verdict("notes", DOC, "path", { kind: "first-chars", n: 5 })).toBe(InstanceState.Pass);
    expect(verdict("notes/", DOC, "path", { kind: "first-chars", n: 5 })).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D94: a shorter string is kept whole (n = 50)", () => expect(verdict("main.md", DOC, "bare", { kind: "first-chars", n: 50 })).toBe(InstanceState.Pass));
  test("ADR-0094:D94: UTF-16 code units, not code points: n = 2 on \"a😀b\" keeps \"a\\ud83d\", so a header \"a😀\" fails", () => {
    const row = { emoji: "a\u{1F600}b" };
    expect(verdict("a\u{1F600}", row, "emoji", { kind: "first-chars", n: 2 })).toBe(InstanceState.Fail);
    expect(verdict("a\ud83d", row, "emoji", { kind: "first-chars", n: 2 })).toBe(InstanceState.Pass);
  });
  test("ADR-0094:D94: `n` must be a positive integer: 0, -1, 1.5 and a missing n do not load (value:change-invalid)", () => {
    for (const change of [{ kind: "first-chars", n: 0 }, { kind: "first-chars", n: -1 }, { kind: "first-chars", n: 1.5 }, { kind: "first-chars" }]) {
      expect(refusalCodes(judgeChange("x", DOC, "path", change), "header-outline")).toContain("value:change-invalid");
    }
  });
  test("ADR-0094:D94: a value that is not a string cannot be changed (a number field): subject-missing", () => expect(verdict("7", DOC, "none", { kind: "first-chars", n: 1 })).toBe(UnverifiedReason.SubjectMissing));
});

describe("changes — underscores-as-spaces (ADR-0094:D94)", () => {
  const c = { kind: "underscores-as-spaces" };
  test("ADR-0094:D94: \"tool_use_view\" → \"tool use view\": pass", () => expect(verdict("tool use view", DOC, "tool", c)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: the unchanged \"tool_use_view\" fails", () => expect(verdict("tool_use_view", DOC, "tool", c)).toBe(InstanceState.Fail));
});

describe("changes — json-pretty (ADR-0094:D94: as tool-use-view.ts prints a tool input)", () => {
  const c = { kind: "json-pretty" };
  // JSON.stringify(JSON.parse(input), null, 2) = '{\n  "path": "src/a.ts",\n  "limit": 2\n}'; D90 collapses its whitespace.
  test("ADR-0094:D94: a string of JSON text is parsed, then printed with two-space indent: the pretty text passes", () =>
    expect(verdict('{\n  "path": "src/a.ts",\n  "limit": 2\n}', DOC, "input", c)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: the compact form fails (no space after the colon)", () => expect(verdict('{"path":"src/a.ts","limit":2}', DOC, "input", c)).toBe(InstanceState.Fail));
  test("ADR-0094:D94: keys keep their order: the same keys re-ordered fail", () =>
    expect(verdict('{\n  "limit": 2,\n  "path": "src/a.ts"\n}', DOC, "input", c)).toBe(InstanceState.Fail));
  test("ADR-0094:D94: a JSON value that is not a string (an object field) is printed too", () =>
    expect(verdict('{\n  "a": 1\n}', { obj: { a: 1 } }, "obj", c)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: a string that is not JSON text cannot be changed: subject-missing, naming the field and json-pretty", () => {
    const j = judgeChange("main.md", DOC, "bare", c);
    expect(textVerdict(j)).toBe(UnverifiedReason.SubjectMissing);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("json-pretty");
  });
});

describe("changes — numbers-from-to (ADR-0094:D94)", () => {
  const to = (field: string) => ({ kind: "numbers-from-to", to: [field] });
  test("ADR-0094:D94: from `start` 1 to `end` 4 is [1, 2, 3, 4]: the gutter \"1 2 3 4\" passes", () => expect(verdict("1 2 3 4", DOC, "start", to("end"), numbersOf)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: a gutter missing a number (\"1 2 3\") fails, and so does the text \"1–4\" (no dash is a change)", () => {
    expect(verdict("1 2 3", DOC, "start", to("end"), numbersOf)).toBe(InstanceState.Fail);
    expect(verdict("1–4", DOC, "start", to("end"), numbersOf)).toBe(InstanceState.Fail);
  });
  test("ADR-0094:D94: strings of ASCII digits are read: \"3\" to \"5\" is [3, 4, 5]", () => expect(verdict("3 4 5", DOC, "start_text", to("end_text"), numbersOf)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: a > b cannot be changed (end 4 to start 1): subject-missing", () => expect(verdict("4 3 2 1", DOC, "end", to("start"), numbersOf)).toBe(UnverifiedReason.SubjectMissing));
  test("ADR-0094:D94: a non-integer cannot be changed (1.5): subject-missing", () => expect(verdict("1", DOC, "frac", to("end"), numbersOf)).toBe(UnverifiedReason.SubjectMissing));
  test("ADR-0094:D94: exactly 10,000 numbers is allowed (1 to 10000)", () =>
    expect(verdict(Array.from({ length: 10000 }, (_, i) => String(i + 1)).join(" "), DOC, "start", to("ten_k"), numbersOf)).toBe(InstanceState.Pass));
  test("ADR-0094:D94: more than 10,000 numbers cannot be changed (1 to 10001): subject-missing, never a truncated list", () =>
    expect(verdict(Array.from({ length: 10000 }, (_, i) => String(i + 1)).join(" "), DOC, "start", to("big"), numbersOf)).toBe(UnverifiedReason.SubjectMissing));
  test("ADR-0094:D94: a `to` path that does not resolve is subject-missing", () => expect(verdict("1", DOC, "start", to("nowhere"), numbersOf)).toBe(UnverifiedReason.SubjectMissing));
  test("ADR-0094:D94: numbers-from-to on a mode other than `numbers` does not load (value:change-invalid)", () => {
    expect(refusalCodes(judgeChange("1 2 3 4", DOC, "start", to("end"), exactOf), "header-outline")).toContain("value:change-invalid");
    expect(refusalCodes(judgeChange("1", DOC, "start", to("end"), wordOf), "header-outline")).toContain("value:change-invalid");
  });
  test("ADR-0094:D94: numbers-from-to with no `to` does not load", () => expect(refusalCodes(judgeChange("1", DOC, "start", { kind: "numbers-from-to" }, numbersOf), "header-outline")).toContain("value:change-invalid"));
});

describe("changes — at most one, never combined (ADR-0094:D94 / ADR-0094:D-legacy-1 / ADR-0094:D35)", () => {
  test("ADR-0094:D94: two changes on one value (a list) do not load (value:change-invalid), and the clause reads contract-invalid", () => {
    const j = judgeChange("main", DOC, "path", [{ kind: "last-segment" }, { kind: "first-chars", n: 4 }]);
    expect(refusalCodes(j, "header-outline")).toContain("value:change-invalid");
    expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
  });
  test("ADR-0094:D94: a one-element list is still a list and does not load", () =>
    expect(refusalCodes(judgeChange("main.md", DOC, "path", [{ kind: "last-segment" }]), "header-outline")).toContain("value:change-invalid"));
  test("ADR-0094:D94: a change inside a change does not load", () =>
    expect(refusalCodes(judgeChange("main", DOC, "path", { kind: "last-segment", change: { kind: "first-chars", n: 4 } }), "header-outline")).toContain("value:change-invalid"));
  test("ADR-0094:D94: an unknown kind (\"lowercase\") does not load", () =>
    expect(refusalCodes(judgeChange("main.md", DOC, "path", { kind: "lowercase" }), "header-outline")).toContain("value:change-invalid"));
  test("ADR-0094:D94 negative control: the single last-segment change on the same value loads with no refusal", () =>
    expect(judgeChange("main.md", DOC, "path", { kind: "last-segment" }).refusals).toEqual([]));
});

test("an exact filename including its leading slash rejects a spurious directory", () => {
  const change = { kind: "last-segment-with-slash" };
  expect(verdict("/main.md", DOC, "path", change)).toBe(InstanceState.Pass);
  for (const wrong of ["main.md", "/wrong/main.md", "/main.md.bak"])
    expect(verdict(wrong, DOC, "path", change)).toBe(InstanceState.Fail);
  for (const path of ["main.md", "src/", 7])
    expect(textVerdict(judgeChange("main.md", { path }, "path", change))).toBe(UnverifiedReason.SubjectMissing);
});
