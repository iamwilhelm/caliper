// proves ADR-0094:D34 (a closed outline: a region holds these parts, in this order, and nothing else; its text is
//        exactly its listed parts' text; parts are elements or ordered text pieces) / ADR-0094:D84 (`of` and `parts`;
//        each part's text is its element's rendered_text, NFC-normalized and whitespace-collapsed; parts inside the
//        region in the composed tree, none containing another, in document order as listed; at most one space between
//        consecutive parts and nothing else; a split of the region's text that lets every non-exact piece match; a
//        mismatched part fails naming it; text outside every part fails naming it; a part outside the region fails
//        naming it; nested parts are subject-ambiguous; an unmarked part with no element is subject-missing; a marked
//        absent part contributes no text) / ADR-0094:D87 (judged per scope element under for_each with D61's counts;
//        the 2026-11-25 false pass as a control) / ADR-0094:D5 (no failure to read is a pass) · plan-0652 U5 / KTD2 /
//        KTD4
// Plausible violators: reading `text_content` (a hidden extra part fails a correct page, a hidden missing part
// passes); checking only that each part's text occurs somewhere in the region (the 2026-11-25 false pass: extra text
// between parts passes); removing every whitespace character ("cut short" read as "cutshort"); containment by rect
// instead of the recorded composed-tree membership; order by rect x instead of document order; a missing part or a
// missing membership fact read as a pass.
//
// NOTE test_writer (SIS-1819): wire shapes in test-support.ts's SIS-1819 block. Every test here is red until the
// closed-outline form decodes (`expected.outline` is not a member today, so `judgeText` throws at decode).
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { claimsOf } from "../edits/claims";
import { RuleDisposition } from "../evaluate/evaluate";
import {
  SAMPLE_REV,
  exactOf,
  fixtureValue,
  headerOutline,
  headerSnapshot,
  judgeText,
  numbersOf,
  one,
  outlineRule,
  programFor,
  projectedVisibility,
  textBinding,
  textObligations,
  type TestClaim,
  partOf,
  pieceOf,
  q,
  rowOfScoped,
  sayingOf,
  someText,
  wordOf,
  textSnapshot,
  textVerdict,
} from "../test-support";

const judge = (snap = headerSnapshot(), outline = headerOutline(), extra: readonly Record<string, unknown>[] = []) => judgeText([outlineRule(outline), ...extra], { snapshots: [snap] });
const verdict = (snap = headerSnapshot(), outline = headerOutline()) => textVerdict(judge(snap, outline));
const saying = (snap = headerSnapshot(), outline = headerOutline()) => sayingOf(rowOfScoped(judge(snap, outline), "T:C1"));

describe("closed outline — the faithful region passes (ADR-0094:D84 / ADR-0094:D87 control)", () => {
  test("ADR-0094:D84: \"Read src/a.ts L1–400\" with parts verb, path, range in order passes, with no load refusal", () => {
    const j = judge();
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D84: parts with no space between them (a flex gap) pass: at most one space, possibly none", () => {
    expect(verdict(headerSnapshot("Readsrc/a.tsL1–400"))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D84 / ADR-0094:D90: line breaks, tabs and a no-break space between parts collapse to one space and pass", () => {
    expect(verdict(headerSnapshot("Read\n  src/a.ts\t L1–400"))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D84: a region whose text is NFD-decomposed matches parts written in NFC (both sides NFC-normalized)", () => {
    const snap = headerSnapshot("Read café.ts L1–400", { path: { text: "café.ts" } });
    expect(verdict(snap)).toBe(InstanceState.Pass);
  });
});

describe("closed outline — the 2026-11-25 false pass (ADR-0094:D87 / ADR-0094:D34)", () => {
  test("ADR-0094:D87: text added inside the region outside every listed part fails, naming the added text", () => {
    const snap = headerSnapshot("Read src/a.ts (stale) L1–400");
    const j = judge(snap);
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("(stale)");
  });

  test("ADR-0094:D84: extra text before the first part fails, and so does extra text after the last", () => {
    expect(verdict(headerSnapshot("Tool: Read src/a.ts L1–400"))).toBe(InstanceState.Fail);
    expect(verdict(headerSnapshot("Read src/a.ts L1–400 ✓"))).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D84: one character between consecutive parts (not a space) fails, naming it", () => {
    const j = judge(headerSnapshot("Read·src/a.ts L1–400"));
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("·");
  });
});

describe("closed outline — which text is read (ADR-0094:D84 rendered text, never text_content)", () => {
  test("ADR-0094:D84: hidden text in the region's text_content only (not rendered) does not fail a correct region", () => {
    const snap = textSnapshot(
      { header: [{ text: "Read src/a.ts L1–400", text_content: "Read src/a.ts (hidden tooltip) L1–400" }], verb: [{ text: "Read" }], path: [{ text: "src/a.ts" }], range: [{ text: "L1–400" }] },
      { contains: { header: ["verb", "path", "range"] } },
    );
    expect(verdict(snap)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D84: a part whose text is in text_content but not rendered does not pass a region missing it", () => {
    const snap = textSnapshot(
      { header: [{ text: "Read src/a.ts", text_content: "Read src/a.ts L1–400" }], verb: [{ text: "Read" }], path: [{ text: "src/a.ts" }], range: [{ text: "", text_content: "L1–400" }] },
      { contains: { header: ["verb", "path", "range"] } },
    );
    expect(verdict(snap)).toBe(InstanceState.Fail);
  });
});

describe("closed outline — part checks, each naming the part (ADR-0094:D84)", () => {
  test("ADR-0094:D84: a part whose mode does not match fails, naming the part (verb reads \"Open\", the quote is \"Read\")", () => {
    const snap = headerSnapshot("Open src/a.ts L1–400", { verb: { text: "Open" } });
    const j = judge(snap);
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("verb");
  });

  test("ADR-0094:D84: parts out of document order fail (range before path), whatever the listed texts are", () => {
    const snap = textSnapshot(
      { header: [{ text: "Read L1–400 src/a.ts", order: 0 }], verb: [{ text: "Read", order: 1 }], path: [{ text: "src/a.ts", order: 3 }], range: [{ text: "L1–400", order: 2 }] },
      { contains: { header: ["verb", "path", "range"] } },
    );
    expect(verdict(snap)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D84: the order is document order, not the text: a region whose text reads in list order but whose recorded parts are out of order fails", () => {
    const snap = textSnapshot(
      { header: [{ text: "Read src/a.ts L1–400", order: 0 }], verb: [{ text: "Read", order: 1 }], path: [{ text: "src/a.ts", order: 3 }], range: [{ text: "L1–400", order: 2 }] },
      { contains: { header: ["verb", "path", "range"] } },
    );
    expect(verdict(snap)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D84: an element part outside the region (composed-tree membership) fails, naming the part", () => {
    const snap = headerSnapshot("Read src/a.ts L1–400", { path: { text: "src/a.ts", in: { header: [] } } });
    const s = saying(snap);
    expect(verdict(snap)).toBe(InstanceState.Fail);
    expect(s).toContain("path");
  });

  test("ADR-0094:D84: two element parts of which one contains the other make the capture subject-ambiguous (never pass)", () => {
    const snap = headerSnapshot("Read src/a.ts L1–400", { path: { text: "src/a.ts", in: { header: [0], verb: [0] } } });
    expect(verdict(snap)).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("ADR-0094:D84 / ADR-0094:D5: an unmarked element part with no element is subject-missing (never a pass on the remaining text)", () => {
    const snap = headerSnapshot("Read L1–400", { path: null });
    expect(verdict(snap, headerOutline([partOf("verb", exactOf(q("Read"))), partOf("path", someText()), partOf("range", exactOf(q("L1–400")))]))).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D5: the region (`of`) with no element is subject-missing, never a pass", () => {
    const snap = textSnapshot({ header: [], verb: [{ text: "Read" }], path: [{ text: "src/a.ts" }], range: [{ text: "L1–400" }] });
    expect(verdict(snap)).toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D5: parts recorded with no document order (an older collector) are never a pass", () => {
    const snap = textSnapshot(
      { header: [{ text: "Read src/a.ts L1–400", no_order: true }], verb: [{ text: "Read", no_order: true }], path: [{ text: "src/a.ts", no_order: true }], range: [{ text: "L1–400", no_order: true }] },
      { contains: { header: ["verb", "path", "range"] } },
    );
    expect(verdict(snap)).not.toBe(InstanceState.Pass);
    expect(verdict(snap)).not.toBe(InstanceState.Fail);
  });
});

describe("closed outline — text pieces and mixed parts (ADR-0094:D84)", () => {
  test("ADR-0094:D84: a quoted separator piece between element parts passes; the same region without the piece listed fails", () => {
    const withPiece = headerOutline([partOf("verb", exactOf(q("Read"))), partOf("path", someText()), pieceOf(exactOf(q("·"))), partOf("range", exactOf(q("L1–400")))]);
    const snap = headerSnapshot("Read src/a.ts · L1–400");
    expect(verdict(snap, withPiece)).toBe(InstanceState.Pass);
    expect(verdict(snap)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D84: an exact piece followed by a `some text` piece passes when some split gives the free text a non-empty segment", () => {
    const outline = headerOutline([partOf("verb", exactOf(q("Read"))), partOf("path", someText()), pieceOf(exactOf(q("failed:"))), pieceOf(someText())]);
    const snap = textSnapshot({ header: [{ text: "Read src/a.ts failed: disk full" }], verb: [{ text: "Read" }], path: [{ text: "src/a.ts" }] }, { contains: { header: ["verb", "path"] } });
    expect(verdict(snap, outline)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D84: the same outline fails when nothing follows \"failed:\" (no split lets `some text` match an empty segment)", () => {
    const outline = headerOutline([partOf("verb", exactOf(q("Read"))), partOf("path", someText()), pieceOf(exactOf(q("failed:"))), pieceOf(someText())]);
    const snap = textSnapshot({ header: [{ text: "Read src/a.ts failed:" }], verb: [{ text: "Read" }], path: [{ text: "src/a.ts" }] }, { contains: { header: ["verb", "path"] } });
    expect(verdict(snap, outline)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D84: a region of text pieces only passes on a split where each piece matches (\"Read\" then the numbers of `L1–400`)", () => {
    const outline = { of: "header", parts: [pieceOf(exactOf(q("Read"))), pieceOf(numbersOf(q("L1–400")))] };
    expect(verdict(textSnapshot({ header: [{ text: "Read lines 1–400" }] }), outline)).toBe(InstanceState.Pass);
    expect(verdict(textSnapshot({ header: [{ text: "Read lines 1–401" }] }), outline)).toBe(InstanceState.Fail);
  });
});

// NOTE SIS-1807 — the premise of claimsOf's one-piece rule: an outline whose one part is a text piece blames that piece
// for every failure, whatever text the region holds, so `nothing-else` is never a failed claim there. Violator: a split
// blame that names `nothing-else` when the sole piece mismatches (claimsOf would then drop a claim a page can fail).
describe("closed outline — a one-piece outline's failure always names the piece (SIS-1807)", () => {
  const onePiece = { of: "header", parts: [pieceOf(exactOf(q("Read")))] };
  const failedClaims = (text: string): readonly string[] => {
    const j = judgeText([outlineRule(onePiece)], { snapshots: [textSnapshot({ header: [{ text }] })] });
    expect(j.refusals).toEqual([]);
    const fails = j.rule_verdicts.filter((v) => v.disposition === RuleDisposition.Fail);
    expect(fails.length).toBeGreaterThan(0);
    return [...new Set(fails.flatMap((v) => (v.disposition === RuleDisposition.Fail ? v.failed_claims : [])))];
  };
  const authored = () => {
    const result = programFor([outlineRule(onePiece) as TestClaim], {
      binding: textBinding(), obligations: textObligations({ "T:C1": 'It says "Read".' }),
    });
    expect(result.refusals).toEqual([]);
    return result.claims[0]!;
  };

  test("a region that says something else, more text, or nothing fails the piece and only the piece", () => {
    const piece = claimsOf(authored());
    expect(piece).toEqual(["text piece #1"]);
    for (const text of ["Write", "Read and more", "Read Read", ""]) expect(failedClaims(text)).toEqual(piece);
  });
});

describe("closed outline — marked parts (ADR-0094:D84 / ADR-0094:D78's load condition)", () => {
  const mustShowRange = { rule_id: "range-tall", source_obligation_id: "T:C9", source_revision: SAMPLE_REV, operator: { id: "numeric-range", version: "1" }, applicability: { fixture_id: "faithful", state: "default", viewport: "mobile", consumer: "calibration" }, subjects: [{ semantic_id: "range", cardinality: one }], expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 0 }, capability_required: "layout-box", verifier_kind: "measure" };
  const marked = headerOutline([partOf("verb", exactOf(q("Read"))), partOf("path", someText()), partOf("range", exactOf(q("L1–400")), { where_it_shows: { count: 1 } })]);

  test("projected visibility distinguishes hidden from unobserved for the region and its marked parts", () => {
    const other = { clipped_by_ancestor: false, occluded_sample: false };
    const snap = headerSnapshot("Read src/a.ts");
    const check = (fields: Parameters<typeof projectedVisibility>[2]) =>
      textVerdict(judge(projectedVisibility(snap, "range", fields), marked, [mustShowRange]));
    expect(check({ ...other, css_visible: true })).toBe(InstanceState.Fail);
    expect(check({ ...other, css_visible: false })).toBe(InstanceState.Pass);
    expect(check(other)).toBe(UnverifiedReason.CapabilityUnsupported);
    expect(verdict(projectedVisibility(headerSnapshot(), "header", other))).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("ADR-0094:D84: a marked part that is absent contributes no text: \"Read src/a.ts\" passes with the range absent", () => {
    const j = judgeText([outlineRule(marked), mustShowRange], { snapshots: [headerSnapshot("Read src/a.ts", { range: null })] });
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D84: a marked part that is present and shows is matched like any part (a wrong range fails)", () => {
    const j = judgeText([outlineRule(marked), mustShowRange], { snapshots: [headerSnapshot("Read src/a.ts L1–401", { range: { text: "L1–401" } })] });
    expect(textVerdict(j)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D84 / ADR-0094:D78: a part marked with no other rule naming it does not load (contract-invalid, naming the part)", () => {
    const j = judgeText([outlineRule(marked)], { snapshots: [headerSnapshot()] });
    expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("range");
  });
});

describe("closed outline — shape refused at load, rule-scoped (ADR-0094:D84 / ADR-0094:D62 / ADR-0094:D60)", () => {
  test("ADR-0094:D84: an empty `parts` list does not load; its clause reads contract-invalid", () => {
    expect(verdict(headerSnapshot(), { of: "header", parts: [] })).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D84: an outline with no `of` does not load", () => {
    expect(verdict(headerSnapshot(), { parts: [partOf("verb", exactOf(q("Read")))] })).toBe(UnverifiedReason.ContractInvalid);
  });

  test("plan-0652 KTD2: a text-form rule that writes its own `subjects` does not load (its subjects come from its body)", () => {
    const j = judgeText([outlineRule(headerOutline(), { subjects: [{ semantic_id: "header", cardinality: one }] })]);
    expect(textVerdict(j)).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D60: a refused outline leaves a sibling outline on another clause judged (pass)", () => {
    const bad = outlineRule({ of: "header", parts: [] }, { rule_id: "bad-outline" });
    const good = outlineRule(headerOutline(), { rule_id: "good-outline", source_obligation_id: "T:C2" });
    const j = judgeText([bad, good], { readings: { "T:C2": 'It reads "Read" and `L1–400`.' } });
    expect(textVerdict(j, "T:C1")).toBe(UnverifiedReason.ContractInvalid);
    expect(textVerdict(j, "T:C2")).toBe(InstanceState.Pass);
  });
});

describe("closed outline — under for_each, per scope element (ADR-0094:D87 / ADR-0094:D75 / ADR-0094:D61)", () => {
  // Three keyed rows, each holding one `verb` and one `path`; the outline is of each row's `header`.
  const rows = (texts: readonly string[]) =>
    textSnapshot({
      row: texts.map((_, i) => ({ text: texts[i]!, key: `k${i + 1}` })),
      header: texts.map((t, i) => ({ text: t, in: { row: [i] } })),
      verb: texts.map((_, i) => ({ text: "Read", in: { row: [i], header: [i] } })),
      path: texts.map((t, i) => ({ text: t.replace(/^Read /, ""), in: { row: [i], header: [i] } })),
    });
  const scoped = (snap: ReturnType<typeof rows>) =>
    judgeText([outlineRule({ of: "header", parts: [partOf("verb", exactOf(q("Read"))), partOf("path", someText())] }, { for_each: { subject: "row", count: 3 } })], { snapshots: [snap] });

  test("ADR-0094:D87: three faithful rows pass, and the row's evidence reports the scope count 3 (ADR-0094:D61)", () => {
    const j = scoped(rows(["Read src/a.ts", "Read src/b.ts", "Read src/c.ts"]));
    expect(textVerdict(j)).toBe(InstanceState.Pass);
    expect(JSON.stringify((rowOfScoped(j, "T:C1") as unknown as { counts?: unknown }).counts)).toContain('"row":3');
  });

  test("ADR-0094:D87 / ADR-0094:D75: one row with extra text fails the instance, naming that row by its key", () => {
    const snap = textSnapshot({
      row: [0, 1, 2].map((i) => ({ text: "", key: `k${i + 1}` })),
      header: ["Read src/a.ts", "Read src/b.ts (stale)", "Read src/c.ts"].map((t, i) => ({ text: t, in: { row: [i] } })),
      verb: [0, 1, 2].map((i) => ({ text: "Read", in: { row: [i], header: [i] } })),
      path: ["src/a.ts", "src/b.ts", "src/c.ts"].map((t, i) => ({ text: t, in: { row: [i], header: [i] } })),
    });
    const j = scoped(snap);
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    expect(sayingOf(rowOfScoped(j, "T:C1"))).toContain("k2");
  });
});

test("free text between required words stays bounded when the last word is missing", () => {
  const outline = headerOutline([someText(), wordOf(q("Read")), someText(), wordOf(q("done")), someText(), numbersOf(q("L1–400")), someText()].map(pieceOf));
  const check = (text: string) => verdict(textSnapshot({ header: [{ text }] }), outline);
  const prefix = "ab c ".repeat(200);
  const start = performance.now();
  expect(check(prefix + " Read it (truncated)")).toBe(InstanceState.Fail);
  expect(performance.now() - start).toBeLessThan(1500);
  const long = "ab c ".repeat(4300);
  expect(check(long + " Read it done in L1–400.")).toBe(InstanceState.Pass);
  expect(check(long + " Read it (truncated)")).toBe(InstanceState.Fail);
}, 10000);

test("exact separators between free text do not try every substring", () => {
  const outline = headerOutline([someText(), exactOf(q("·")), someText()].map(pieceOf));
  const check = (text: string) => verdict(textSnapshot({ header: [{ text }] }), outline);
  const start = performance.now();
  expect(check("ab c ".repeat(205) + " end")).toBe(InstanceState.Fail);
  expect(performance.now() - start).toBeLessThan(500);
  expect(check("ab c ".repeat(4300) + " · end")).toBe(InstanceState.Pass);
}, 10000);

test("a long numeric gutter after free text stays bounded on success and failure", () => {
  const check = (count: number, extra: string) => {
    const gutter = Array.from({ length: count }, (_, i) => i + 1).join(" ");
    const rule = outlineRule(headerOutline([pieceOf(someText()), pieceOf(numbersOf(fixtureValue("documents", ["lines"])))]));
    return textVerdict(judgeText([rule], {
      fixture_tables: { faithful: { documents: [{ lines: gutter }] } },
      snapshots: [textSnapshot({ header: [{ text: "Lines " + gutter + extra }] })],
    }));
  };
  const start = performance.now();
  expect(check(350, "")).toBe(InstanceState.Pass);
  expect(performance.now() - start).toBeLessThan(500);
  expect(check(10000, "")).toBe(InstanceState.Pass);
  expect(check(10000, " 0")).toBe(InstanceState.Fail);
}, 10000);
