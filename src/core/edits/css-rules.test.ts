// proves ADR-0094:D107 (the text side of "the parsed sheet holds fewer top-level rules than the text": the pure
//        count of a CSS edit's top-level rules) · plan-0654 U2 / KTD11
// The browser's parse is half of D107's check; this count is the other half, so it must count what the AUTHOR wrote,
// including rules the browser would drop. Plausible violators: a count that splits on `}` (a nested block counts
// twice); one that counts braces inside a string or a comment; one that ignores `@` statements ending in `;` (an
// `@import` the parser drops would then go unseen).
import { describe, expect, test } from "bun:test";
import { countTopLevelRules } from "./css-rules";

describe("countTopLevelRules — brace blocks at depth 0 and `@` statements ending in `;` (ADR-0094:D107)", () => {
  const CASES: readonly [string, string, number][] = [
    ["one style rule", "#title{color:#ff0000}", 1],
    ["two style rules", "#a{color:#ff0000} #b{height:20px}", 2],
    ["a rule the browser drops still counts (an invalid selector)", "#a{color:#ff0000} !!! {color:#ff0000}", 2],
    ["a nested block is one top-level rule", "@media (max-width:767px){#a{color:#ff0000} #b{color:#00ff00}}", 1],
    ["an @import statement is one rule", '@import url("x.css"); #a{color:#ff0000}', 2],
    ["a brace inside a string is not a block", '#a::before{content:"}{"} #b{color:#ff0000}', 2],
    ["a brace inside a comment is not a block", "/* } { */ #a{color:#ff0000}", 1],
    ["a semicolon inside a block is not a statement", "#a{color:#ff0000;height:20px;}", 1],
    ["an empty style rule counts (it is dropped by the empty-rule check, not here)", "#a{}", 1],
    ["whitespace only", "  \n\t ", 0],
    ["a comment only", "/* nothing */", 0],
  ];
  for (const [what, css, expected] of CASES) {
    test(`${what}: ${JSON.stringify(css)} → ${expected}`, () => {
      expect(countTopLevelRules(css)).toBe(expected);
    });
  }
});
