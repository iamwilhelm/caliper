// proves ADR-0094:D102 (the binding check reads a locator in a closed grammar: segments across `>>`, each plain CSS —
//        with `:has()`, `:not()`, `:is()` and D95's pseudo-classes — `css=<CSS>`, `nth=<integer>`, or a D95-listed engine
//        written exactly with no space around `=`; any other segment, a backslash outside a quoted string, a `|` inside an
//        attribute selector, and, for the judgment-attribute check, any XPath segment make the locator unreadable; an
//        unreadable locator does not load for the contract, one diagnostic per subject naming the subject and the form;
//        one refusing case per spelling the PR #1131 review found and a loading control for each healthy master locator
//        form) / ADR-0094:D95 (text tests on a subject declared absent do not load; a present subject keeps any text test)
//        / ADR-0094:D99 (a locator naming `data-design-overflow` does not load) · review findings i-lnbg, i-jz3j, i-w1j0,
//        i-zqvr, i-8gtz (SIS-1819 PR #1131 cycles 1–2)
// Plausible violators: decoding one more spelling into an open reader (the next nested `internal:*=` body, CSS escape
// or namespace prefix loads past D95/D99); treating an unknown engine or a quoted-string segment as "no test"; reading
// the `internal:has="…"` body as opaque text; tolerating spaces around `=` or a `*` capture prefix; reading only XPath
// that starts with `/`; an over-tight grammar that refuses a shipped binding locator (the loading control).
//
// NOTE test_writer (SIS-1819 recurrence, one case per edge): every assertion goes through `loadRefusals`, the one load
// hook. A refused case accepts either contract-scoped code (`binding:text-test-on-absent` or
// `binding:judgment-attribute`): D102 says an unreadable locator does not load "as D95 and D99 refuse", and the codes
// for an unreadable locator are those two (the unterminated-quote controls in locator-tests.test.ts). What every refused
// case requires is a contract-scoped refusal whose message names the subject. The loading control that reads every
// `locator` and `scope_locator` from shipped DVL bindings lives in the consumer’s shipped-locators.test.ts.
import { describe, expect, test } from "bun:test";
import { CardinalityKind, ObservationCapability, OperatorId, OperatorVersion, VerifierKind } from "../enums";
import type { Binding } from "../schema/binding-schema";
import type { ClaimSpec, Source } from "../dvl/operands";
import { answerTextRule, applicabilityMobile, controlHeightRule, controlsBinding, declarationsOf, SAMPLE_REV, obligationsFor } from "../test-support";
import { loadRefusals, RefusalScope, type LoadRefusal } from "./load-refusals";

type Raw = Record<string, unknown>;
const plain = <T>(v: unknown) => JSON.parse(JSON.stringify(v)) as T;
const OBLIGATIONS = obligationsFor(["DSB-9200:C5", "DSB-9200:C18", "DSB-9200:C14"]);
const TEXT_CODE = "binding:text-test-on-absent";
const ATTR_CODE = "binding:judgment-attribute";
const REFUSAL_CODES = [TEXT_CODE, ATTR_CODE];
const SUBJECT = "ghost";

const one = { kind: CardinalityKind.One } as const;
const absentRule = (subject: string): ClaimSpec => ({
  rule_id: `${subject}-absent`,
  source_obligation_id: "DSB-9200:C5",
  source_revision: SAMPLE_REV,
  operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 },
  applicability: applicabilityMobile(),
  subjects: [{ semantic_id: subject, cardinality: { kind: CardinalityKind.Absent } }],
  expected: { measurement: "resolved_count", unit: "count", tolerance: 0, max: 0 },
  capability_required: ObservationCapability.Presence,
  verifier_kind: VerifierKind.Measure,
});
const presentRule = (subject: string): ClaimSpec => ({
  ...absentRule(subject),
  rule_id: `${subject}-present`,
  subjects: [{ semantic_id: subject, cardinality: one }],
  expected: { measurement: "resolved_count", unit: "count", tolerance: 0, min: 1, max: 1 },
});

const sourceOf = (extra: readonly ClaimSpec[]): Source => ({ declarations: declarationsOf(controlHeightRule(), answerTextRule(), ...extra) });
const bindingOf = (locator: string, overrides: Raw = {}) => {
  const base = controlsBinding();
  return plain<Binding>({ ...base, subjects: [...base.subjects, { semantic_id: SUBJECT, locator, expected_cardinality: one }], ...overrides });
};
const contractScoped = (rs: readonly LoadRefusal[]) => rs.filter((r) => r.scope === RefusalScope.Contract);
const onAbsent = (locator: string) => contractScoped(loadRefusals(sourceOf([absentRule(SUBJECT)]), OBLIGATIONS, bindingOf(locator)));
const onPresent = (locator: string) => contractScoped(loadRefusals(sourceOf([presentRule(SUBJECT)]), OBLIGATIONS, bindingOf(locator)));

/** A contract-scoped refusal of either binding-check code, naming the subject. */
const refusalOf = (cs: readonly LoadRefusal[]) => {
  const hit = cs.find((r) => REFUSAL_CODES.includes(r.code) && r.message.includes(SUBJECT));
  return { refused: hit !== undefined, perSubject: cs.filter((r) => REFUSAL_CODES.includes(r.code) && r.message.includes(SUBJECT)).length };
};
const REFUSED = { refused: true, perSubject: 1 };

const refusedCase = (label: string, locator: string, where: "absent" | "present") =>
  test(`${label}: \`${locator}\` on ${where === "absent" ? "an ABSENT" : "a PRESENT"} subject does not load (one contract-scoped refusal naming the subject)`, () => {
    expect({ locator, r: refusalOf(where === "absent" ? onAbsent(locator) : onPresent(locator)) }).toEqual({ locator, r: REFUSED });
  });

// =============================================================================================
describe("locator grammar — nested `internal:*=` bodies are unreadable or seen through (ADR-0094:D102 / review i-lnbg)", () => {
  refusedCase("i-lnbg", 'div >> internal:has="text=Save"', "absent");
  refusedCase("i-lnbg", 'div >> internal:has="[data-design-overflow]"', "present");
  for (const engine of ["internal:has-not", "internal:and", "internal:or", "internal:chain"]) {
    refusedCase("i-lnbg", `div >> ${engine}="text=Save"`, "absent");
    refusedCase("i-lnbg", `div >> ${engine}="[data-design-overflow]"`, "present");
  }
});

// =============================================================================================
describe("locator grammar — XPath axes, CSS escapes and namespace prefixes (ADR-0094:D102 / review i-jz3j)", () => {
  refusedCase("i-jz3j", 'xpath=//div[attribute::data-design-overflow="true"]', "present");
  refusedCase("i-jz3j", '[data-design-\\6f verflow="true"]', "present");
  refusedCase("i-jz3j", '[|data-design-overflow="true"]', "present");
  refusedCase("i-jz3j", '[|aria-label="Save"]', "absent");
});

// =============================================================================================
describe("locator grammar — segments outside the grammar on an absent subject (ADR-0094:D102 / review i-w1j0)", () => {
  refusedCase("i-w1j0 (a quoted-string segment, the text engine)", '"Save"', "absent");
  refusedCase("i-w1j0 (spaces around `=`)", "text = Save", "absent");
  refusedCase("i-w1j0 (a `*` capture prefix)", "*text=Save", "absent");
  refusedCase("i-w1j0 (XPath starting with `(//`)", "(//button)[1]", "absent");
  refusedCase("i-w1j0 (XPath starting with `..`)", "../button", "absent");
});

// =============================================================================================
describe("locator grammar — cycle-1 spellings kept as guards (ADR-0094:D99 / ADR-0094:D102 / review i-zqvr)", () => {
  refusedCase("i-zqvr", 'xpath=//div[@data-design-overflow="true"]', "present");
  refusedCase("i-zqvr", "//div[@data-design-overflow]", "present");
  refusedCase("i-zqvr", '[DATA-DESIGN-OVERFLOW="true"]', "present");
  refusedCase("i-zqvr", '[ARIA-LABEL="conv"]', "absent");
});

// =============================================================================================
describe("locator grammar — an apostrophe in an opaque text-engine body (ADR-0094:D95 / ADR-0094:D102 / review i-8gtz)", () => {
  for (const locator of ["text=Don't save", "internal:text=Don't save", "internal:label=Don't save"]) {
    test(`loading control: \`${locator}\` on a PRESENT subject loads (no contract-scoped refusal)`, () => {
      expect({ locator, refusals: onPresent(locator) }).toEqual({ locator, refusals: [] });
    });
  }
  test("`text=Don't save` on an ABSENT subject is refused as a text test (binding:text-test-on-absent naming the subject and `text=`), not as unreadable", () => {
    const cs = onAbsent("text=Don't save");
    expect({ count: cs.length, code: cs[0]?.code, subject: cs[0]?.message.includes(SUBJECT) ?? false, test: cs[0]?.message.includes("text=") ?? false }).toEqual({
      count: 1,
      code: TEXT_CODE,
      subject: true,
      test: true,
    });
    expect(cs[0]?.message ?? "").not.toMatch(/could not be read|cannot be read|unreadable|unterminated/i);
  });
});

// =============================================================================================
describe("locator grammar — a backslash outside quotes and a `|` inside an attribute selector (ADR-0094:D102)", () => {
  for (const locator of ["div\\:x", '[ns|attr="x"]']) {
    test(`\`${locator}\` on a PRESENT subject does not load, and the diagnostic says the locator could not be read`, () => {
      const cs = onPresent(locator);
      expect({ locator, r: refusalOf(cs) }).toEqual({ locator, r: REFUSED });
      const hit = cs.find((r) => REFUSAL_CODES.includes(r.code) && r.message.includes(SUBJECT));
      expect(hit?.message ?? "").toMatch(/could not be read|cannot be read|unreadable/i);
    });
  }
});

// =============================================================================================
// NOTE test_writer (polecat-issue-2 fix 1): D102's last sentence. An unquoted text-engine body that holds a quote is
// read opaque by the check, but Playwright splits every engine except `text=` quote-aware across `>>`. When the two
// splits disagree, the opaque reading can hide a whole segment (the trigger hides `[data-design-overflow]` inside what
// the opaque reader takes for a `data-x` value), so D102 makes the locator unreadable. `internal:attr=` is left out:
// its body is a bracketed attribute selector, not a free text body.
const TRIGGER = 'internal:text=foo" >> css=[data-x=" >> [data-design-overflow] >> text="]';
const UNREADABLE = /could not be read|cannot be read|unreadable/i;
const onPresentScope = (scope_locator: string) =>
  contractScoped(loadRefusals(sourceOf([presentRule(SUBJECT)]), OBLIGATIONS, bindingOf('[data-design-subject="ghost"]', { native_control_inventory: { scope_locator } })));

describe("locator grammar — the opaque and the quote-aware split must agree (ADR-0094:D102 / polecat-issue-2 fix 1)", () => {
  const splitDisagrees = [
    TRIGGER,
    ...["internal:has-text", "internal:has-not-text", "internal:label"].map((engine) => `${engine}=foo" >> css=[data-x=" >> [data-design-overflow] >> text="]`),
  ];
  for (const locator of splitDisagrees) {
    test(`\`${locator}\` on a PRESENT subject does not load: one contract-scoped refusal naming the subject, saying the locator could not be read`, () => {
      const cs = onPresent(locator);
      expect({ locator, r: refusalOf(cs) }).toEqual({ locator, r: REFUSED });
      const hit = cs.find((r) => REFUSAL_CODES.includes(r.code) && r.message.includes(SUBJECT));
      expect(hit?.message ?? "").toMatch(UNREADABLE);
    });
  }

  test("the trigger as `native_control_inventory.scope_locator`: a contract-scoped refusal", () => {
    const cs = onPresentScope(TRIGGER);
    expect(cs.some((r) => REFUSAL_CODES.includes(r.code))).toBe(true);
  });

  test('`internal:text=a"b >> div` (the quote-aware scan never closes and a `>>` follows) on a PRESENT subject does not load, and the diagnostic says the locator could not be read', () => {
    const cs = onPresent('internal:text=a"b >> div');
    expect(refusalOf(cs)).toEqual(REFUSED);
    const hit = cs.find((r) => REFUSAL_CODES.includes(r.code) && r.message.includes(SUBJECT));
    expect(hit?.message ?? "").toMatch(UNREADABLE);
  });

  test('`internal:label=a"b >> div` as `native_control_inventory.scope_locator` (never closes, `>>` follows): a contract-scoped refusal', () => {
    expect(onPresentScope('internal:label=a"b >> div').some((r) => REFUSAL_CODES.includes(r.code))).toBe(true);
  });

  // Controls (pass today and after): no `>>` after an unclosed quote, a quote that closes so both splits agree, and
  // `text=`, which Playwright itself reads opaque, so its two splits are the same split.
  for (const locator of ["internal:text=Don't save", "internal:label=Don't save", "text=Don't save", 'text=foo" >> div', 'internal:text=a"b" >> div']) {
    test(`loading control: \`${locator}\` on a PRESENT subject loads (no contract-scoped refusal)`, () => {
      expect({ locator, refusals: onPresent(locator) }).toEqual({ locator, refusals: [] });
    });
  }
});

// =============================================================================================
// The shipped-binding walk (every `locator` and `scope_locator` on master) lives in the consumer’s shipped-locators.test.ts.
describe("locator grammar — every shipped locator form loads (ADR-0094:D102 loading control; passes today and after)", () => {
  for (const locator of ['div:has(> [data-design-subject="page-indicator"]) >> nth=0', "css=div.a", 'button:has-text("Don\'t save")']) {
    test(`loading control: \`${locator}\` on a PRESENT subject loads`, () => {
      expect({ locator, refusals: onPresent(locator) }).toEqual({ locator, refusals: [] });
    });
  }
});
