import { compileFixture } from "../test-binding";
// proves ADR-0094:D27 (a new form is an optional field or a new operator; every legacy value decodes unchanged) /
//        ADR-0094:D62 (the rule's new members are optional; `line` is a new operator id at version 1) /
//        ADR-0094:D63 (the binding subject's `key` is decoded when the binding loads) / ADR-0094:D75 + ADR-0094:D76
//        (`for_each: { subject, count }`, with a bad count refused per rule at load, not at decode) / ADR-0094:D78
//        (`expected.line` is an open record its operator parses) / ADR-0094:D81 (`key: { table, field }`) · plan-0650
//        U1 / KTD2
// Plausible violators: a schema default on `for_each` (a legacy rule gains a key); `count` typed as a positive integer
// in the decoder (one bad rule blocks the whole contract); a typed `line` struct (one malformed line blocks every row);
// a `key.field` that accepts a dotted string or a number; a snapshot schema that drops `scopes`.
import { describe, expect, test } from "bun:test";
import { OperatorId } from "../enums";
import { readInputs } from "../dvl/program";
import { decodeSnapshot } from "./snapshot-schema";
import { validateBinding } from "../validate/binding-validate";
import { SAMPLE_REV, obligationsFor, profileV1, lineOf, LINE_PARTS, MESSAGES_KEY, plainJson, scopeBinding, scopedSnapshot, threeRows } from "../test-support";

const inputs = { profile: profileV1(), binding: scopeBinding(), obligations: obligationsFor(["L:C1"]) };
const header = `@dvl 2;
@contract calibration-controls 1 {
  source: L ${SAMPLE_REV};
  profile: test-profile 1;
}
`;
const scope = (within: unknown) => compileFixture(header + `@rule name-tall {
  cite: C1;
  fixture: "faithful";
  in: "default";
  where: "mobile";
  verify: measure;
  capability: layout-box;
  within: ${JSON.stringify(within)};
  @range name { height: >= 20px; }
}`, inputs);

describe("DVL scope and line operands", () => {
  test("a scope declaration retains its subject and count", () => {
    const result = compileFixture(header + "@state default { within: row 3; @rule name-tall C1 { name { height: >= 20px; } } }", inputs);
    if (!result.ok) throw Error(result.error);
    expect(result.value.claims[0]!.for_each).toEqual({ subject: "row", count: 3 });
  });

  test("a numeric assertion inside a row retains both membership and geometry reads", () => {
    const result = scope({ subject: "row", count: 3 });
    if (!result.ok) throw Error(result.error);
    const program = result.value;
    const dependencies = readInputs(program, program.claims[0]!.instruction);
    expect(dependencies).toContainEqual(expect.objectContaining({ side: "single", subject: "row", field: "scope" }));
    expect(dependencies).toContainEqual(expect.objectContaining({ side: "single", subject: "name", field: "rect" }));
  });

  test("missing, zero and fractional scope counts refuse only that declaration", () => {
    for (const within of [{ subject: "row" }, { subject: "row", count: 0 }, { subject: "row", count: 1.5 }]) {
      const result = scope(within);
      if (!result.ok) throw Error(result.error);
      expect(result.value.refusals).toContainEqual(expect.objectContaining({ rule_id: "name-tall", code: expect.stringContaining("for_each:count") }));
    }
  });

  test("an empty scope subject is invalid syntax", () => {
    expect(scope({ subject: "row", count: 3 }).ok).toBe(true);
    expect(scope({ subject: "", count: 3 }).ok).toBe(false);
  });

  test("a row's ordered parts and explicit unclaimed decisions map to the exact line operand", () => {
    const result = compileFixture(header + `@state default {
  within: row 3;
  @rule row-line C1 [mobile] {
    @line {
      parts: icon, name, range, status;
      in-order: C1;
      unclaimed: on-one-line, even-gaps, starts-at, gives-way, equal, nearer-than, hides-only-when-not-fit;
      tolerance: 0px;
    }
  }
}`, inputs);
    if (!result.ok) throw Error(result.error);
    expect(result.value.claims[0]!.expected.line).toEqual(lineOf([...LINE_PARTS], { in_order: { cites: ["L:C1"] } }));
    expect(result.value.refusals).toEqual([]);
  });

  test("the line operator retains the authored operand and refuses malformed line parts on the affected declaration", () => {
    for (const line of [lineOf([...LINE_PARTS], { in_order: { cites: ["L:C1"] } }), { parts: "not a list", anything: { at: "all" } }]) {
      const result = compileFixture(header + `@state default {
  within: row 3;
  @rule row-line C1 [mobile] { @line { tolerance: 0; line: ${JSON.stringify(line)}; } }
}`, inputs);
      if (!result.ok) throw Error(result.error);
      expect(result.value.claims[0]!.expected.line).toEqual(line);
      if (Array.isArray(line.parts)) expect(result.value.refusals).toEqual([]);
      else expect(result.value.refusals).toContainEqual(expect.objectContaining({ rule_id: "row-line" }));
    }
  });

  test("an unscoped assertion acquires no scope", () => {
    const result = compileFixture(header + "@state default { @rule name-tall C1 { name { height: >= 20px; } } }", inputs);
    if (!result.ok) throw Error(result.error);
    expect(result.value.claims[0]).not.toHaveProperty("for_each");
  });

  test("ADR-0094:D62: line, text forms, same-as and element-state retain distinct operator ids", () => {
    expect(Object.values(OperatorId).map(String).sort()).toEqual(["accessibility-outline", "attribute-transition", "closed-outline", "computed-style", "element-state", "line", "named-region-text", "numeric-range", "presence-transition", "region-equality", "same-as", "spatial-relation", "stable-geometry"]);
  });
});

describe("schema — the binding subject's key (ADR-0094:D81 / ADR-0094:D63)", () => {
  test("a scope subject with `key: { table, field }` validates deep-equal to its JSON", () => {
    const input = plainJson(scopeBinding({ key: MESSAGES_KEY }));
    const res = validateBinding(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(input as never);
  });

  for (const [what, key] of [["an empty field list", { table: "messages", field: [] }], ["a numeric step", { table: "messages", field: [0] }], ["a dotted string", { table: "messages", field: "body.call_id" }], ["no table", { field: ["call_id"] }]] as const) {
    test(`${what} fails binding decode (beside the well-formed key, which validates)`, () => {
      expect(validateBinding(plainJson(scopeBinding({ key: MESSAGES_KEY }))).ok).toBe(true);
      expect(validateBinding(plainJson(scopeBinding({ key }))).ok).toBe(false);
    });
  }
});

describe("schema — a snapshot element's scope membership (ADR-0094:D75 / plan-0650 KTD4)", () => {
  test("an element's `scopes` decodes deep-equal; a snapshot with none decodes as before", () => {
    const withScopes = plainJson(scopedSnapshot(threeRows()));
    const res = decodeSnapshot(withScopes);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual(withScopes as never);
    expect(decodeSnapshot(plainJson(scopedSnapshot(threeRows(), { scopes: false }))).ok).toBe(true);
  });

  test("a scope index that is negative or fractional does not decode (beside the faithful membership, which does)", () => {
    expect(decodeSnapshot(plainJson(scopedSnapshot(threeRows()))).ok).toBe(true);
    const s = plainJson(scopedSnapshot(threeRows())) as unknown as { subjects: { elements: { scopes?: Record<string, number[]> }[] }[] };
    s.subjects[0]!.elements[0]!.scopes = { row: [-1] };
    expect(decodeSnapshot(s).ok).toBe(false);
    s.subjects[0]!.elements[0]!.scopes = { row: [0.5] };
    expect(decodeSnapshot(s).ok).toBe(false);
  });
});
