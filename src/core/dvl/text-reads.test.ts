// proves ADR-0094:D84 (a closed outline's `of` and its element parts are the subjects whose containment and order the
//        collector must record; a text piece names no subject) / ADR-0094:D85 (region equality's `of` and each `is`
//        region) / ADR-0094:D88 (the accessibility snapshot is collected for the subjects an accessibility-outline rule
//        names, and only those) / ADR-0094:D4 (a fact is collected for the rules that read it; a run with no text-form
//        rule asks for nothing) · plan-0652 U4 / KTD4 / KTD5
// NOTE SIS-1819 — inspect the operator's actual dependencies. Text pieces and fixture
// paths are never subjects. Only accessibility-outline subjects need an ARIA snapshot.
import { describe, expect, test } from "bun:test";
import type { OperatorId } from "../enums";
import { resolved } from "../test-support";
import { dependencies } from "./measurements";
import type { ClaimSpec } from "./operands";

const fieldsOf = (rule: ClaimSpec) => dependencies[rule.operator.id as OperatorId](resolved(rule));
const subjectsReading = (field: string, rules: readonly ClaimSpec[]) =>
  rules.flatMap(rule => Object.entries(fieldsOf(rule)).flatMap(([id, fields]) => fields.includes(field) ? [id] : []));

type Raw = Record<string, unknown>;
const APP = { fixture_id: "faithful", consumer: "text-reads", state: "default", where: "mobile" };
const law = (rule_id: string, operator: string, expected: Raw, extra: Raw = {}): ClaimSpec =>
  ({
    rule_id,
    source_obligation_id: `TR:${rule_id}`, source_revision: "r1",
    operator: { id: operator, version: "1" },
    applicability: APP,
    subjects: [],
    expected,
    capability_required: "visible-text",
    verifier_kind: "measure",
    ...extra,
  }) as unknown as ClaimSpec;
const quote = (q: string) => ({ quote: q });
const exact = (q: string) => ({ mode: "exact", value: quote(q) });

/** A closed outline of `card` with two element parts (one marked "where it shows") and one text piece. */
const OUTLINE = law("outline", "closed-outline", {
  outline: {
    of: "card",
    parts: [
      { subject: "card-title", match: exact("Quarterly plan") },
      { piece: { mode: "some text" } },
      { subject: "card-badge", match: { mode: "some text" }, where_it_shows: { count: 1 } },
    ],
  },
});
/** A closed outline whose only parts are text pieces, one read from a fixture table: it names its region only. */
const PIECES_ONLY = law("pieces", "closed-outline", { outline: { of: "doc-title", parts: [{ piece: { mode: "exact", value: { fixture: { table: "tf_documents", field: ["title"] } } } }] } });
const EQUALITY = law("equality", "region-equality", { equality: { of: "echo", is: ["eq-first", "eq-second"] } });
const ARIA = law("aria", "accessibility-outline", { aria_outline: { of: "toolbar", nodes: [{ role: "toolbar", name: exact("Formatting"), children: [{ role: "button", name: exact("Bold") }] }] } });
const ARIA_TWO = law("aria-two", "accessibility-outline", { aria_outline: { of: "menu", nodes: [{ role: "menu" }] } });

/** Rules of other forms, naming subjects of their own: none of them contributes a text or aria read. */
const OTHERS: readonly ClaimSpec[] = [
  law("height", "numeric-range", { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 44 }, { subjects: [{ semantic_id: "control", cardinality: { kind: "one" } }], capability_required: "layout-box" }),
  law("fade", "computed-style", { value: { mask_fade_edges: "right", mask_fade_px: 28 }, tolerance: 0 }, { subjects: [{ semantic_id: "scroller", cardinality: { kind: "one" } }], capability_required: "layout-box" }),
  law("named", "named-region-text", { text: "Saved", normalize_whitespace: true }, { subjects: [{ semantic_id: "banner", cardinality: { kind: "one" } }] }),
];
test("projected observations retain marked outline parts even though their presence is conditional", () => {
  const subjects = [OUTLINE, ARIA, ...OTHERS].flatMap(rule => Object.keys(fieldsOf(rule)));
  expect(fieldsOf(OUTLINE)["card-badge"]).toEqual(["document_order", "rendered_text", "scope", "show"]);
  expect(new Set(subjects)).toEqual(new Set(["card", "card-title", "card-badge", "toolbar", "control", "scroller", "banner"]));
});

const OTHER_SUBJECTS = ["control", "scroller", "banner"];
const set = (xs: readonly string[]) => new Set(xs);

describe("document_order — the subjects the closed outline and region equality name (ADR-0094:D84 / ADR-0094:D85 / plan-0652 KTD4)", () => {
  test("a closed outline lists its `of` and each element part, a marked part included; the text piece adds nothing", () => {
    expect(set(subjectsReading("document_order", [OUTLINE]))).toEqual(set(["card", "card-title", "card-badge"]));
  });

  test("an outline of text pieces only lists its region; the fixture table and field are not subjects", () => {
    expect(set(subjectsReading("document_order", [PIECES_ONLY]))).toEqual(set(["doc-title"]));
  });

  test("region equality lists its `of` and every `is` region", () => {
    expect(set(subjectsReading("document_order", [EQUALITY]))).toEqual(set(["echo", "eq-first", "eq-second"]));
  });

  test("several text-form rules: the union of their subjects", () => {
    expect(set(subjectsReading("document_order", [OUTLINE, EQUALITY, PIECES_ONLY]))).toEqual(set(["card", "card-title", "card-badge", "echo", "eq-first", "eq-second", "doc-title"]));
  });

  test("ADR-0094:D4: no other rule contributes — the subjects of numeric-range, computed-style and named-region-text rules never appear", () => {
    const reads = set(subjectsReading("document_order", [...OTHERS, OUTLINE, ARIA]));
    for (const s of OTHER_SUBJECTS) expect({ s, listed: reads.has(s) }).toEqual({ s, listed: false });
    for (const s of ["card", "card-title", "card-badge"]) expect({ s, listed: reads.has(s) }).toEqual({ s, listed: true });
  });

  test("negative control (ADR-0094:D4): a contract with no text-form rule reads nothing, and neither does an empty one", () => {
    expect([...subjectsReading("document_order", OTHERS)]).toEqual([]);
    expect([...subjectsReading("document_order", [])]).toEqual([]);
  });
});

describe("aria — the `of` of each accessibility-outline rule, and nothing else (ADR-0094:D88 / ADR-0094:PA-25 / plan-0652 KTD5)", () => {
  test("lists each accessibility outline's `of`", () => {
    expect(set(subjectsReading("aria", [ARIA, ARIA_TWO]))).toEqual(set(["toolbar", "menu"]));
  });

  test("the closed outline's region and parts, region equality's regions and every other rule's subjects are not snapshotted", () => {
    expect(set(subjectsReading("aria", [OUTLINE, EQUALITY, PIECES_ONLY, ...OTHERS, ARIA]))).toEqual(set(["toolbar"]));
  });

  test("negative control: no accessibility outline, nothing read", () => {
    expect([...subjectsReading("aria", [OUTLINE, EQUALITY, ...OTHERS])]).toEqual([]);
  });
});

describe("scope adds the text forms' subjects, so containment is recorded by SIS-1817's membership (ADR-0094:D84 / plan-0652 KTD4)", () => {
  test("a closed outline's region and parts, and region equality's regions, are scope reads", () => {
    const reads = set(subjectsReading("scope", [OUTLINE, EQUALITY]));
    for (const s of ["card", "card-title", "card-badge", "echo", "eq-first", "eq-second"]) expect({ s, read: reads.has(s) }).toEqual({ s, read: true });
  });

  test("negative control: rules of other forms with no for_each add no scope read", () => {
    expect([...subjectsReading("scope", OTHERS)]).toEqual([]);
  });
});
