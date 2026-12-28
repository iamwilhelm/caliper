// proves ADR-0094:D110 (the edit check counts claims per rule as the contract writes it, before ADR-0094:D37's
//        expansion: a line rule's claims that are not `unclaimed`; a closed outline's listed parts and `nothing-else`;
//        an accessibility outline's listed nodes, nested included, by path; one claim for every other rule) ·
//        plan-0654 U3
// Each case compiles typed declarations and counts the claims on their per-citation decisions.
// Plausible violators rejected here: claims counted per citation (a rule citing three clauses would have three times
// the claims); a line rule counted as one claim (an untested claim hides behind a tested one, DSB-9202:C6's rust
// color); `unclaimed` members counted as claims; an outline that drops `nothing-else` (ADR-0094:D84's false pass
// would then need no edit); an accessibility outline that counts only top-level nodes; two text pieces given one name.
//
// NOTE test_writer (SIS-1820): ADR-0094:D110 says a line claim is named by its claim, an element part "by its
// subject", a text piece "by its position", a node "by its path". The line claim names are the rule's member names
// (`in_order`, …, ADR-0094:D30 via plan-0650 KTD10), and an element part's name is its subject's semantic id. The
// strings for a piece's position and a node's path are not fixed by the source, so these tests pin only that they
// are distinct and counted.
import { describe, expect, test } from "bun:test";
import type { Declaration, Expected } from "../dvl/operands";
import { CoordinateFrame, ObservationCapability, OperatorId, VerifierKind } from "../enums";
import { applicabilityMobile, SAMPLE_REV, lineOf, one, programFor, scopeBinding, textObligations } from "../test-support";
import { claimsOf } from "./claims";

type Raw = Record<string, unknown>;
const APP = applicabilityMobile();
const cites = (...ids: string[]) => ids.map((id) => ({ id, revision: SAMPLE_REV }));
const rule = (rule_id: string, operator: OperatorId, expected: Expected, extra: Partial<Declaration> = {}): Declaration => ({
  rule_id,
  cites: cites(`CL:${rule_id}`),
  operator: { id: operator, version: "1" },
  applicability: APP,
  subjects: [],
  expected,
  capability_required: ObservationCapability.VisibleText,
  verifier_kind: VerifierKind.Measure,
  ...extra,
});
const on = (...ids: string[]) => ({ subjects: ids.map((semantic_id) => ({ semantic_id, cardinality: one })) });
const exact = (q: string) => ({ mode: "exact", value: { quote: q } });
const line = (rule_id: string, claims: Raw, ruleCites: readonly string[] = [`CL:${rule_id}`]): Declaration => ({
  rule_id,
  cites: cites(...ruleCites),
  operator: { id: OperatorId.Line, version: "1" },
  applicability: APP,
  subjects: [],
  for_each: { subject: "row", count: 3 },
  expected: { tolerance: 0, line: lineOf(["lead", "label", "tail"], claims) },
  capability_required: ObservationCapability.LayoutBox,
  verifier_kind: VerifierKind.Measure,
});

const declarations: readonly Declaration[] = [
  line("line-two", { in_order: { cites: ["CL:line-two"] }, even_gaps: { cites: ["CL:line-two"] } }),
  line("line-three-clauses", { in_order: { cites: ["CL:a"] }, even_gaps: { cites: ["CL:b", "CL:c"] } }, ["CL:a", "CL:b", "CL:c"]),
  line("line-one-clause", { in_order: { cites: ["CL:a"] }, even_gaps: { cites: ["CL:a"] } }, ["CL:a"]),
  line("line-equal", { equal: { cites: ["CL:line-equal"], parts: ["lead", "tail"], of: "height" } }),
  rule("outline", OperatorId.ClosedOutline, { outline: { of: "card", parts: [{ subject: "card-title", match: exact("Quarterly plan") }, { subject: "card-count", match: { mode: "some text" } }] } }),
  rule("outline-pieces", OperatorId.ClosedOutline, { outline: { of: "card", parts: [{ piece: exact("Quarterly") }, { subject: "card-count", match: { mode: "some text" } }, { piece: exact("items") }] } }),
  rule("outline-one-piece", OperatorId.ClosedOutline, { outline: { of: "card-title", parts: [{ piece: exact("Quarterly plan") }] } }),
  rule("aria", OperatorId.AccessibilityOutline, {
    aria_outline: { of: "toolbar", nodes: [{ role: "toolbar", name: exact("Formatting"), children: [{ role: "button", name: exact("Bold"), states: { pressed: true } }, { role: "button", name: exact("Italic") }] }] },
  }),
  rule("aria-two-top", OperatorId.AccessibilityOutline, { aria_outline: { of: "toolbar", nodes: [{ role: "button", name: exact("Bold") }, { role: "button", name: exact("Italic") }] } }),
  rule("equality", OperatorId.RegionEquality, { equality: { of: "echo", is: ["first", "second"] } }),
  rule("range", OperatorId.NumericRange, { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 1 }, { ...on("title"), capability_required: ObservationCapability.LayoutBox }),
  rule("range-three-clauses", OperatorId.NumericRange, { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 1 }, { ...on("title"), capability_required: ObservationCapability.LayoutBox, cites: cites("CL:a", "CL:b", "CL:c") }),
  rule("text", OperatorId.NamedRegionText, { text: "Inbox", normalize_whitespace: true }, on("title")),
  rule("same", OperatorId.SameAs, { same_as: { state: "advanced" }, coordinate_frame: CoordinateFrame.Viewport, tolerance: 0 }, { ...on("same"), capability_required: ObservationCapability.LayoutBox }),
];

const subjects = ["lead", "label", "tail", "card", "card-title", "card-count", "toolbar", "echo", "first", "second", "title", "same"];
const binding = scopeBinding({ extra: subjects.map(semantic_id => ({ semantic_id, locator: "#" + semantic_id, expected_cardinality: one })) });
const obligations = textObligations({
  ...Object.fromEntries(declarations.flatMap(d => d.cites.map(c => [c.id, undefined]))),
  "CL:outline": '"Quarterly plan"',
  "CL:outline-pieces": '"Quarterly" and "items"',
  "CL:outline-one-piece": '"Quarterly plan"',
  "CL:aria": '"Formatting" has "Bold" and "Italic"',
  "CL:aria-two-top": '"Bold" and "Italic"',
});
const program = programFor(declarations, { binding, obligations });
test("all assertions used by the edit coverage checks compile successfully", () => {
  expect(program.refusals).toEqual([]);
  expect(program.problems).toEqual([]);
});
const ruleOf = (id: string) => {
  const r = program.claims.find((x) => x.rule_id === id);
  if (r === undefined) throw new Error(`no assertion ${id}`);
  return r;
};
const claims = (id: string) => [...claimsOf(ruleOf(id))].sort();
const distinct = (xs: readonly string[]) => new Set(xs).size === xs.length;

describe("claimsOf — a line rule's claims are its claims that are not unclaimed (ADR-0094:D110)", () => {
  test("ADR-0094:D110: a line rule with two cited claims has exactly those two, by member name", () => {
    expect(claims("line-two")).toEqual(["even_gaps", "in_order"]);
  });

  test("ADR-0094:D110: a line rule citing three clauses has the same claims as one citing one — citations never multiply claims", () => {
    expect(program.claims.filter(c => c.rule_id === "line-three-clauses")).toHaveLength(3);
    expect(claims("line-three-clauses")).toEqual(["even_gaps", "in_order"]);
    expect(claims("line-three-clauses")).toEqual(claims("line-one-clause"));
  });

  test("ADR-0094:D110: a line rule with one cited claim has one claim; the seven unclaimed members are not claims", () => {
    expect(claims("line-equal")).toEqual(["equal"]);
  });
});

describe("claimsOf — a closed outline's claims are its listed parts and nothing-else (ADR-0094:D110)", () => {
  test("ADR-0094:D110: two element parts give a claim per subject plus nothing-else", () => {
    expect(claims("outline")).toEqual(["card-count", "card-title", "nothing-else"]);
  });

  test("ADR-0094:D110: text pieces are claims by position — two pieces and one element part give four distinct claims with nothing-else", () => {
    const c = claimsOf(ruleOf("outline-pieces"));
    expect(c).toHaveLength(4);
    expect(distinct(c)).toBe(true);
    expect(c).toContain("card-count");
    expect(c).toContain("nothing-else");
  });
});

describe("claimsOf — an outline whose one part is a text piece has no nothing-else claim (SIS-1807)", () => {
  // NOTE The piece takes the region's whole text and a failed split always blames it, so no page fails `nothing-else`
  // there: counted, it would read `uncovered` forever. Violator: an outline that keeps the unfalsifiable claim.
  test("one text piece and nothing else is one claim, the piece", () => {
    expect(claimsOf(ruleOf("outline-one-piece"))).toEqual(["text piece #1"]);
  });

  test("an outline with an element part keeps nothing-else, as before", () => {
    expect(claimsOf(ruleOf("outline"))).toContain("nothing-else");
    expect(claimsOf(ruleOf("outline-pieces"))).toContain("nothing-else");
  });
});

describe("claimsOf — an accessibility outline's claims are its listed nodes, nested included (ADR-0094:D110)", () => {
  test("ADR-0094:D110: a toolbar node with two button children is three claims, each a distinct path", () => {
    const c = claimsOf(ruleOf("aria"));
    expect(c).toHaveLength(3);
    expect(distinct(c)).toBe(true);
  });

  test("ADR-0094:D110: two top-level nodes are two distinct claims (the same role at two positions is two paths)", () => {
    const c = claimsOf(ruleOf("aria-two-top"));
    expect(c).toHaveLength(2);
    expect(distinct(c)).toBe(true);
  });
});

describe("claimsOf — every other rule has one claim, the rule itself (ADR-0094:D110)", () => {
  for (const id of ["equality", "range", "text", "same"]) {
    test(`ADR-0094:D110: the ${id} rule has exactly one claim`, () => {
      expect(claimsOf(ruleOf(id))).toHaveLength(1);
    });
  }

  test("ADR-0094:D110: a one-claim rule citing three clauses still has one claim", () => {
    expect(claimsOf(ruleOf("range-three-clauses"))).toHaveLength(1);
  });
});
