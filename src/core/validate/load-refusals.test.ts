import { prepareFixture } from "../test-binding";
// proves ADR-0094:D60 (one citation form per rule, each clause once; a refused rule's clauses read
//        `unverified: contract-invalid` naming it; a rule that names no clause is a run diagnostic; a citation's
//        revision is carried, not compared) / ADR-0094:D53 (a text-size list without 16, or with a repeat, does
//        not load) / ADR-0094:D58 (a widths list without 375 or 1280 does not load) / ADR-0094:D32 (the widths
//        on each side of the 768 threshold) / ADR-0094:D59 (a `by-width` need with no widths does not load) /
//        ADR-0094:D55 (a `by-size` need with no text sizes does not load) / ADR-0094:D33 (one state form per
//        rule) / ADR-0094:D62 (every refusal arrives through ONE hook as a typed diagnostic) · plan-0649 U3 / KTD6
// Plausible violators: letting the list win when both forms are written (one clause judged twice, against
// ADR-0094:PA-10's option (b)); dropping a refused rule so its rows read `no-rule`; a duplicate-id check run
// AFTER expansion (every two-citation rule refused); a contract refusal that only warns (rows get judged on
// captures the contract never asked for); a per-rule refusal that blocks the whole run (one bad rule, zero rows).
//
// NOTE test_writer (SIS-1816): `loadRefusals` and `LoadRefusal` are this leaf's signatures (load-refusals.ts).
// The evaluator also sees malformed instructions that can't be expressed in DVL.
import { describe, expect, test } from "bun:test";
import { CoordinateFrame, DiagnosticSeverity, InstanceState, SizeWord, WidthWord, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { evaluate } from "../evaluate/evaluate";
import type { Declaration, Source, Dimensions } from "../dvl/operands";
import type { ObligationList } from "../schema/obligations-schema";
import { answerTextRule, controlHeightRule, controlsBinding, declarationsOf, programFor, one, SAMPLE_REV, obligation, obligationsFor, profileV1, snapshot } from "../test-support";
import { loadRefusals, RefusalScope, type LoadRefusal } from "./load-refusals";

const LISTED = { widths: [320, 375, 767, 768, 1280], text_sizes: [16, 20] };
type Raw = Record<string, unknown>;

const cited = (rule: Declaration, clauses: readonly string[], revision = SAMPLE_REV): Declaration =>
  ({ ...rule, cites: clauses.map((id) => ({ id, revision })) });
const worded = (rule: Declaration, words: Raw): Declaration => {
  const { viewport: _v, ...app } = rule.applicability;
  return { ...rule, applicability: { ...app, ...words } };
};
const height = (overrides: Partial<Declaration> = {}): Declaration => ({ ...declarationsOf(controlHeightRule())[0]!, ...overrides });
const answer = () => declarationsOf(answerTextRule())[0]!;

const sourceOf = (declarations: readonly Declaration[], dimensions: Dimensions = {}): Source => ({ declarations, ...dimensions });
const OBLIGATIONS = obligationsFor(["DSB-9200:C5", "DSB-9200:C18", "DSB-9200:C7"]);
const refusalsOf = (source: Source, obligations: ObligationList = OBLIGATIONS) => loadRefusals(source, obligations, controlsBinding());
const ruleRefusals = (rs: readonly LoadRefusal[], rule_id: string) => rs.filter((r) => r.scope === RefusalScope.Rule && r.rule_id === rule_id);
const contractRefusals = (rs: readonly LoadRefusal[]) => rs.filter((r) => r.scope === RefusalScope.Contract);

/** The faithful contract every refusal below is one edit away from: a two-citation law in every new word, with both lists. */
const faithful = () => sourceOf([worded(cited(height(), ["DSB-9200:C5", "DSB-9200:C7"]), { where: "all", width: "by-width", text_size: "by-size" }), answer()], LISTED);

describe("load-refusals — the faithful contract loads with no refusal (negative control)", () => {
  test("a two-citation law in the where/width/text-size words, with widths [320,375,767,768,1280] and text_sizes [16,20], has no refusal", () => {
    expect(refusalsOf(faithful())).toEqual([]);
  });

  test("ADR-0094:D27: a program with single citations, `viewport` and no lists has no refusal", () => {
    expect(refusalsOf(sourceOf([height(), answer()]))).toEqual([]);
  });

  test("KTD5: two instances of ONE authored law are not a duplicate rule_id", () => {
    expect(ruleRefusals(refusalsOf(faithful()), "control-height-min")).toEqual([]);
  });
});

describe("load-refusals — one citation form per rule, each clause once (ADR-0094:D60)", () => {
  test("a repetition alongside a distinct clause → a rule-scoped refusal naming that rule only", () => {
    const both = cited(height(), ["DSB-9200:C5", "DSB-9200:C7", "DSB-9200:C7"]);
    const rs = refusalsOf(sourceOf([both, answer()]));
    expect(ruleRefusals(rs, "control-height-min").length).toBeGreaterThan(0);
    expect(ruleRefusals(rs, "answer-region-text")).toEqual([]);
    expect(contractRefusals(rs)).toEqual([]);
  });

  test("an empty `cites` → a rule-scoped refusal", () => {
    expect(ruleRefusals(refusalsOf(sourceOf([cited(height(), []), answer()])), "control-height-min").length).toBeGreaterThan(0);
  });

  test("a clause named twice → a rule-scoped refusal naming the clause; the same rule naming it once has none", () => {
    const twice = ruleRefusals(refusalsOf(sourceOf([cited(height(), ["DSB-9200:C5", "DSB-9200:C5"]), answer()])), "control-height-min");
    expect(twice.length).toBeGreaterThan(0);
    expect(twice.map((r) => r.message).join(" ")).toContain("DSB-9200:C5");
    expect(ruleRefusals(refusalsOf(sourceOf([cited(height(), ["DSB-9200:C5"]), answer()])), "control-height-min")).toEqual([]);
  });

  test("an empty citation list cannot invalidate an unrelated declaration", () => {
    const rs = refusalsOf(sourceOf([cited(height(), []), answer()]));
    expect(ruleRefusals(rs, "answer-region-text")).toEqual([]);
    expect(contractRefusals(rs)).toEqual([]);
  });

  test("KTD5: an authored rule_id written twice is refused (checked before expansion, on the authored rules)", () => {
    const rs = refusalsOf(sourceOf([height(), { ...answer(), rule_id: "control-height-min" }]));
    expect(ruleRefusals(rs, "control-height-min").length).toBeGreaterThan(0);
  });

  test("ADR-0094:D60: a citation's revision is carried, not compared — a revision unlike the obligation list's is no refusal", () => {
    expect(refusalsOf(sourceOf([cited(height(), ["DSB-9200:C5"], "some other revision"), answer()]))).toEqual([]);
  });
});

describe("load-refusals — one form per field group on a rule (KTD2 / ADR-0094:D32 / ADR-0094:D33)", () => {
  test("`viewport` beside `where`, `width` or `text_size`, and neither `viewport` nor `where`, are each a rule-scoped refusal", () => {
    const legacyApp = height().applicability;
    for (const app of [{ ...legacyApp, where: "all" }, { ...legacyApp, width: WidthWord.ByWidth }, { ...legacyApp, text_size: SizeWord.BySize }, (({ viewport: _v, ...rest }) => rest)(legacyApp)] as const) {
      const rs = refusalsOf(sourceOf([{ ...height(), applicability: app }, answer()], LISTED));
      expect({ app, refused: ruleRefusals(rs, "control-height-min").length > 0 }).toEqual({ app, refused: true });
      expect(ruleRefusals(rs, "answer-region-text")).toEqual([]);
    }
  });

  test("an empty or repeated `where` list is a rule-scoped refusal; the same list without the repeat is none", () => {
    for (const where of [[], ["mobile", "mobile"]]) expect({ where, refused: ruleRefusals(refusalsOf(sourceOf([worded(height(), { where }), answer()])), "control-height-min").length > 0 }).toEqual({ where, refused: true });
    expect(ruleRefusals(refusalsOf(sourceOf([worded(height(), { where: ["mobile"] }), answer()])), "control-height-min")).toEqual([]);
  });

  test("ADR-0094:D33: `state` beside `states`, `states` beside `transition`, an empty `states` and a repeated `states` are each a rule-scoped refusal", () => {
    const app = height().applicability;
    const { state: _s, ...stateless } = app;
    for (const applicability of [
      { ...app, states: ["advanced"] },
      { ...stateless, states: ["default"], transition: { from: "default", action_id: "advance", to: "advanced" } },
      { ...stateless, states: [] },
      { ...stateless, states: ["default", "default"] },
    ]) {
      const rs = refusalsOf(sourceOf([{ ...height(), applicability }, answer()]));
      expect({ applicability, refused: ruleRefusals(rs, "control-height-min").length > 0 }).toEqual({ applicability, refused: true });
    }
    expect(refusalsOf(sourceOf([{ ...height(), applicability: { ...stateless, states: ["default", "advanced"] } }, answer()]))).toEqual([]);
    expect(refusalsOf(sourceOf([{ ...height(), applicability: { ...stateless, states: "all" } }, answer()]))).toEqual([]);
  });
});

describe("load-refusals — the contract's lists (ADR-0094:D53 / ADR-0094:D58 / ADR-0094:D32) are contract-scoped", () => {
  const listed = (extra: Dimensions) => refusalsOf(sourceOf([height(), answer()], { ...LISTED, ...extra }));
  const blocked = (extra: Dimensions, mention: RegExp) => {
    const rs = contractRefusals(listed(extra));
    expect({ extra, refused: rs.length > 0 }).toEqual({ extra, refused: true });
    expect({ extra, messages: rs.map((r) => r.message).join(" | ") }).toEqual({ extra, messages: expect.stringMatching(mention) });
  };

  test("ADR-0094:D53: text_sizes without 16, or with a size listed twice, does not load", () => {
    blocked({ text_sizes: [20] }, /16/);
    blocked({ text_sizes: [16, 20, 20] }, /20|twice|repeat|duplicate/i);
    expect(contractRefusals(listed({ text_sizes: [16] }))).toEqual([]);
  });

  test("ADR-0094:D58: widths without 375 or without 1280, or with a width listed twice, does not load", () => {
    blocked({ widths: [320, 767, 768, 1280] }, /375/);
    blocked({ widths: [320, 375, 767, 768] }, /1280/);
    blocked({ widths: [320, 375, 375, 767, 768, 1280] }, /375|twice|repeat|duplicate/i);
  });

  test("ADR-0094:D32: widths without the width on each side of the 768 breakpoint (767 and 768) do not load", () => {
    blocked({ widths: [320, 375, 768, 1280] }, /767/);
    blocked({ widths: [320, 375, 767, 1280] }, /768/);
    expect(contractRefusals(listed({ widths: [375, 767, 768, 1280] }))).toEqual([]);
  });

  test("ADR-0094:D59: a by-width need in a contract with no widths does not load — whether the rule's word or the clause's asks for it", () => {
    const ruleWord = contractRefusals(refusalsOf(sourceOf([worded(height(), { where: "mobile", width: "by-width" }), answer()])));
    expect(ruleWord.length).toBeGreaterThan(0);
    expect(ruleWord.map((r) => r.message).join(" ")).toMatch(/by-width|widths/);
    const clauseWord = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C5", [VerifierKind.Measure], { applicability: { surface: "controls", state: "default", where: "all", width: "by-width", consumer: "calibration" } }), obligation("DSB-9200:C18")] } as unknown as ObligationList;
    expect(contractRefusals(refusalsOf(sourceOf([height(), answer()]), clauseWord)).length).toBeGreaterThan(0);
    expect(contractRefusals(refusalsOf(sourceOf([height(), answer()], { widths: LISTED.widths }), clauseWord))).toEqual([]);
  });

  test("ADR-0094:D55: a by-size need in a contract with no text_sizes does not load — whether the rule's word or the clause's asks for it", () => {
    const ruleWord = contractRefusals(refusalsOf(sourceOf([worded(height(), { where: "mobile", text_size: "by-size" }), answer()])));
    expect(ruleWord.length).toBeGreaterThan(0);
    expect(ruleWord.map((r) => r.message).join(" ")).toMatch(/by-size|text_sizes|text size/);
    const clauseWord = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C5", [VerifierKind.Measure], { applicability: { surface: "controls", state: "default", where: "mobile", text_size: "by-size", consumer: "calibration" } }), obligation("DSB-9200:C18")] } as unknown as ObligationList;
    expect(contractRefusals(refusalsOf(sourceOf([height(), answer()]), clauseWord)).length).toBeGreaterThan(0);
    expect(contractRefusals(refusalsOf(sourceOf([height(), answer()], { text_sizes: [16, 20] }), clauseWord))).toEqual([]);
  });

  test("KTD2: an obligation that writes `where` beside `viewport`, or neither word, does not load (contract-scoped, as an invalid list blocks)", () => {
    for (const applicability of [{ surface: "controls", state: "default", viewport: ViewportClass.Mobile, where: "mobile", consumer: "calibration" }, { surface: "controls", state: "default", consumer: "calibration" }]) {
      const list = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C5", [VerifierKind.Measure], { applicability }), obligation("DSB-9200:C18")] } as unknown as ObligationList;
      expect({ applicability, refused: contractRefusals(refusalsOf(sourceOf([height(), answer()]), list)).length > 0 }).toEqual({ applicability, refused: true });
    }
  });
});

// ------------------------------------------------------------------ the refusals where they land
const RUN = { run_id: "run-1", engine_version: "0.1.0", snapshots: [snapshot()], transitions: [] };
/** The compiler attaches typed refusals before the evaluator enumerates rows. */
function pipeline({ declarations, ...dimensions }: Source, obligations: ObligationList = OBLIGATIONS) {
  const binding = controlsBinding();
  const program = programFor(declarations, { binding, obligations }, dimensions);
  const out = evaluate({ ...RUN, program, obligations, binding });
  if (!out.ok) throw new Error(`evaluate blocked: ${out.error.message}`);
  return out.value;
}
const row = (out: ReturnType<typeof pipeline>, id: string) => out.instances.find((i) => i.source_obligation_id === id && i.verifier_kind === VerifierKind.Measure)!;
const contractInvalidNaming = (out: ReturnType<typeof pipeline>, id: string, rule_id: string) => {
  const r = row(out, id);
  return { id, state: r.state, reason: r.state === InstanceState.Unverified ? r.reason : null, names: JSON.stringify(r.state === InstanceState.Unverified ? r.diagnostics : []).includes(rule_id) };
};

describe("load-refusals — a refused rule's clauses read `unverified: contract-invalid` naming it; its siblings are still judged (ADR-0094:D60)", () => {
  test("a repetition on one clause makes both cited clauses contract-invalid and the sibling rule still passes", () => {
    const both = cited(height(), ["DSB-9200:C5", "DSB-9200:C7", "DSB-9200:C7"]);
    const out = pipeline(sourceOf([both, answer()]));
    for (const id of ["DSB-9200:C5", "DSB-9200:C7"]) expect(contractInvalidNaming(out, id, "control-height-min")).toEqual({ id, state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid, names: true });
    expect(row(out, "DSB-9200:C18").state).toBe(InstanceState.Pass);
  });

  test("a clause named twice: that clause's row is contract-invalid naming the rule — never `no-rule`, never judged twice", () => {
    const out = pipeline(sourceOf([cited(height(), ["DSB-9200:C5", "DSB-9200:C5"]), answer()]));
    expect(contractInvalidNaming(out, "DSB-9200:C5", "control-height-min")).toEqual({ id: "DSB-9200:C5", state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid, names: true });
    expect(out.instances.filter((i) => i.source_obligation_id === "DSB-9200:C5")).toHaveLength(1);
  });

  test("a rule that names no clause (an empty `cites`) is a run diagnostic naming it, adds no row, and the clauses it meant to serve show no-rule", () => {
    const out = pipeline(sourceOf([cited(height(), []), answer()]));
    expect(out.diagnostics.some((d) => `${d.code} ${d.message}`.includes("control-height-min"))).toBe(true);
    expect(out.instances).toHaveLength(OBLIGATIONS.obligations.length);
    const c5 = row(out, "DSB-9200:C5");
    expect(c5.state === InstanceState.Unverified && c5.reason).toBe(UnverifiedReason.SubjectMissing);
    expect(row(out, "DSB-9200:C18").state).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D60 / ADR-0094:D27: `cites: [C5]` gives the row the single form gives — same state, rule id and observation", () => {
    const strip = (i: ReturnType<typeof row>) => ({ state: i.state, rule: i.state === InstanceState.Pass ? i.rule.rule_id : null, observed: i.state === InstanceState.Pass ? i.evidence.observed : null });
    const single = row(pipeline(sourceOf([height(), answer()])), "DSB-9200:C5");
    expect(strip(single)).toEqual({ state: InstanceState.Pass, rule: "control-height-min", observed: { "rect.height": 44 } });
    expect(strip(row(pipeline(sourceOf([cited(height(), ["DSB-9200:C5"]), answer()])), "DSB-9200:C5"))).toEqual(strip(single));
  });

  test("ADR-0094:D60: a citation whose revision differs from the obligation list's is carried on its instance and still judged", () => {
    const c5 = row(pipeline(sourceOf([cited(height(), ["DSB-9200:C5"], "another revision"), answer()])), "DSB-9200:C5");
    expect(c5.state).toBe(InstanceState.Pass);
    if (c5.state === InstanceState.Pass) expect(c5.rule.source_revision).toBe("another revision");
  });
});

describe("load-refusals — a contract-scoped refusal blocks the run before any row (ADR-0094:D53 / ADR-0094:D58 / ADR-0094:D59 / ADR-0094:D55)", () => {
  const list = "widths: 320 375 767 768 1280; text-sizes: 16 20;";
  const answerCheck = `@state default {
  @rule answer-region-text C18 { answer { text: "The browser holds the token."; } }
}`;
  const check = `@state default {
  width: by-width;
  text-size: by-size;
  @rule control-height-min C5,C7 { control { height: >= $touch-target-min-mobile; } }
}
${answerCheck}`;
  const prepare = (dimensions: string, rules = check) => prepareFixture({
    dvl: `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
  ${dimensions}
}
${rules}`,
    profile: profileV1(), binding: controlsBinding(), obligations: OBLIGATIONS,
  });

  test("the faithful listed contract prepares; each one-edit variant is a blocking diagnostic that names what is wrong", () => {
    expect(prepare(list).ok).toBe(true);
    for (const [extra, mention] of [["16 ", /16/], ["375 ", /375/], ["767 ", /767/]] as const) {
      const res = prepare(list.replace(extra, ""));
      expect({ extra, ok: res.ok }).toEqual({ extra, ok: false });
      if (res.ok) continue;
      expect(res.error.severity).toBe(DiagnosticSeverity.Blocking);
      expect({ extra, message: res.error.message }).toEqual({ extra, message: expect.stringMatching(mention) });
    }
  });

  test("ADR-0094:D59 / ADR-0094:D55: a by-width or a by-size rule in a contract with no lists blocks; with the lists it prepares", () => {
    expect(prepare("", check.replace("text-size: by-size;", "")).ok).toBe(false);
    expect(prepare("", check.replace("width: by-width;", "")).ok).toBe(false);
    expect(prepare(list).ok).toBe(true);
  });

  test("a rule-scoped refusal does NOT block: the run prepares and every other rule is judged", () => {
    const result = prepare(list, `@rule height {
  cite: "DSB-9200:C5" "${SAMPLE_REV}";
  cite: "DSB-9200:C5" "${SAMPLE_REV}";
  in: "default";
  where: "mobile";
  fixture: "faithful";
  verify: measure;
  capability: layout-box;
  @range control { height: >= 44px; }
}
${answerCheck}`);
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.program.refusals).toContainEqual(expect.objectContaining({ rule_id: "height", code: "citation:repeated" }));
    const judged = evaluate({ ...result.value, ...RUN });
    if (!judged.ok) throw Error(judged.error.message);
    expect(row(judged.value, "DSB-9200:C18").state).toBe(InstanceState.Pass);
    expect(row(judged.value, "DSB-9200:C5").state).toBe(InstanceState.Unverified);
  });
});

// ================================================================ SIS-1818: same-as refusals through the one hook
// proves ADR-0094:D74 (a `same-as` rule whose own states — one, a list, or `all` — include the other state is refused
//        at load through ADR-0094:D62's hook, and so is one whose other state the binding does not declare; each clause
//        such a rule cites reads `unverified: contract-invalid`, as ADR-0094:D60 says) · plan-0651 U6 / KTD12
// Plausible violators: a check on `state` alone (misses `states: [...]` and `states: "all"`); a contract-scoped
// refusal (every sibling rule's rows lost); a refusal in the schema decode (one bad rule blocks the run).
// Negative control: a rule comparing two distinct declared states loads with no refusal.
const sameAs = (other: string, app: Raw = {}, rule_id = "answer-same-as"): Declaration => {
  const base = height({ rule_id });
  const { state: _s, ...rest } = base.applicability;
  return {
    ...base,
    operator: { id: "same-as", version: "1" },
    subjects: [{ semantic_id: "answer", cardinality: one }],
    expected: { same_as: { state: other }, coordinate_frame: CoordinateFrame.Viewport, tolerance: 0 },
    applicability: { ...rest, state: "default", ...app },
  };
};
const withStates = (rule: Declaration, states: string[] | "all"): Declaration => {
  const { state: _s, ...rest } = rule.applicability;
  return { ...rule, applicability: { ...rest, states } };
};

describe("load-refusals — ADR-0094:D74: a same-as rule never compares a capture with itself, and names a declared state", () => {
  test("ADR-0094:D74: a rule judged in `default` compared with `advanced` loads with no refusal (negative control)", () => {
    expect(refusalsOf(sourceOf([sameAs("advanced"), answer()]))).toEqual([]);
  });

  test("ADR-0094:D74: a rule judged in `default` compared with `default` is refused, rule-scoped, naming the rule", () => {
    const rs = refusalsOf(sourceOf([sameAs("default"), answer()]));
    expect(ruleRefusals(rs, "answer-same-as").length).toBeGreaterThan(0);
    expect(ruleRefusals(rs, "answer-region-text")).toEqual([]);
    expect(contractRefusals(rs)).toEqual([]);
  });

  test("ADR-0094:D74: a state list that holds the other state is refused", () => {
    const rs = refusalsOf(sourceOf([withStates(sameAs("advanced"), ["default", "advanced"]), answer()]));
    expect(ruleRefusals(rs, "answer-same-as").length).toBeGreaterThan(0);
  });

  test("ADR-0094:D74: `states: all` is refused, because every declared state includes the other state (violator: a check on `state` alone)", () => {
    const rs = refusalsOf(sourceOf([withStates(sameAs("advanced"), "all"), answer()]));
    expect(ruleRefusals(rs, "answer-same-as").length).toBeGreaterThan(0);
  });

  test("ADR-0094:D74: a state list that omits the other state loads (negative control for the list check)", () => {
    expect(ruleRefusals(refusalsOf(sourceOf([withStates(sameAs("advanced"), ["default"]), answer()])), "answer-same-as")).toEqual([]);
  });

  test("ADR-0094:D74: a rule that names no state is judged in `default`, so comparing it with `default` is refused (violator: an unwritten state read as no state)", () => {
    const { state: _s, ...rest } = sameAs("default").applicability;
    const rs = refusalsOf(sourceOf([{ ...sameAs("default"), applicability: rest }, answer()]));
    expect(ruleRefusals(rs, "answer-same-as").length).toBeGreaterThan(0);
  });

  test("ADR-0094:D74: an other state the binding does not declare is refused, naming the state", () => {
    const rs = ruleRefusals(refusalsOf(sourceOf([sameAs("ghost"), answer()])), "answer-same-as");
    expect(rs.length).toBeGreaterThan(0);
    expect(JSON.stringify(rs)).toContain("ghost");
  });

  test("ADR-0094:D62, ADR-0094:D27: the hook's existing refusals are unchanged beside a same-as rule (the faithful contract plus a faithful same-as still has none)", () => {
    expect(refusalsOf(sourceOf([...faithful().declarations, sameAs("advanced")], LISTED))).toEqual([]);
  });

  test("ADR-0094:D74, ADR-0094:D60: through prepareRun → evaluate, the self-comparing rule's clause is contract-invalid naming it; its sibling rule is still judged", () => {
    const out = pipeline(sourceOf([sameAs("default"), answer()]));
    expect(contractInvalidNaming(out, "DSB-9200:C5", "answer-same-as")).toEqual({ id: "DSB-9200:C5", state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid, names: true });
    expect(row(out, "DSB-9200:C18").state).not.toBe(InstanceState.Unverified);
  });

  test("ADR-0094:D74, ADR-0094:D60: through the pipeline, an undeclared other state is contract-invalid on its clause too", () => {
    const out = pipeline(sourceOf([sameAs("ghost"), answer()]));
    expect(contractInvalidNaming(out, "DSB-9200:C5", "answer-same-as")).toEqual({ id: "DSB-9200:C5", state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid, names: true });
  });
});
