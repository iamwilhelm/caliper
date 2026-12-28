import { prepareFixture } from "../test-binding";
// proves ADR-0094:D36 (when a contract and its binding load, the check refuses a text test, negated or plain, on a
//        subject declared absent, and a `data-design-*` attribute that states a judgment) / ADR-0094:D95 (a subject is
//        absent by the rule's `absent`, the binding's `absent`, or a `presence-transition` zero before or after; the
//        closed list of text tests, found anywhere in the locator — inside `:has()`, `:not()`, `:is()` and on either
//        side of `>>` — with quoted string contents ignored; one diagnostic per subject naming the subject, the test
//        and the declaration; a present subject keeps any text test) / ADR-0094:D99 (the closed judgment-attribute
//        list holds `data-design-overflow`; a subject locator or `scope_locator` naming it does not load; every other
//        `data-design-*` attribute loads; setup confirmations and attribute rules are not read) / ADR-0094:G11 /
//        DSB-9201:D-legacy-12 (the dots' absence at desktop is a count, never a label search) · plan-0652 U9 / KTD8
// Plausible violators: checking only `:has-text` and `:text-is` (a role name, an `internal:` engine or an aria-label
// attribute loads); reading the raw string (a test-shaped label inside a quoted attribute value refuses a subject);
// checking only the top level (a test inside `:not(:has-text(…))` or after `>>` loads); refusing every subject that
// has a text test (a present subject's label is refused); reading only the rule's cardinality (a binding `absent` or a
// presence-transition zero loads); refusing only the rules that name the subject (ADR-0094:PA-29: the binding must not
// load); an allow-list of identity hooks or a `data-design-*` prefix ban (a new hook, or `data-design-scroll`, is
// refused); scanning the whole binding JSON (a confirmation or an attribute-transition rule on `data-design-overflow`
// is refused); a rule-scoped refusal (the run is judged instead of blocked); one refusal per test instead of per
// subject; an unterminated quote read as no test (an unreadable locator loads on an absent subject).
//
// NOTE test_writer (SIS-1819): every assertion goes through `loadRefusals` (the one load hook) and `prepareRun`, the
// stable public seams; the new pure reader (`locator-tests.ts`'s `textTestsOf` / `judgmentAttributesOf`) is not
// imported, so this file links today and fails on the verdicts. The refusal codes `binding:text-test-on-absent` and
// `binding:judgment-attribute` are sis1819-wire-shapes.md's.
import { describe, expect, test } from "bun:test";
import { CardinalityKind, ObservationCapability, OperatorId, OperatorVersion, VerifierKind, ViewportClass } from "../enums";
import type { Binding } from "../schema/binding-schema";
import type { ClaimSpec, Source } from "../dvl/operands";
import {
  answerTextRule,
  outlineRule,
  partOf,
  someText,
  applicabilityMobile,
  CALIBRATION_CONSUMER,
  controlHeightRule,
  controlsBinding,
  declarationsOf,
  SAMPLE_REV,
  obligationsFor,
  profileV1,
} from "../test-support";
import { loadRefusals, RefusalScope, type LoadRefusal } from "./load-refusals";

type Raw = Record<string, unknown>;
const plain = <T>(v: unknown) => JSON.parse(JSON.stringify(v)) as T;
const OBLIGATIONS = obligationsFor(["DSB-9200:C5", "DSB-9200:C18", "DSB-9200:C14"]);
const TEXT_CODE = "binding:text-test-on-absent";
const ATTR_CODE = "binding:judgment-attribute";
const SUBJECT = "ghost";

const one = { kind: CardinalityKind.One } as const;
const absentCard = { kind: CardinalityKind.Absent } as const;

/** A numeric-range rule that declares `subject` absent through its cardinality (DSB-9201's indicator-absent-on-desktop shape). */
const absentRule = (subject: string, rule_id = `${subject}-absent`): ClaimSpec => ({
  rule_id,
  source_obligation_id: "DSB-9200:C5",
  source_revision: SAMPLE_REV,
  operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 },
  applicability: applicabilityMobile(),
  subjects: [{ semantic_id: subject, cardinality: absentCard }],
  expected: { measurement: "resolved_count", unit: "count", tolerance: 0, max: 0 },
  capability_required: ObservationCapability.Presence,
  verifier_kind: VerifierKind.Measure,
});
/** The same rule, counting the subject present (cardinality one, count 1). */
const presentRule = (subject: string, rule_id = `${subject}-present`): ClaimSpec => ({
  ...absentRule(subject, rule_id),
  subjects: [{ semantic_id: subject, cardinality: one }],
  expected: { measurement: "resolved_count", unit: "count", tolerance: 0, min: 1, max: 1 },
});
/** A presence-transition rule naming `subject` with these counts (presence-transition.test.ts's rule shape). */
const presenceRule = (subject: string, before_count: number, after_count: number, rule_id = `${subject}-presence`): ClaimSpec => ({
  rule_id,
  source_obligation_id: "DSB-9200:C5",
  source_revision: SAMPLE_REV,
  operator: { id: OperatorId.PresenceTransition, version: OperatorVersion.V1 },
  applicability: { fixture_id: "faithful", transition: { from: "default", action_id: "advance", to: "advanced" }, viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER },
  subjects: [{ semantic_id: subject, cardinality: one }],
  expected: { before_count, after_count },
  capability_required: ObservationCapability.Presence,
  verifier_kind: VerifierKind.Browser,
});
/** An attribute-transition rule reading `attribute_name` on the control (attribute-transition.test.ts's shape). */
const attributeRule = (attribute_name: string): ClaimSpec => ({
  rule_id: "control-attribute-transition",
  source_obligation_id: "DSB-9200:C14",
  source_revision: SAMPLE_REV,
  operator: { id: OperatorId.AttributeTransition, version: OperatorVersion.V1 },
  applicability: { fixture_id: "faithful", transition: { from: "default", action_id: "advance", to: "advanced" }, viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER },
  subjects: [{ semantic_id: "control", cardinality: one }],
  expected: { attribute_name, attribute_change: "changed" },
  capability_required: ObservationCapability.Presence,
  verifier_kind: VerifierKind.Browser,
});

const sourceOf = (extra: readonly ClaimSpec[]): Source => ({ declarations: declarationsOf(controlHeightRule(), answerTextRule(), ...extra) });
type ExtraSubject = { readonly semantic_id: string; readonly locator: string; readonly expected_cardinality?: { kind: CardinalityKind } };
const bindingOf = (extra: readonly ExtraSubject[], overrides: Raw = {}) => {
  const base = controlsBinding();
  return plain<Binding>({ ...base, subjects: [...base.subjects, ...extra.map((s) => ({ expected_cardinality: one, ...s }))], ...overrides });
};
const refusalsOf = (source: Source, binding: Binding) => loadRefusals(source, OBLIGATIONS, binding);
const contractScoped = (rs: readonly LoadRefusal[]) => rs.filter((r) => r.scope === RefusalScope.Contract);

/** The ghost subject declared absent by its rule's cardinality, located by `locator`. */
const onAbsent = (locator: string) => refusalsOf(sourceOf([absentRule(SUBJECT)]), bindingOf([{ semantic_id: SUBJECT, locator }]));
/** The ghost subject counted present by its rule, located by `locator`. */
const onPresent = (locator: string) => refusalsOf(sourceOf([presentRule(SUBJECT)]), bindingOf([{ semantic_id: SUBJECT, locator }]));

/** One contract-scoped refusal with `code` whose message names every `mention`. */
const refusedOnce = (rs: readonly LoadRefusal[], code: string, mentions: readonly string[]) => {
  const cs = contractScoped(rs);
  return { count: cs.length, code: cs[0]?.code, names: Object.fromEntries(mentions.map((m) => [m, cs[0]?.message.includes(m) ?? false])) };
};
const refusedShape = (code: string, mentions: readonly string[]) => ({ count: 1, code, names: Object.fromEntries(mentions.map((m) => [m, true])) });

// ADR-0094:D95's closed list, each as a locator, with the token the diagnostic must name.
const TEXT_TESTS: readonly (readonly [string, string])[] = [
  ['[data-subject="ghost"]:has-text("Save")', "has-text"],
  ['button:text("Save")', ":text("],
  ['button:text-is("Save")', "text-is"],
  ['button:text-matches("sa.e", "i")', "text-matches"],
  ["text=Save", "text="],
  ['internal:text="Save"i', "internal:text"],
  ['internal:has-text="Save"', "internal:has-text"],
  ['internal:has-not-text="Save"', "internal:has-not-text"],
  ['internal:label="Name"', "internal:label"],
  ['internal:attr=[placeholder="Name"i]', "internal:attr"],
  ['role=button[name="Save"]', "name"],
  ['internal:role=button[name="Save"i]', "name"],
  ['xpath=//button[text()="Save"]', "xpath"],
  ['//button[text()="Save"]', "xpath"],
  ['button[aria-label="Close"]', "aria-label"],
  ['a[title="Home"]', "title"],
  ['img[alt="Logo"]', "alt"],
  ['input[placeholder="Search"]', "placeholder"],
  ['input[value="Go"]', "value"],
  ['button[aria-label*="Clo"]', "aria-label"],
];
// The same tests nested, as ADR-0094:D95 requires them found.
const NESTED: readonly (readonly [string, string])[] = [
  ['div:not(:has-text("Save"))', "has-text"],
  ['div:has(> button:text-is("conv"))', "text-is"],
  ['div:is(span, :text("Save"))', ":text("],
  ['div:has(> button[aria-label="Close"])', "aria-label"],
  ['div:not(:is(:has(button:text-matches("x"))))', "text-matches"],
  ['[data-subject="ghost"] >> text=Save', "text="],
  ['text=Save >> button', "text="],
  ['div >> button:has-text("Save") >> span', "has-text"],
  ['div >> role=button[name="Save"]', "name"],
  ['div >> internal:has-not-text="Save"', "internal:has-not-text"],
];

// =============================================================================================
describe("binding check — a text test on a subject the rule declares absent does not load (ADR-0094:D95 / ADR-0094:D36)", () => {
  test("negative control (passes today and after): the same contract and binding with a hook-only locator have no contract-scoped refusal", () => {
    expect(contractScoped(onAbsent('[data-subject="ghost"]'))).toEqual([]);
  });

  test("each form on ADR-0094:D95's list, on an absent subject: one contract-scoped refusal naming the subject and the test", () => {
    for (const [locator, token] of TEXT_TESTS) {
      expect({ locator, r: refusedOnce(onAbsent(locator), TEXT_CODE, [SUBJECT, token]) }).toEqual({ locator, r: refusedShape(TEXT_CODE, [SUBJECT, token]) });
    }
  });

  test("ADR-0094:D95's named controls: `:not(:has-text(…))`, a plain `:text-is()` and `role=…[name=…]` on an absent subject each refuse, with the subject named", () => {
    for (const locator of ['div:not(:has-text("conv"))', 'button:text-is("conv")', 'role=button[name="conv"]']) {
      expect({ locator, r: refusedOnce(onAbsent(locator), TEXT_CODE, [SUBJECT]) }).toEqual({ locator, r: refusedShape(TEXT_CODE, [SUBJECT]) });
    }
  });

  test("a test inside `:has()`, `:not()` or `:is()`, or on either side of `>>`, is found", () => {
    for (const [locator, token] of NESTED) {
      expect({ locator, r: refusedOnce(onAbsent(locator), TEXT_CODE, [SUBJECT, token]) }).toEqual({ locator, r: refusedShape(TEXT_CODE, [SUBJECT, token]) });
    }
  });

  test("master's pre-restatement sample-pages `indicator-dots` (`button:text-is(\"conv\"), button:text-is(\"doc\")`) on an absent subject does not load", () => {
    const rs = refusalsOf(sourceOf([absentRule("indicator-dots", "indicator-absent-on-desktop")]), bindingOf([{ semantic_id: "indicator-dots", locator: 'button:text-is("conv"), button:text-is("doc")' }]));
    expect(refusedOnce(rs, TEXT_CODE, ["indicator-dots", "text-is", "indicator-absent-on-desktop"])).toEqual(refusedShape(TEXT_CODE, ["indicator-dots", "text-is", "indicator-absent-on-desktop"]));
  });

  test("the refusal names the declaration: the rule that declares the subject absent", () => {
    const rs = refusalsOf(sourceOf([absentRule(SUBJECT, "ghost-gone-on-desktop")]), bindingOf([{ semantic_id: SUBJECT, locator: 'button:text-is("x")' }]));
    expect(refusedOnce(rs, TEXT_CODE, ["ghost-gone-on-desktop"])).toEqual(refusedShape(TEXT_CODE, ["ghost-gone-on-desktop"]));
  });

  test("the refusal is contract-scoped, never only rule-scoped (ADR-0094:PA-29: the binding does not load for that contract)", () => {
    const rs = onAbsent('button:text-is("x")');
    expect(rs.some((r) => r.scope === RefusalScope.Contract && r.code === TEXT_CODE)).toBe(true);
  });
});

// =============================================================================================
describe("binding check — the three ways a subject is declared absent (ADR-0094:D95)", () => {
  const locator = 'button:has-text("Save")';

  test("the binding's expected_cardinality `absent`, with no rule naming the subject: refused, naming the subject and the binding declaration", () => {
    const rs = refusalsOf(sourceOf([]), bindingOf([{ semantic_id: SUBJECT, locator, expected_cardinality: absentCard }]));
    const r = refusedOnce(rs, TEXT_CODE, [SUBJECT, "has-text"]);
    expect(r).toEqual(refusedShape(TEXT_CODE, [SUBJECT, "has-text"]));
    expect(contractScoped(rs)[0]?.message ?? "").toMatch(/binding|expected_cardinality/);
  });

  test("a presence-transition rule expecting 0 before: refused, naming the subject and that rule", () => {
    const rs = refusalsOf(sourceOf([presenceRule(SUBJECT, 0, 1, "ghost-appears")]), bindingOf([{ semantic_id: SUBJECT, locator }]));
    expect(refusedOnce(rs, TEXT_CODE, [SUBJECT, "has-text", "ghost-appears"])).toEqual(refusedShape(TEXT_CODE, [SUBJECT, "has-text", "ghost-appears"]));
  });

  test("a presence-transition rule expecting 0 after: refused, naming the subject and that rule", () => {
    const rs = refusalsOf(sourceOf([presenceRule(SUBJECT, 1, 0, "ghost-leaves")]), bindingOf([{ semantic_id: SUBJECT, locator }]));
    expect(refusedOnce(rs, TEXT_CODE, [SUBJECT, "has-text", "ghost-leaves"])).toEqual(refusedShape(TEXT_CODE, [SUBJECT, "has-text", "ghost-leaves"]));
  });

  test("negative control (passes today and after): a presence-transition 1 → 2 and a binding `one` are not absent declarations — the same locator loads", () => {
    expect(contractScoped(refusalsOf(sourceOf([presenceRule(SUBJECT, 1, 2)]), bindingOf([{ semantic_id: SUBJECT, locator }])))).toEqual([]);
  });

  test("one refusal per offending subject: two tests on one subject declared absent three ways give ONE refusal; a second offending subject adds one", () => {
    const twice = 'div:has-text("a"):not(:text-is("b"))';
    const rs = refusalsOf(
      sourceOf([absentRule(SUBJECT), presenceRule(SUBJECT, 1, 0)]),
      bindingOf([{ semantic_id: SUBJECT, locator: twice, expected_cardinality: absentCard }]),
    );
    expect(contractScoped(rs).filter((r) => r.code === TEXT_CODE)).toHaveLength(1);
    const two = refusalsOf(
      sourceOf([absentRule(SUBJECT), absentRule("phantom")]),
      bindingOf([
        { semantic_id: SUBJECT, locator: twice },
        { semantic_id: "phantom", locator: "text=Gone" },
      ]),
    );
    const cs = contractScoped(two).filter((r) => r.code === TEXT_CODE);
    expect({ count: cs.length, ghost: cs.filter((r) => r.message.includes(SUBJECT)).length, phantom: cs.filter((r) => r.message.includes("phantom")).length }).toEqual({ count: 2, ghost: 1, phantom: 1 });
  });
});

// =============================================================================================
describe("binding check — what loads (ADR-0094:D95 negative controls)", () => {
  test("negative control (passes today and after): every text test on a PRESENT subject loads (a present subject may keep any text test)", () => {
    for (const [locator] of [...TEXT_TESTS, ...NESTED]) {
      expect({ locator, refusals: contractScoped(onPresent(locator)) }).toEqual({ locator, refusals: [] });
    }
  });

  test("negative control (passes today and after): a test-shaped string inside a quoted attribute value is not a test: each loads on an absent subject", () => {
    for (const locator of [
      '[data-x="has-text("]',
      '[data-design-subject=":text-is(a)"]',
      "[data-x='text=Save']",
      '[data-x="role=button[name=x]"]',
      '[data-x="xpath=//a"]',
      '[data-x="[aria-label=Close]"]',
      '[data-x="a\\":has-text(b)"]',
      "[data-x='it\\'s :text(x)']",
    ]) {
      expect({ locator, refusals: contractScoped(onAbsent(locator)) }).toEqual({ locator, refusals: [] });
    }
  });

  test("negative control (passes today and after): locators that hold no test load on an absent subject: `role=` without a name, the restated dots, hooks, classes and look-alike attribute names", () => {
    for (const locator of [
      "role=button",
      '[data-design-subject="page-indicator"] > button',
      'button[data-design-key="k1"]',
      '[data-design-subject="gutter-band"]',
      "div.stage-pager.z-20 .cm-content",
      'button[aria-current="page"]',
      '[data-value="1"]',
      '[data-title="x"]',
      "div.title > span.alt",
      'div:has(> [data-design-subject="page-indicator"]) >> nth=0',
    ]) {
      expect({ locator, refusals: contractScoped(onAbsent(locator)) }).toEqual({ locator, refusals: [] });
    }
  });

  test("an unterminated quote in a locator on an absent subject fails closed: refused, saying it could not be read", () => {
    const rs = onAbsent('[data-x="abc');
    const cs = contractScoped(rs);
    expect({ count: cs.length, code: cs[0]?.code, subject: cs[0]?.message.includes(SUBJECT) }).toEqual({ count: 1, code: TEXT_CODE, subject: true });
    expect(cs[0]?.message ?? "").toMatch(/could not be read|cannot be read|unreadable|unterminated/i);
  });
});

// =============================================================================================
describe("binding check — a judgment attribute in a locator does not load (ADR-0094:D99 / ADR-0094:D36)", () => {
  const SURFACE = "surface-overflowing";
  const marked = '[data-design-subject="mermaid-figure-surface"][data-design-overflow="true"]';
  const withSubject = (locator: string, overrides: Raw = {}) => refusalsOf(sourceOf([presentRule(SURFACE)]), bindingOf([{ semantic_id: SURFACE, locator }], overrides));

  test("a present subject's locator with `[data-design-overflow=\"true\"]`: one contract-scoped refusal naming the subject and the attribute", () => {
    expect(refusedOnce(withSubject(marked), ATTR_CODE, [SURFACE, "data-design-overflow"])).toEqual(refusedShape(ATTR_CODE, [SURFACE, "data-design-overflow"]));
  });

  test("anywhere in the locator: bare, inside `:has()`, `:not()` or `:is()`, and on either side of `>>`", () => {
    for (const locator of [
      "[data-design-overflow]",
      'div:has([data-design-overflow="true"])',
      'div:not([data-design-overflow="false"])',
      'div:is(span, [data-design-overflow="true"])',
      'main >> [data-design-overflow="true"]',
      '[data-design-overflow="true"] >> svg',
      '.cm-line[data-mermaid-fence="1"][data-design-overflow="true"]:has-text("Render worker that paints")',
    ]) {
      expect({ locator, r: refusedOnce(withSubject(locator), ATTR_CODE, [SURFACE, "data-design-overflow"]) }).toEqual({ locator, r: refusedShape(ATTR_CODE, [SURFACE, "data-design-overflow"]) });
    }
  });

  test("the native-control inventory's `scope_locator` naming the attribute: refused, naming the attribute and the scope locator", () => {
    const rs = withSubject('[data-design-subject="mermaid-figure-surface"]', { native_control_inventory: { scope_locator: 'main [data-design-overflow="true"]' } });
    const cs = contractScoped(rs).filter((r) => r.code === ATTR_CODE);
    expect({ count: cs.length, attribute: cs[0]?.message.includes("data-design-overflow") ?? false }).toEqual({ count: 1, attribute: true });
    expect(cs[0]?.message ?? "").toMatch(/scope_locator|native_control_inventory/);
  });

  test("negative control (passes today and after): the same locator without the attribute loads, and so does `data-design-subject` alone", () => {
    expect(contractScoped(withSubject('[data-design-subject="mermaid-figure-surface"]'))).toEqual([]);
    expect(contractScoped(withSubject("[data-design-subject]"))).toEqual([]);
  });

  test("negative control (passes today and after): every other `data-design-*` attribute in a locator loads — a closed list, not a prefix ban or an allow-list", () => {
    for (const locator of ['[data-design-scroll="mid"]', '[data-design-key="k1"]', '[data-design-newhook="x"]', '[data-design-overflowing="true"]']) {
      expect({ locator, refusals: contractScoped(withSubject(locator)) }).toEqual({ locator, refusals: [] });
    }
  });

  test("negative control (passes today and after): a setup confirmation and an attribute-transition rule on `data-design-scroll` or `data-design-overflow` are not locators and are not read", () => {
    const base = controlsBinding();
    for (const attribute of ["data-design-scroll", "data-design-overflow"]) {
      const confirmed = plain<Binding>({ ...base, states: base.states.map((s, i) => (i === 1 ? { ...s, confirmation: { subject: "body", attribute, equals: "true" } } : s)) });
      expect({ attribute, refusals: contractScoped(refusalsOf(sourceOf([attributeRule(attribute)]), confirmed)) }).toEqual({ attribute, refusals: [] });
    }
  });
});

// =============================================================================================
describe("binding check — a contract-scoped refusal blocks the run before any row (ADR-0094:D95 / ADR-0094:D99 / ADR-0094:G11)", () => {
  const prepare = (assertion: string, binding: Binding) => prepareFixture({
    dvl: `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
@state default {
  @rule check C5 [mobile measure] { ${assertion} }
}`,
    profile: profileV1(), binding, obligations: OBLIGATIONS,
  });

  test("a text test on an absent subject: prepareRun is a blocking diagnostic naming the subject; the hook-only locator prepares", () => {
    const bad = prepare("ghost { count: 0; }", bindingOf([{ semantic_id: SUBJECT, locator: 'div:not(:has-text("conv"))' }]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.message).toContain(SUBJECT);
    expect(prepare("ghost { count: 0; }", bindingOf([{ semantic_id: SUBJECT, locator: '[data-subject="ghost"]' }])).ok).toBe(true);
  });

  test("a judgment attribute: prepareRun is a blocking diagnostic naming the attribute", () => {
    const bad = prepare("surface { height: >= 1px; }", bindingOf([{ semantic_id: "surface", locator: '[data-design-overflow="true"]' }]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.message).toContain("data-design-overflow");
  });
});

// =============================================================================================
// NOTE test_writer (SIS-1819 review round): two fail-open paths. ADR-0094:D99 reads "anywhere in the locator ... with
// quoted string contents ignored when the locator is read"; a locator whose quote never closes cannot be read, so the
// judgment check must refuse it as the text-test check does (the existing unterminated-quote control above), not read
// it as "no attribute". ADR-0094:D95 declares a subject absent when "a `presence-transition` rule names it and expects
// a count of zero"; a text form (closed-outline, `subjects: []`) that also names the subject as a part must not mask
// that declaration (the form's own subjects count one). These pass on the branch head they were written against: a
// transition names its subject in `rule.subjects`, so no constructible contract separates the two; they stay as the
// regression guard for the ruled behavior.
describe("binding check — an unreadable locator fails the judgment check closed (ADR-0094:D99 / ADR-0094:PA-31)", () => {
  const SURFACE = "surface-overflowing";
  const withSubject = (locator: string, overrides: Raw = {}) => refusalsOf(sourceOf([presentRule(SURFACE)]), bindingOf([{ semantic_id: SURFACE, locator }], overrides));
  const UNREADABLE_CODES = [ATTR_CODE, TEXT_CODE];

  test("a present subject's locator `.x[data-design-overflow=\"true]` (the quote never closes): a contract-scoped refusal naming the subject", () => {
    const cs = contractScoped(withSubject('.x[data-design-overflow="true]'));
    const hit = cs.find((r) => UNREADABLE_CODES.includes(r.code) && r.message.includes(SURFACE));
    expect({ refused: hit !== undefined, code: hit === undefined ? undefined : UNREADABLE_CODES.includes(hit.code) }).toEqual({ refused: true, code: true });
    expect(hit?.message ?? "").toMatch(/could not be read|cannot be read|unreadable|unterminated|data-design-overflow/i);
  });

  test("a `scope_locator` whose quote never closes around the attribute: a contract-scoped refusal", () => {
    const cs = contractScoped(withSubject('[data-design-subject="mermaid-figure-surface"]', { native_control_inventory: { scope_locator: "main [data-design-overflow='true]" } }));
    expect(cs.some((r) => UNREADABLE_CODES.includes(r.code))).toBe(true);
  });

  test("negative control (passes today and after): the same subject with a well-formed locator without the attribute loads", () => {
    expect(contractScoped(withSubject('.x[data-x="true"]'))).toEqual([]);
  });
});

// =============================================================================================
describe("binding check — a presence-transition's absence reaches a subject a text form names (ADR-0094:D95)", () => {
  const ROW = "ghost-row";
  const locator = 'button:has-text("Save")';
  // A closed outline of ROW whose one part is SUBJECT (text-form rules carry `subjects: []`; the form names its subjects).
  const outlineNaming = () => outlineRule({ of: ROW, parts: [partOf(SUBJECT, someText())] }, { rule_id: "ghost-row-outline", source_obligation_id: "DSB-9200:C18" });
  // The form is listed before the transition, so an order-dependent reader that lets the form's `one` win is caught.
  const withForm = (before: number, after: number, rule_id: string) =>
    refusalsOf(sourceOf([outlineNaming() as ClaimSpec, presenceRule(SUBJECT, before, after, rule_id)]), bindingOf([{ semantic_id: ROW, locator: '[data-subject="ghost-row"]' }, { semantic_id: SUBJECT, locator }]));
  const textRefusals = (rs: readonly LoadRefusal[]) => contractScoped(rs).filter((r) => r.code === TEXT_CODE);

  test("a presence-transition expecting 0 before, and a closed outline naming the subject as a part: refused, naming the subject and the transition", () => {
    const cs = textRefusals(withForm(0, 1, "ghost-appears"));
    expect({ count: cs.length, subject: cs[0]?.message.includes(SUBJECT) ?? false, declaration: cs[0]?.message.includes("ghost-appears") ?? false }).toEqual({ count: 1, subject: true, declaration: true });
  });

  test("a presence-transition expecting 0 after, and a closed outline naming the subject as a part: refused, naming the subject and the transition", () => {
    const cs = textRefusals(withForm(1, 0, "ghost-leaves"));
    expect({ count: cs.length, subject: cs[0]?.message.includes(SUBJECT) ?? false, declaration: cs[0]?.message.includes("ghost-leaves") ?? false }).toEqual({ count: 1, subject: true, declaration: true });
  });

  test("negative control (passes today and after): a presence-transition 1 → 2 beside the same outline is no absent declaration — no text-test refusal", () => {
    expect(textRefusals(withForm(1, 2, "ghost-grows"))).toEqual([]);
  });
});

// =============================================================================================
// NOTE test_writer (SIS-1819 review cycle 1, i-zqvr): ADR-0094:D99 refuses a judgment attribute "anywhere in the
// locator", and D95 counts a CSS attribute selector on aria-label/title/alt/placeholder/value as a text test. Two
// spellings escape a reader that only matches the lowercase CSS `[name` form: an XPath predicate (`@data-design-overflow`,
// inside `xpath=` or a bare `//` locator) and an upper-case CSS attribute name (HTML attribute names are matched
// case-insensitively by the browser, so `[DATA-DESIGN-OVERFLOW]` selects the same elements). The diagnostics are matched
// case-insensitively on the attribute because the reader may echo the spelling it found.
describe("binding check — XPath and upper-case spellings of a listed attribute (ADR-0094:D99 / ADR-0094:D95 / review i-zqvr)", () => {
  const SURFACE = "surface-overflowing";
  const withSubject = (locator: string) => refusalsOf(sourceOf([presentRule(SURFACE)]), bindingOf([{ semantic_id: SURFACE, locator }]));
  const shapeOf = (rs: readonly LoadRefusal[], code: string, subject: string, attribute: RegExp) => {
    const cs = contractScoped(rs).filter((r) => r.code === code);
    return { count: cs.length, subject: cs[0]?.message.includes(subject) ?? false, attribute: attribute.test(cs[0]?.message ?? "") };
  };

  for (const locator of ['xpath=//div[@data-design-overflow="true"]', "//div[@data-design-overflow]", '[DATA-DESIGN-OVERFLOW="true"]']) {
    test(`a present subject located by \`${locator}\`: one contract-scoped binding:judgment-attribute refusal naming the subject and the attribute`, () => {
      expect(shapeOf(withSubject(locator), ATTR_CODE, SURFACE, /data-design-overflow/i)).toEqual({ count: 1, subject: true, attribute: true });
    });
  }

  test("an absent subject located by `[ARIA-LABEL=\"conv\"]` (upper-case attribute name): one contract-scoped binding:text-test-on-absent refusal naming the subject and aria-label", () => {
    expect(shapeOf(onAbsent('[ARIA-LABEL="conv"]'), TEXT_CODE, SUBJECT, /aria-label/i)).toEqual({ count: 1, subject: true, attribute: true });
  });

  test("an absent subject located by `xpath=//button[@aria-label=\"conv\"]`: one contract-scoped binding:text-test-on-absent refusal naming the subject", () => {
    expect(shapeOf(onAbsent('xpath=//button[@aria-label="conv"]'), TEXT_CODE, SUBJECT, /xpath|aria-label/i)).toEqual({ count: 1, subject: true, attribute: true });
  });

  test("negative control (passes today and after): `[data-design-overflowing=\"x\"]` and `[data-design-subject=\"a\"]` load on a present subject", () => {
    for (const locator of ['[data-design-overflowing="x"]', '[data-design-subject="a"]']) {
      expect({ locator, refusals: contractScoped(withSubject(locator)) }).toEqual({ locator, refusals: [] });
    }
  });
});

// =============================================================================================
// NOTE test_writer (SIS-1819 review cycle 1, i-8gtz): an unquoted `text=`, `internal:text=` or `internal:label=` engine
// body is opaque to CSS — Playwright reads everything after `=` as the text, so an apostrophe there ("Don't save") opens
// no quote. A reader that tokenizes the body as CSS sees an unterminated `'` and either refuses a PRESENT subject as
// unreadable (D95: "a present subject may keep any text test") or refuses an absent one for the wrong reason (it is a
// text test, D95's `text=` engine, not an unreadable locator). An apostrophe inside a double-quoted argument is quoted
// content and is likewise no quote of its own.
describe("binding check — an apostrophe inside an opaque text-engine body or a double-quoted argument (ADR-0094:D95 / review i-8gtz)", () => {
  const UNREADABLE = /could not be read|cannot be read|unreadable|unterminated/i;

  for (const locator of ["text=Don't save", "internal:text=Don't save", "internal:label=Don't save"]) {
    test(`on a PRESENT subject, the unquoted engine body \`${locator}\` loads (no contract-scoped refusal of any code)`, () => {
      expect({ locator, refusals: contractScoped(onPresent(locator)) }).toEqual({ locator, refusals: [] });
    });
  }

  test("on a PRESENT subject, `button:has-text(\"Don't save\")` (an apostrophe inside double quotes) loads (no contract-scoped refusal of any code)", () => {
    const locator = 'button:has-text("Don\'t save")';
    expect({ locator, refusals: contractScoped(onPresent(locator)) }).toEqual({ locator, refusals: [] });
  });

  test("on an ABSENT subject, `text=Don't save` is refused as a text test naming the subject and `text=` — not as a locator that could not be read", () => {
    const cs = contractScoped(onAbsent("text=Don't save"));
    expect({ count: cs.length, code: cs[0]?.code, subject: cs[0]?.message.includes(SUBJECT) ?? false, test: cs[0]?.message.includes("text=") ?? false }).toEqual({
      count: 1,
      code: TEXT_CODE,
      subject: true,
      test: true,
    });
    expect(cs[0]?.message ?? "").not.toMatch(UNREADABLE);
  });
});
