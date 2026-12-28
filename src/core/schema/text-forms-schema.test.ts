import { compileFixture } from "../test-binding";
// proves ADR-0094:D27 (every master contract, binding and obligation list decodes unchanged: a new member is optional
//        with no default, so a legacy value gains no key) / ADR-0094:D62 (a new form enters as optional schema members)
//        / ADR-0094:D84–D86 (`outline`, `equality` and `aria_outline` decode as OPEN records, whatever they hold, because
//        their refusals are per rule) / ADR-0094:D92 (an obligation row's optional `reading`) / ADR-0094:D88 /
//        ADR-0094:D97 / ADR-0094:D100 (the collector's new optional facts) · plan-0652 U1 / KTD2 / KTD3
// Plausible violators: a schema `default` on a new member (a decoded legacy value gains a key, and every stored
// rule_sha256 moves); a typed `outline` struct (one malformed part fails the contract's decode and blocks every row);
// `reading` required; the new element facts required (every older snapshot stops decoding).
import { describe, expect, test } from "bun:test";
import { decodeObligationList } from "./obligations-schema";
import { decodeSnapshot } from "./snapshot-schema";
import { SAMPLE_REV, element, headerOutline, obligationsFor, profileV1, textBinding, textObligations, snapshot, subject, style } from "../test-support";

const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe("DVL text-form operands", () => {
  const inputs = {
    profile: profileV1(), binding: textBinding(),
    obligations: textObligations({ "T:C1": 'It says "Read" and "L1–400".' }),
  };
  const header = `@dvl 2;
@contract calibration-controls 1 {
  source: T ${SAMPLE_REV};
  profile: test-profile 1;
}
`;
  const assertion = (operator: string, properties: string) => {
    const result = compileFixture(header + `@state default {
  @rule text C1 [mobile measure visible-text] { @${operator} { ${properties} } }
}`, inputs);
    if (!result.ok) throw Error(result.error);
    return result.value;
  };

  // Schema tests also inject malformed IR operands deliberately. Native
  // text declarations validate their structure before the schema sees it.
  function literal(member: string, value: unknown) {
    const op = member === "outline" ? "closed-outline" : member === "aria_outline" ? "accessibility-outline" : "region-equality";
    const result = compileFixture(header + `@rule text {
      verify: measure;
      capability: visible-text;
      cite: C1;
      fixture: "faithful";
      in: "default";
      where: "mobile";
      @operator ${op}@1 { ${member.replaceAll("_", "-")}: ${JSON.stringify(value)}; }
    }`, inputs);
    if (!result.ok) throw Error(result.error);
    return result.value;
  }

  const panel = { of: "panel", nodes: [{ role: "region", children: [{ text: { mode: "some text" } }] }] };
  const forms = [
    ["outline", "outline", headerOutline(), 'of: header; exact: verb "Read"; some-text: path; exact: range "L1–400";'],
    ["region", "equality", { of: "summary", is: ["header", "note"] }, "of: summary; is: header, note;"],
    ["accessibility", "aria_outline", panel, "of: panel; match: subset; region { text: some-text; }"],
  ] as const;
  for (const [operator, member, operand, properties] of forms) {
    test(`${operator} retains the exact operand`, () => {
      expect(assertion(operator, properties).claims[0]?.expected[member]).toEqual(operand);
      expect(literal(member, operand).claims[0]?.expected[member]).toEqual(operand);
    });
  }

  test("the DVL default selects the existing exact operand without changing raw operands", () => {
    const exact = { ...panel, exact: true };
    expect(assertion("accessibility", "of: panel; region { text: some-text; }").claims[0]?.expected.aria_outline).toEqual(exact);
    expect(literal("aria_outline", exact).claims[0]?.expected.aria_outline).toEqual(exact);
  });

  test("malformed outlines remain attributable to their own claim", () => {
    for (const outline of [{ of: "header", parts: "verb" }, { of: 3, parts: [{ bogus: true }] }, {}]) {
      const p = literal("outline", outline);
      expect(p.claims[0]?.expected.outline).toEqual(outline);
      expect(p.refusals).toContainEqual(expect.objectContaining({ rule_id: "text" }));
    }
  });

  test("other operators gain no text operands", () => {
    const result = compileFixture(header + "@state default { @rule height C1 { control { height: >= 44px; } } }", inputs);
    if (!result.ok) throw Error(result.error);
    for (const [, member] of forms) expect(result.value.claims[0]?.expected).not.toHaveProperty(member);
  });
});

describe("schema — an obligation row's `reading` (ADR-0094:D92)", () => {
  test("ADR-0094:D92: a row with `reading` decodes deep-equal", () => {
    const list = obligationsFor(["T:C1"]);
    const input = plain({ ...list, obligations: list.obligations.map((o) => ({ ...o, reading: 'It says "Read".' })) });
    const res = decodeObligationList(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(input as never);
  });

  test("ADR-0094:D92 / ADR-0094:D27: a row without it decodes unchanged (no `reading` key appears)", () => {
    const input = plain(obligationsFor(["T:C1"]));
    const res = decodeObligationList(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(Object.keys(res.value.obligations[0]!)).not.toContain("reading");
  });

  test("ADR-0094:D92: a `reading` that is not a string does not decode", () => {
    const list = obligationsFor(["T:C1"]);
    expect(decodeObligationList(plain({ ...list, obligations: list.obligations.map((o) => ({ ...o, reading: 3 })) })).ok).toBe(false);
  });
});

describe("schema — the collector's new optional facts (ADR-0094:D88 / ADR-0094:D97 / ADR-0094:D100 / plan-0652 KTD4)", () => {
  const withFacts = () =>
    plain(
      snapshot({
        subjects: [
          subject("panel", [
            {
              ...element({ computed_style: { ...style(), mask_image: "linear-gradient(to right, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))" } as never }),
              aria_snapshot: '- region "Tool call"',
              aria_snapshot_truncated: false,
              document_order: 4,
              scroll_left_px: 560,
              mask_geometry: { mask_size: "auto", mask_repeat: "repeat", mask_position: "0% 0%", mask_origin: "border-box", mask_clip: "border-box", mask_composite: "add", mask_mode: "match-source" },
            } as never,
          ]),
        ],
      }),
    );

  test("ADR-0094:D88 / ADR-0094:D97 / ADR-0094:D100: an element with aria_snapshot, document_order, mask_image, mask_geometry and scroll_left_px decodes deep-equal", () => {
    const input = withFacts();
    const res = decodeSnapshot(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(input as never);
  });

  test("ADR-0094:D27 negative control: a legacy snapshot decodes to itself with none of the new keys", () => {
    const input = plain(snapshot());
    const res = decodeSnapshot(input);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual(input as never);
      const keys = res.value.subjects.flatMap((s) => s.elements.flatMap((e) => Object.keys(e)));
      for (const k of ["aria_snapshot", "aria_snapshot_truncated", "document_order", "scroll_left_px", "mask_geometry"]) expect(keys).not.toContain(k);
    }
  });

  test("ADR-0094:D88: a non-boolean aria_snapshot_truncated, a negative document_order and a string scroll_left_px do not decode", () => {
    const bad = (patch: Record<string, unknown>) => {
      const input = withFacts() as unknown as { subjects: { elements: Record<string, unknown>[] }[] };
      Object.assign(input.subjects[0]!.elements[0]!, patch);
      return decodeSnapshot(input).ok;
    };
    expect(bad({})).toBe(true);
    expect(bad({ aria_snapshot_truncated: "no" })).toBe(false);
    expect(bad({ document_order: -1 })).toBe(false);
    expect(bad({ scroll_left_px: "560" })).toBe(false);
  });
});
