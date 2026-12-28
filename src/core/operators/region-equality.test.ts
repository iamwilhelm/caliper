// proves ADR-0094:D34 (region equality: one region's text is another's) / ADR-0094:D85 (`of` and `is`, a non-empty
//        ordered list; the `of` text equals the `is` texts in list order, read as D84 reads them, with one optional
//        space between consecutive regions; a difference fails, naming both texts) / ADR-0094:D87 (a faithful and a
//        violating control) / ADR-0094:D5 · plan-0652 U5 / KTD2
// Plausible violators: comparing `text_content` (hidden text decides the verdict); comparing one `is` region only
// (the second region's text is never judged); a containment check instead of equality ("Read src/a.ts" inside a
// longer summary passes); concatenation in sorted or document order instead of list order; stripping all whitespace.
//
// NOTE test_writer (SIS-1819): wire shapes in test-support.ts's SIS-1819 block.
import { describe, expect, test } from "bun:test";
import { InstanceState, UnverifiedReason } from "../enums";
import { equalityRule, judgeText, projectedVisibility, rowOfScoped, sayingOf, textSnapshot, textVerdict, type TextElSpec } from "../test-support";

const summaryOf = (summary: TextElSpec | null, header: TextElSpec = { text: "Read src/a.ts L1–400" }, note: TextElSpec = { text: "done" }) =>
  textSnapshot({ summary: summary === null ? [] : [summary], header: [header], note: [note] });
const judge = (snap: ReturnType<typeof summaryOf>, equality: Record<string, unknown> = { of: "summary", is: ["header", "note"] }) => judgeText([equalityRule(equality)], { snapshots: [snap] });
const verdict = (snap: ReturnType<typeof summaryOf>, equality?: Record<string, unknown>) => textVerdict(judge(snap, equality));

describe("region equality — faithful and violating controls (ADR-0094:D85 / ADR-0094:D87)", () => {
  test("ADR-0094:D85: the summary \"Read src/a.ts L1–400 done\" equals the header then the note: pass, no refusal", () => {
    const j = judge(summaryOf({ text: "Read src/a.ts L1–400 done" }));
    expect(j.refusals).toEqual([]);
    expect(textVerdict(j)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D85: with no space between the two regions it still passes (one optional space)", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts L1–400done" }))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D85: a summary that differs by one character fails, and the failure names both texts", () => {
    const j = judge(summaryOf({ text: "Read src/a.ts L1–401 done" }));
    expect(textVerdict(j)).toBe(InstanceState.Fail);
    const s = sayingOf(rowOfScoped(j, "T:C1"));
    expect(s).toContain("Read src/a.ts L1–401 done");
    expect(s).toContain("Read src/a.ts L1–400");
  });

  test("ADR-0094:D85: the second `is` region is judged too (a wrong note fails)", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts L1–400 failed" }))).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D85: equality, not containment: a summary holding the regions plus more text fails", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts L1–400 done (2 of 3)" }))).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D85: list order counts: `is: [note, header]` fails on the summary that reads header then note", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts L1–400 done" }), { of: "summary", is: ["note", "header"] })).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D85: one region against one region passes when equal", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts L1–400" }), { of: "summary", is: ["header"] })).toBe(InstanceState.Pass);
  });
});

describe("region equality — read as ADR-0094:D84 reads (rendered text, NFC, whitespace collapsed)", () => {
  test("ADR-0094:D85: hidden text in the summary's text_content only does not fail equal rendered texts", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts L1–400 done", text_content: "Read src/a.ts L1–400 done (tooltip)" }))).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D85: rendered texts that differ fail even when their text_content agrees", () => {
    expect(verdict(summaryOf({ text: "Read src/a.ts", text_content: "Read src/a.ts L1–400 done" }))).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D85: line breaks and NFD on one side do not decide the verdict", () => {
    expect(verdict(summaryOf({ text: "Read  src/a.ts\nL1–400\tdone" }))).toBe(InstanceState.Pass);
    expect(verdict(summaryOf({ text: "Read café.ts" }, { text: "Read café.ts" }), { of: "summary", is: ["header"] })).toBe(InstanceState.Pass);
  });
});

describe("region equality — shape and absence (ADR-0094:D85 / ADR-0094:D5)", () => {
  test("projected visibility distinguishes a clipped text region from a missing clipping read", () => {
    const snap = summaryOf({ text: "Read src/a.ts L1–400 done" });
    const other = { css_visible: true, occluded_sample: false };
    expect(verdict(projectedVisibility(snap, "note", { ...other, clipped_by_ancestor: false }))).toBe(InstanceState.Pass);
    expect(verdict(projectedVisibility(snap, "note", { ...other, clipped_by_ancestor: true }))).toBe(InstanceState.Fail);
    expect(verdict(projectedVisibility(snap, "note", other))).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("ADR-0094:D85: an empty `is` list does not load (contract-invalid)", () => {
    expect(verdict(summaryOf({ text: "x" }), { of: "summary", is: [] })).toBe(UnverifiedReason.ContractInvalid);
  });

  test("ADR-0094:D5: a summary with no element is subject-missing, never a pass", () => {
    expect(verdict(summaryOf(null))).toBe(UnverifiedReason.SubjectMissing);
  });
});
