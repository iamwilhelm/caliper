import { describe, expect, test } from "bun:test";
import { buildPacket, validatePacket, VerifierKind, ViewportClass } from "caliper";
import { alsoRestsOn, decodeDispositions, decodeJudgmentSession, isCurrent, judgedPartOf, JudgedPart, packetInputFor, packetQuestionOf, questionSha256Of, sealedPrompt, type ReuseKeys } from "./review-packets-core";

const sha = (digit: string): string => digit.repeat(64);
const commit = (digit: string): string => digit.repeat(40);

const keys = (): ReuseKeys => ({
  screenshot_sha256: sha("1"),
  asset_identity: {
    js: "main-content.js",
    css: "main-content.css",
    source_commit: commit("a"),
    source_diff_sha256: sha("2"),
  },
  fixture_sha256: sha("3"),
  contract_version: "contract-v1",
  binding_version: "binding-v1",
});

describe("review judgment reuse", () => {
  test("a moved source commit or diff does not invalidate unchanged rendered evidence", () => {
    const recorded = keys();
    const live: ReuseKeys = {
      ...recorded,
      asset_identity: {
        ...recorded.asset_identity,
        source_commit: commit("b"),
        source_diff_sha256: sha("4"),
      },
    };

    expect(isCurrent(recorded, live)).toBe(true);
  });

  test("a renamed served bundle with byte-identical pixels keeps the judgment (ADR-0092:D9: the bundle binds the session, not the row)", () => {
    const recorded = keys();
    const live: ReuseKeys = {
      ...recorded,
      asset_identity: { ...recorded.asset_identity, js: "main-changed.js", css: "main-changed.css" },
    };

    expect(isCurrent(recorded, live)).toBe(true);
  });

  test("a changed capture invalidates the judgment even under the same bundle", () => {
    const recorded = keys();
    const live: ReuseKeys = { ...recorded, screenshot_sha256: sha("9") };

    expect(isCurrent(recorded, live)).toBe(false);
  });

  // --- the rule-granular key (SIS-1324) ---

  test("a sibling rule's contract edit does NOT stale this row (the coarse version key staled every row on any bump)", () => {
    const recorded: ReuseKeys = { ...keys(), rule_sha256: sha("7") };
    // the live run re-judged under a bumped contract version, but THIS row's rule bytes are unchanged
    const live: ReuseKeys = { ...recorded, contract_version: "contract-v2" };

    expect(isCurrent(recorded, live)).toBe(true);
  });

  test("a tightened threshold with byte-identical pixels stales the row (the soundness gap the version key left)", () => {
    // same pixels, same fixture, same contract_version — but the rule the verdict read changed
    const recorded: ReuseKeys = { ...keys(), rule_sha256: sha("7") };
    const live: ReuseKeys = { ...recorded, rule_sha256: sha("8") };

    expect(isCurrent(recorded, live)).toBe(false);
  });

  test("legacy session rows (no rule hash) keep the coarse contract/binding comparison", () => {
    const recorded: ReuseKeys = keys(); // pre-0.66.4 row: no rule_sha256
    expect(isCurrent(recorded, { ...keys(), rule_sha256: sha("7") })).toBe(true);
    expect(isCurrent(recorded, { ...keys(), contract_version: "contract-v2" })).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1816
// proves ADR-0094:D32 (readers of a row label go through the one projection: `all` + `independent` is the `any` row,
//        `all` + `by-layout`/`by-width` the mobile and desktop rows) / ADR-0094:D27 (a legacy list gives the keys it
//        gives today) / ADR-0094:D65 (a retrofitted row keys the same judgments as its legacy twin) · plan-0649 U8 / KTD3
// Review (`reviewerKeys`) keys judgments by (obligation, kind, state, viewport label).
// Plausible violator: a reader that still reads `o.applicability.viewport` directly — a retrofitted row then has no
// key, and every stored judgment on it vanishes from review.
// NOTE test_writer (SIS-1816): the oracle is the legacy list itself — each obligation rewritten into the new words
// through ADR-0094:D32's aliases must give EXACTLY the legacy keys; no copy of the key logic lives here.
import { decodeObligationList, type Obligation } from "../src/core/schema/obligations-schema";
import { coverageKey, reviewerKeys } from "./review-packets-core";

const ALIAS: Readonly<Record<string, Record<string, string>>> = {
  mobile: { where: "mobile" },
  desktop: { where: "desktop" },
  both: { where: "all" },
  any: { where: "all", width: "independent" },
};
const entry = (id: string, viewport: string | null, words: Record<string, string> = {}, state = "default", kinds = ["measure", "perceptual"]) => ({
  source_obligation_id: id,
  source_revision: "r1",
  complete_meaning: `${id} meaning`,
  applicability: { surface: "figure", state, consumer: "c", ...(viewport === null ? {} : { viewport }), ...words },
  verifier_kinds: kinds,
});
function decodedList(obligations: readonly unknown[]): Obligation[] {
  const res = decodeObligationList({ schema_version: "1", ledger_ref: "ledger", obligations });
  if (!res.ok) throw new Error(`obligation list does not decode: ${JSON.stringify(res.error)}`);
  return [...res.value.obligations];
}
const LEGACY = [
  entry("X:C1", "mobile"),
  entry("X:C2", "desktop", {}, "default,hover"),
  entry("X:C3", "both", {}, "default", ["measure", "rendered"]),
  entry("X:C4", "any", {}, "default,pressed"),
];
const twinOf = (o: ReturnType<typeof entry>) => {
  const { viewport, ...app } = o.applicability as Record<string, string>;
  return { ...o, applicability: { ...app, ...ALIAS[viewport!] } };
};
const reviewKeySet = (obligations: readonly Obligation[]) => reviewerKeys(obligations).map(coverageKey).sort();

describe("review keys read the where words through the projection (ADR-0094:D32 / ADR-0094:D65 / KTD3)", () => {
  test("ADR-0094:D27: every legacy word rewritten into the new words through D32's aliases gives exactly the legacy keys", () => {
    const legacy = decodedList(LEGACY);
    const twins = decodedList(LEGACY.map(twinOf));
    expect(reviewKeySet(twins)).toEqual(reviewKeySet(legacy));
  });

  test("ADR-0094:D65: an `all` + `independent` row gives the `any` key; `all` + `by-width` gives the mobile and desktop keys", () => {
    const independent = reviewKeySet(decodedList([entry("X:C9", null, { where: "all", width: "independent" }, "default", ["perceptual"])]));
    expect(independent).toEqual(["X:C9|perceptual|default|any"]);
    const byWidth = reviewKeySet(decodedList([entry("X:C9", null, { where: "all", width: "by-width" }, "default", ["perceptual"])]));
    expect(byWidth).toEqual(["X:C9|perceptual|default|desktop", "X:C9|perceptual|default|mobile"]);
  });

  test("negative control: the same row retrofitted to `all` + `by-layout` (the wrong retrofit) gives different keys — two rows, no `any`", () => {
    const right = reviewKeySet(decodedList([entry("X:C9", null, ALIAS.any, "default", ["perceptual"])]));
    const wrong = reviewKeySet(decodedList([entry("X:C9", null, { where: "all", width: "by-layout" }, "default", ["perceptual"])]));
    expect(right).toEqual(reviewKeySet(decodedList([entry("X:C9", "any", {}, "default", ["perceptual"])])));
    expect(wrong).not.toEqual(right);
  });
});

// NOTE SIS-1816 (implementer wiring test; hindsight 2026-11-24): which other captures of a reviewer row's state its
// judgment also rests on, beside the primary its reuse key names.
describe("alsoRestsOn — a reviewer row's other captures (SIS-1816)", () => {
  const at = (cls: ViewportClass, text_size_px = 16) => ({ cls, text_size_px });
  test("a class row rests on every capture of its class (another width, another text size) and on no other class", () => {
    expect(alsoRestsOn(ViewportClass.Mobile, at(ViewportClass.Mobile), at(ViewportClass.Mobile))).toBe(true);
    expect(alsoRestsOn(ViewportClass.Mobile, at(ViewportClass.Mobile), at(ViewportClass.Mobile, 20))).toBe(true);
    expect(alsoRestsOn(ViewportClass.Mobile, at(ViewportClass.Mobile), at(ViewportClass.Desktop))).toBe(false);
  });
  test("an `any` row rests on its primary's class at another text size only: width cannot affect it", () => {
    expect(alsoRestsOn(ViewportClass.Any, at(ViewportClass.Desktop), at(ViewportClass.Desktop, 20))).toBe(true);
    expect(alsoRestsOn(ViewportClass.Any, at(ViewportClass.Desktop), at(ViewportClass.Desktop))).toBe(false);
    expect(alsoRestsOn(ViewportClass.Any, at(ViewportClass.Desktop), at(ViewportClass.Mobile, 20))).toBe(false);
  });
});

// NOTE ADR-0092:D29 (carrying out D22 / D23) — a reviewer row judges the clause's reviewer-only part. On PR #1096 every packet asked the
// whole clause, so a reviewer judged by eye values the rules already measured (C20 and C33 came back `unverified`,
// and one capture was misread). Plausible violators: the narrowed question still asks the whole claim; the reading
// is dropped, so the reviewer cannot tell what is measured; a legacy row with no reviewer-only text changes.
describe("packetInputFor — the question a reviewer row asks (ADR-0092:D29)", () => {
  const obligation = (extra: Partial<Obligation>): Obligation => ({
    source_obligation_id: "DSB-9202:C33",
    source_revision: "PA-12",
    complete_meaning: "Code reads in the one syntax palette, the old palette nowhere. — annotation: agent note",
    applicability: { surface: "read-row", state: "open-lines", viewport: ViewportClass.Desktop, consumer: "test-app" },
    verifier_kinds: [VerifierKind.Measure, VerifierKind.Perceptual],
    ...extra,
  });
  const args = (o: Obligation) => ({ obligation: o, kind: VerifierKind.Perceptual as const, reference: { path_or_doc: "DSB-9202-prototype.html", content_hash: "a".repeat(64) }, evidence: [{ artifact_path: "shot.png", manifest_ref: "main.js" }], fixture: { id: "f", hash: "b".repeat(64) }, state: "open-lines", viewport: { w: 1280, h: 720, class: ViewportClass.Desktop } });
  const reviewerOnly = "The code reads as one language at a glance: no token stands out as from another theme.";
  const reading = "Every token's color is one of the palette's --syntax-* tokens (design system, Syntax palette).";

  test("a row with a reviewer-only part asks only that part and names the reading as measured by the rules", () => {
    const input = packetInputFor(args(obligation({ reviewer_only: reviewerOnly, reading })));
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    expect(input.value.reader_question).toContain(`Judge only this part of the claim: ${reviewerOnly}`);
    expect(input.value.reader_question).toContain(`measured by the engine's rules, not by you`);
    expect(input.value.reader_question).toContain(reading);
    expect(input.value.reader_question).not.toContain("Claim: Code reads");
    expect(input.value.intended_relationship.carrying_structure).toBe(reviewerOnly);
    // The whole clause still rides as the source claim, for context.
    expect(input.value.source_claim.complete_meaning).toContain("Code reads in the one syntax palette");
  });

  // SIS-1395: every reader question names the claim as the authority and the reference as illustration. The narrowed
  // question is still a reader question over the same approved reference, so it keeps that order; without it a
  // reviewer-only row is the one row whose question lets the prototype's CSS stand in for the contract again.
  test("the narrowed question keeps the claim-governs order of SIS-1395, with or without a reading", () => {
    for (const o of [obligation({ reviewer_only: reviewerOnly, reading }), obligation({ reviewer_only: reviewerOnly })]) {
      const input = packetInputFor(args(o));
      expect(input.ok).toBe(true);
      if (!input.ok) continue;
      expect(input.value.reader_question).toContain("The claim governs; the approved reference illustrates it.");
      expect(input.value.reader_question).not.toMatch(/judged against the approved reference/);
    }
  });

  test("a wholly reviewer-only clause (no reading) names no measured part", () => {
    const input = packetInputFor(args(obligation({ reviewer_only: reviewerOnly })));
    expect(input.ok && input.value.reader_question.includes(reviewerOnly)).toBe(true);
    expect(input.ok && input.value.reader_question.includes("measured by the engine's rules")).toBe(false);
    expect(judgedPartOf(obligation({ reviewer_only: reviewerOnly }))).toEqual({ kind: JudgedPart.ReviewerOnly, reviewer_only: reviewerOnly, measured: null });
  });

  test("control: a row with no reviewer-only part (or a blank one) asks the whole claim, as before", () => {
    for (const o of [obligation({ reading }), obligation({ reviewer_only: "  " })]) {
      const input = packetInputFor(args(o));
      expect(input.ok).toBe(true);
      if (!input.ok) continue;
      expect(input.value.reader_question).toContain("Claim: Code reads in the one syntax palette, the old palette nowhere.");
      expect(input.value.reader_question).not.toContain("Judge only this part");
      expect(input.value.intended_relationship.carrying_structure).toBe("Code reads in the one syntax palette, the old palette nowhere.");
    }
  });

  test("the sealed prompt tells the reviewer to judge a named part only", () => {
    const input = packetInputFor(args(obligation({ reviewer_only: reviewerOnly, reading })));
    if (!input.ok) throw new Error("packet input");
    const packet = buildPacket(input.value);
    if (!packet.ok) throw new Error("packet");
    const prompt = sealedPrompt(packet.value, null);
    expect(prompt).toContain("When the reader question names one part of the claim to judge, judge that part only.");
    expect(prompt).toContain(reviewerOnly);
    expect(validatePacket(JSON.parse(JSON.stringify(packet.value))).ok).toBe(true);
  });

  // The motivating failure was a reviewer measuring by eye a value the rules measure. The authority rule "where the
  // claim names a value, judge that value" read over the whole source claim says to do exactly that, so it must be
  // scoped to the part the reader question asks, or the prompt gives the reviewer two contradictory orders.
  test("the sealed prompt's value rule covers only the part the reader question asks, never every value of the whole claim", () => {
    const input = packetInputFor(args(obligation({ reviewer_only: reviewerOnly, reading })));
    if (!input.ok) throw new Error("packet input");
    const packet = buildPacket(input.value);
    if (!packet.ok) throw new Error("packet");
    const prompt = sealedPrompt(packet.value, null);
    expect(prompt).not.toMatch(/Where the claim names a value[^.]*, judge that value/);
    expect(prompt).toMatch(/Where the part of the claim the reader question asks you to judge names a value[^.]*, judge that value/);
  });
});

// NOTE ADR-0092:D31 — the question key: equal hashes reuse, different ones stale, and a side without one (a row sealed
// before D31) falls back to the other keys.
describe("isCurrent — the question key (ADR-0092:D31)", () => {
  test("a different question stales; the same one, or one side without a key, does not", () => {
    const base = keys();
    expect(isCurrent({ ...base, question_sha256: sha("5") }, { ...base, question_sha256: sha("6") })).toBe(false);
    expect(isCurrent({ ...base, question_sha256: sha("5") }, { ...base, question_sha256: sha("5") })).toBe(true);
    expect(isCurrent(base, { ...base, question_sha256: sha("6") })).toBe(true);
  });

  test("the hash moves with the asked text and with nothing else of the packet", () => {
    const o = { source_obligation_id: "DSB-9202:C33", source_revision: "PA-12", complete_meaning: "One palette.", applicability: { surface: "read-row", state: "open-lines", viewport: ViewportClass.Desktop, consumer: "test-app" }, verifier_kinds: [VerifierKind.Perceptual] };
    const whole = questionSha256Of(packetQuestionOf(o, "open-lines", ViewportClass.Desktop));
    expect(questionSha256Of(packetQuestionOf(o, "open-lines", ViewportClass.Desktop))).toBe(whole);
    expect(questionSha256Of(packetQuestionOf({ ...o, reviewer_only: "Reads as one language." }, "open-lines", ViewportClass.Desktop))).not.toBe(whole);
    expect(questionSha256Of(packetQuestionOf({ ...o, complete_meaning: "Two palettes." }, "open-lines", ViewportClass.Desktop))).not.toBe(whole);
  });
});

// NOTE the decoders name the first issue by its path from the root. Reading the path off the ParseError's top-level
// issue named nothing (a composite issue carries no path of its own), so a seal refused over a `note` field said only
// "would not decode after sealing:" and left the operator to find the field (PR #1096).
describe("the session and dispositions decoders name the field they refuse", () => {
  const session = {
    session_id: "s1",
    opened_at: "2026-11-27T10:00:00.000Z",
    seal: null,
    judged_by: "reviewer",
    independence: "established",
    pass_1: { opened_at: "2026-11-27T10:00:00.000Z", exposed_material: [], ledger_ref: "run.json", ledger_sha256: null, recorded_at: null },
    pass_2: null,
    rows: [],
    complaint_dispositions: [{ complaint_ref: "c#1", disposition: "open", justifying_rows: [], note: "free text" }],
  };

  test("a session with an extra field in a complaint disposition names complaint_dispositions.0.note", () => {
    const res = decodeJudgmentSession(session);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.path).toBe("complaint_dispositions.0.note");
  });

  test("a dispositions file with an unknown disposition word names its path; the documented shape decodes", () => {
    const bad = decodeDispositions({ contract_gaps: [], complaint_dispositions: [{ complaint_ref: "c#1", disposition: "fixed", justifying_rows: [] }] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.path).toBe("complaint_dispositions.0.disposition");
    expect(decodeDispositions({ contract_gaps: [{ surface: "s", state: "default", viewport: "desktop", missing_promise: "m", disposition: null }], complaint_dispositions: [] }).ok).toBe(true);
  });

  test("a dispositions file missing a list is refused by the list's name", () => {
    const res = decodeDispositions({ complaint_dispositions: [] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.path).toBe("contract_gaps");
  });
});
