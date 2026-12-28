import { expect, test } from "bun:test";
import { exampleList, ViewportClass } from "../src/index";
import { createHash } from "node:crypto";
import { obligationsFromBrief, partitionsOf } from "./brief-obligations";

const source = [
  "---", "Revision: 3", "Date: 2026-11-15", "Status: PROPOSED", "---",
  "# DSB-9000: Daily digest", "### Contract (must match)",
  "- **C1** `[introduced:r1][surface:header][state:open,off][where:mobile,desktop][width:by-width][text_size:by-size][verify:measure,browser,rendered]`",
  "  Give **today** a title.",
  "  - Reading, at the edges:",
  '    - The heading says "Daily digest"',
  "      on one line.",
  "    - It uses the `heading` role.",
  "  - Wrong builds:",
  '    - title: it says "Weekly digest".',
  "  - Reviewer-only: is the title easy to find? No measurement captures visual salience.",
  "- **C3** `[introduced:r2][surface:feed][state:all][viewport:both][verify:perceptual]` Find the entries.",
  "  - Reviewer-only: do the entries stand out? Argument: user judgment.",
  "### Illustrative (do NOT treat as spec)", "- See C4. This unrelated example cannot add a row.",
].join("\n");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const read = (body: string) => obligationsFromBrief(body, { sha256: hash(body), consumer: "inbox" });

test("the frozen brief supplies scope, revision, meaning and kinds without any DVL input", () => {
  const r = read(source);
  if (!r.ok) throw Error(r.error);
  const { obligations, ledger_ref } = r.value;
  expect(ledger_ref).toContain(hash(source));
  expect(obligations).toHaveLength(2);
  expect(obligations[0]).toMatchObject({
    source_obligation_id: "DSB-9000:C1", source_revision: "r3",
    applicability: { consumer: "inbox", state: "open,off", surface: "header", where: ["mobile", "desktop"], width: "by-width", text_size: "by-size" },
    verifier_kinds: ["measure", "browser", "rendered"],
    reading: 'The heading says "Daily digest" on one line.\nIt uses the `heading` role.',
    reviewer_only: "is the title easy to find?",
  });
  expect(exampleList({ ...obligations[0]!, complete_meaning: "agent annotation" }).examples.map(e => e.builds))
    .toEqual(['title: it says "Weekly digest".']);
  expect(obligations[0]!.complete_meaning).toContain("Give today a title.");
  expect(obligations[0]!.complete_meaning).toContain("Weekly digest");
  expect(obligations[1]!.applicability).toEqual({ state: "all", surface: "feed", consumer: "inbox", viewport: ViewportClass.Both });
  expect(obligations[1]!.reading).toBeUndefined();
  expect(obligations[1]!.reviewer_only).toBe("do the entries stand out?");
  const defaults = read(source.replace("mobile,desktop][width:by-width][text_size:by-size", "all"));
  expect(defaults.ok && defaults.value.obligations[0]!.applicability).toEqual({ surface: "header", state: "open,off", where: "all", consumer: "inbox" });
});

test("a stale pin never refreshes an old ledger even when the revision string did not change", () => {
  const changed = source.replace("Daily digest", "Weekly digest");
  expect(obligationsFromBrief(changed, { sha256: hash(source), consumer: "inbox" }).ok).toBe(false);
});

test("a full list cannot omit definitions before, after or nested in the Contract", () => {
  const examples = [
    "## Obligation IDs (2026-10-05, SIS-1601)\n- **C-legacy-1:** A claim.",
    "## 8. Amendment — change the heading",
    "## Extra Obligation IDs",
    "### D-legacy-3 — one more",
    "  + **PA-1:** one more",
    "| C3 | duplicate definition |",
    "- **C4** A separate clause.",
  ];
  for (const example of examples) {
    const heading = "### Contract (must match)";
    expect(read(source + "\n" + example).ok, example).toBe(false);
    expect(read(source.replace(heading, example + "\n" + heading)).ok, example).toBe(false);
  }
  expect(read(source.replace("      on one line.", "      - **D2:** one more")).ok).toBe(false);
  expect(read(source + "\n~~~\n- **C4** A sample.\n~~~~").ok).toBe(true);
  expect(read(source + "\n~~~").ok).toBe(false);
  expect(read(source + "\n| DSB-9000:C3 | citation |").ok).toBe(true);
});

test("a broken or ambiguous clause fails the whole list", () => {
  for (const [before, after] of [
    ["Revision: 3", "Revision: 2\nRevision: 3"],
    ["# DSB-9000: Daily digest", "# DSB-9000: Daily digest\n# DSB-9001: Other"],
    ["introduced:r2", "introduced:r2][amended:r1"],
    ["- title: it says", "- it says"],
    ["### Contract (must match)", "### Contract (must match)\n### Contract (must match)"],
    ["- **C3**", "- **C1**"], ["- **C3**", "* C3"], ["- **C3**", "  - **C3**"],
    ["introduced:r2", "introduced:r4"], ["surface:feed", "surface:feed][surface:header"],
    ["surface:feed", "surface:feed][typo:off"], ["state:open,off", "state:open,"],
    ["viewport:both", "viewport:both][width:independent"], ["viewport:both", "where:mobile,mobile"],
    ["viewport:both", "where:both"], ["[viewport:both]", ""],
    ["measure,browser,rendered", "measure,browser"], ["measure,browser,rendered", "measure,invalid,rendered"],
    ["measure,browser,rendered", "measure,measure,rendered"], ["perceptual", "browser"],
    ["  - Reading,", "  - Wrong builds,"], ["  - Wrong builds:", "  - Wrongly:"],
    ["    - title:", "    title:"], ["### Illustrative", "## Amendment PA-1\n### Illustrative"],
    ["### Illustrative", "### Illustrative\n## Amendments"],
    ["### Contract (must match)", "~~~\n### Contract (must match)"],
    ["### Illustrative", "### Illustrative\n- **C2** `[introduced:r1]`"],
  ] as const) {
    const broken = source.replace(before, after);
    expect(read(broken).ok, after).toBe(false);
  }
});

test("routing accounts for every clause, retains dispositions and cannot silently lose evidence", () => {
  const r = read(source);
  if (!r.ok) throw Error(r.error);
  const list = { ...r.value, obligations: [
    { ...r.value.obligations[0]!, unsupported_by_engine: { limitation: "server state", supporting_evidence: ["sync.test.ts"] } },
    { ...r.value.obligations[1]!, not_applicable: { authority: "owner", rationale: "removed" } },
  ] };
  const inputs = { one: ["C1"], two: ["C3"] };
  const bad = { ...list, review_evidence_routes: [{ obligation_id: "DSB-9010:C1", fixture_id: "fixture", binding_states: ["off"] }] };
  expect(partitionsOf(bad, inputs).ok).toBe(false);
  const result = partitionsOf(list, inputs);
  if (!result.ok) throw Error(result.error);
  expect(result.value.get("one")?.obligations).toEqual([list.obligations[0]!]);
  expect(result.value.get("two")?.obligations).toEqual([list.obligations[1]!]);
  for (const broken of [{ one: ["C1"] }, { ...inputs, two: ["C3", "C4"] }, { ...inputs, one: ["C1", "C1"] }, { ...inputs, two: [] }]) {
    expect(partitionsOf(list, broken).ok).toBe(false);
  }
});

test("the archived example list ends before annotations and cannot be overridden", () => {
  const result = read(source);
  if (!result.ok) throw Error(result.error);
  const { wrong_builds, ...row } = result.value.obligations[0]!;
  const reading = "  - Wrong builds:\n    - " + wrong_builds![0] + "\n  Notes follow.";
  const archived = exampleList({ ...row, reading });
  expect(archived.problem).toBeUndefined();
  expect(archived.examples).toEqual(exampleList(result.value.obligations[0]!).examples);
  expect(exampleList({ ...row, reading, wrong_builds: ["another sentence"] }).problem).toContain("conflicting");
  expect(read(source.replace("  - Reviewer-only:", "      - Nested.\n  - Reviewer-only:")).ok).toBe(false);
});

test("a heading inside sample code cannot supply a second document or contract", () => {
  const example = source + "\n```sh\n# Note: run this first\n### Contract (must match)\n```";
  const result = read(example);
  if (!result.ok) throw Error(result.error);
  expect(result.value.obligations).toHaveLength(2);
  expect(read(source + "\n# OTHER: Second brief").ok).toBe(false);
  expect(read(source + "\n### Contract (must match)").ok).toBe(false);
});
