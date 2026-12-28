import { compileFixture } from "../test-binding";
// Verify the DVL boundary, including refusal scope. One malformed semantic claim must
// remain attributable to its own citation. Malformed syntax cannot yield a program.
import { describe, expect, test } from "bun:test";
import { UnverifiedReason, VerifierKind } from "../enums";
import { controlsBinding, controlsObligations, SAMPLE_REV, profileV1 } from "../test-support";

const inputs = { binding: controlsBinding(), profile: profileV1(), obligations: controlsObligations() };
const header = (fields = "") => `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
  ${fields}
}
`;
const cite = `cite: "DSB-9200:C5" "${SAMPLE_REV}";`;
const height = `@rule height {
  ${cite}
  fixture: "faithful";
  in: "default";
  where: "mobile";
  verify: measure;
  capability: layout-box;
  @operator numeric-range@1 one control {
    measurement: "rect.height";
    unit: "css-px";
    tolerance: 0;
    min: 44;
  }
}`;
const contractWith = (fields = "") => header(fields) + height;
const source = contractWith();
const compile = (dvl: string) => compileFixture(dvl, inputs);
function program(dvl: string) {
  const result = compile(dvl);
  if (!result.ok) throw Error(result.error);
  return result.value;
}

describe("DVL operands", () => {
  const structured = (operator: string, subjects: string, body: string) => program(source + `
@rule other {
  ${cite}
  fixture: "faithful";
  in: "default";
  where: "mobile";
  verify: measure;
  capability: layout-box;
  @operator ${operator}@1${subjects ? " " + subjects : ""} {
    tolerance: 0;
    ${body}
  }
}`);

  test("structured spatial relations cannot compare a box with itself", () => {
    const spatial = (relation: unknown) => structured("spatial-relation", "one control, one answer", `
    relation: ${JSON.stringify(relation)};
    unit: "css-px";
    coordinate-frame: "viewport";`);
    expect(spatial({ kind: "align", of: "control", to: "answer", edge: "top" }).problems).toEqual([]);
    for (const relation of [
      { kind: "align", of: "control", to: "control", edge: "top" },
      { kind: "contains", outer: "control", inner: "control" },
      { kind: "order", axis: "x", before: "control", after: "control", min_gap: 0 },
      { kind: "disjoint", axis: "x", a: "control", b: "control" },
      { kind: "span", header: "control", members: ["control"] },
      { kind: "span", header: "control", members: ["answer", "answer"] },
      { kind: "connects", edge: "control", from: "answer", to: "answer" },
    ]) {
      expect(spatial(relation).problems).toEqual([
        expect.objectContaining({ rule_id: "other", kind: UnverifiedReason.ContractInvalid }),
      ]);
    }
  });

  test("a same-as claim must name subjects that can supply comparable elements", () => {
    const same = (subjects: string) => structured("same-as", subjects, `
    same-as: {"state":"advanced"};
    coordinate-frame: "viewport";`);
    expect(same("one control").refusals).toEqual([]);
    for (const subjects of ["", "absent answer", "one control, absent answer"]) {
      expect(same(subjects).refusals).toEqual([expect.objectContaining({ rule_id: "other", code: "same-as:subjects" })]);
    }
  });

  test("a style role cannot replace an explicit value, in either order", () => {
    const style = (...operands: string[]) => structured("computed-style", "one control", operands.join(" "));
    const role = 'role-ref: "control-mono";';
    const value = 'value: {"font_size_px":222};';
    expect(style(role).problems).toEqual([]);
    expect(style(value).problems).toEqual([]);
    for (const p of [style(role, value), style(value, role)]) {
      expect(p.problems).toEqual([expect.objectContaining({ rule_id: "other", kind: UnverifiedReason.ContractInvalid })]);
    }
  });

  test("the same declaration in short and structured DVL carries the same typed assertion", () => {
    const short = program(header() + "@state default { @rule height C5 [mobile] { control { height: >= 44px; } } }");
    const full = program(source);
    expect(short.claims[0]?.expected).toEqual(full.claims[0]!.expected);
    expect(short.claims[0]?.subjects).toEqual(full.claims[0]!.subjects);
    expect(short.claims[0]?.operator).toEqual(full.claims[0]!.operator);
  });

  test("a claim retains source identity, the versioned operator, applicability, expectations, capability and verifier kind", () => {
    expect(program(source).claims).toMatchObject([{
      rule_id: "height", source_obligation_id: "DSB-9200:C5", source_revision: SAMPLE_REV,
      operator: { id: "numeric-range", version: "1" }, applicability: { where: "mobile", state: "default" },
      expected: { min: 44, tolerance: 0, measurement: "rect.height", unit: "css-px" },
      capability_required: "layout-box", verifier_kind: VerifierKind.Measure,
    }]);
  });

  test("retired and unknown DVL versions are rejected", () => {
    for (const version of ["dvl 1", "@dvl 1;", "@dvl 3;"])
      expect(compile(source.replace("@dvl 2;", version))).toMatchObject({ ok: false, error: expect.stringContaining("@dvl 2") });
  });

  test("the retired JSON contract format is rejected even as an inline string", () => {
    expect(compile('{"schema_version":"1","contract_id":"calibration-controls","rules":[]}')).toMatchObject({ ok: false, error: expect.stringContaining("@dvl 2") });
    expect(compile("not a document").ok).toBe(false);
  });

  test("source document identity is required", () => {
    expect(compile(source.replace(/^  source: .+$/m, "")).ok).toBe(false);
  });

  // NOTE Missing citations cannot enter the compiler in DVL. Empty citation lists
  // on typed declarations are covered by load-refusals.test.ts.
  test("the structured syntax requires a citation", () => {
    expect(compile(source.replace(cite, "")).ok).toBe(false);
  });

  test("callbacks, unexpected expectation keys and extra declaration fields are refused", () => {
    for (const field of ['assert: "el => el.height >= 44";', 'source_obligation_id: "DSB-9200:C5";'])
      expect(compile(source.replace(cite, cite + " " + field)).ok).toBe(false);
    expect(compile(source.replace("min: 44;", 'min: 44; callback: "arbitrary()";')).ok).toBe(false);
  });
});

describe("DVL operator identity", () => {
  // NOTE An unknown name or version gets its own unverified row. A syntax error blocks the run.
  for (const [id, version] of [["regex-match", "1"], ["numeric-range", "1.0"]] as const) {
    test(`${id}@${version} stays attributable to its claim`, () => {
      const p = program(source.replace("numeric-range@1", id + "@" + version));
      expect(p.claims[0]?.operator).toEqual({ id, version });
      expect(p.problems).toContainEqual(expect.objectContaining({ kind: UnverifiedReason.UnknownOperator, rule_id: "height", id, version }));
    });
  }

  test("an operator must name its version", () => {
    expect(compile(source.replace("numeric-range@1", "numeric-range")).ok).toBe(false);
  });
});

describe("DVL custom properties", () => {
  const style = (value: unknown) => program(header() + `@rule style {
  ${cite}
  fixture: "faithful";
  in: "default";
  where: "mobile";
  verify: measure;
  capability: css-visible;
  @operator computed-style@1 one control {
    value: ${JSON.stringify(value)};
    tolerance: 0;
  }
}`);

  test("strings and allowed sets retain their spelling", () => {
    const value = { custom_property: { "--dv-accent": "#356233", "--dv-surface": ["#ffffff", "rgb(255, 248, 221)"] } };
    const p = style(value);
    expect(p.problems).toEqual([]);
    expect(p.claims[0]?.expected.value).toEqual(value);
  });

  test("custom properties and scalar keys coexist", () => {
    const value = { fill_srgb: "#356233", custom_property: { "--dv-accent": "#356233" } };
    expect(style(value).claims[0]?.expected.value).toEqual(value);
  });

  test("malformed custom properties remain attributable to the individual style claim", () => {
    for (const value of [
      { custom_property: {} }, { custom_property: { "dv-accent": "#356233" } },
      { custom_property: { "--dv-accent": "" } }, { custom_property: { "--dv-accent": [] } },
      { custom_property: { "--dv-accent": ["#356233", ""] } }, { custom_property: { "--dv-accent": { min: 1 } } },
      { custom_property: { "--dv-accent": 5 } }, { fill_srgb: { "--dv-accent": "#356233" } },
    ]) {
      const p = style(value);
      expect(p.claims[0]?.expected.value).toEqual(value);
      expect(p.problems).toContainEqual(expect.objectContaining({ rule_id: "style", kind: UnverifiedReason.ContractInvalid }));
    }
  });
});

describe("DVL citations and scope", () => {
  test("one declaration can cite multiple clauses", () => {
    const result = program(source.replace(cite, cite + "\n  " + cite.replace(":C5", ":C2")));
    expect(result.claims.map(c => c.source_obligation_id)).toEqual(["DSB-9200:C5", "DSB-9200:C2"]);
  });

  test("a repeated citation in a structured declaration is refused on that declaration", () => {
    const result = program(source.replace(cite, cite + "\n  " + cite));
    expect(result.refusals).toContainEqual(expect.objectContaining({ rule_id: "height", code: "citation:repeated" }));
  });

  test("a structured citation requires a nonempty identity and the applicable revision", () => {
    for (const malformed of ['cite: DSB-9200:UNKNOWN;', 'cite: "DSB-9200:C5";', 'cite: "" "r1";', 'cite: "DSB-9200:C5" "stale";'])
      expect(compile(source.replace(cite, malformed)).ok).toBe(false);
  });

  test("an unquoted citation uses the pinned clause revision or the document revision", () => {
    const short = (pin = "") => contractWith(pin).replace(cite, "cite: DSB-9200:C5;");
    expect(program(short()).claims[0]!.source_revision).toBe(SAMPLE_REV);
    expect(compile(short("pin: DSB-9200:C5 stale;")).ok).toBe(false);
    expect(compile(short("pin: DSB-9200:C5 " + SAMPLE_REV + ";").replace(SAMPLE_REV, "r0")).ok).toBe(true);
  });

  test("where, width and text size are independent typed operands", () => {
    for (const where of ["mobile", "desktop", "all", ["mobile", "desktop"], ["desktop"]])
      for (const width of ["independent", "by-layout", "by-width"])
        for (const text_size of ["independent", "by-size"]) {
          const dvl = contractWith("widths: 375 767 768 1280; text-sizes: 16 20;")
            .replace('where: "mobile";', `where: ${JSON.stringify(where)}; width: "${width}"; text-size: "${text_size}";`);
          const p = program(dvl);
          expect(p.refusals).toEqual([]);
          expect(p.claims[0]?.applicability).toMatchObject({ where, width, text_size });
        }
  });

  test("an omitted width or text size stays omitted", () => {
    const app = program(source).claims[0]!.applicability;
    expect(app).not.toHaveProperty("width");
    expect(app).not.toHaveProperty("text_size");
  });

  test("empty, repeated and mixed layout scopes are claim-level refusals", () => {
    for (const scope of ['where: [];', 'where: ["mobile","mobile"];', 'where: "all"; viewport: "mobile";']) {
      const p = program(source.replace('where: "mobile";', scope));
      expect(p.refusals).toContainEqual(expect.objectContaining({ rule_id: "height" }));
    }
  });

  test("unknown layout and dimension words are rejected", () => {
    for (const scope of ['where: "tablet";', 'where: ["mobile","tablet"];', 'where: "both";', 'where: "any";', 'width: "every";', 'width: "any";', 'text-size: "by-width";', 'text-size: "every";'])
      expect(compile(source.replace('where: "mobile";', scope)).ok).toBe(false);
  });

  test("viewport has its own vocabulary", () => {
    expect(compile(source.replace('where: "mobile";', 'viewport: "all";')).ok).toBe(false);
    expect(compile(source.replace('where: "mobile";', 'where: "all";')).ok).toBe(true);
  });

  test("a list of states and all states are both valid", () => {
    for (const states of [["default", "advanced"], ["default"], "all" as const])
      expect(program(source.replace('in: "default"', "in: " + JSON.stringify(states))).claims[0]?.applicability.states).toEqual(states);
  });

  test("empty or repeated state lists produce scoped refusals, duplicate scopes are syntax errors", () => {
    for (const states of [[], ["default", "default"]])
      expect(program(source.replace('in: "default"', "in: " + JSON.stringify(states))).refusals).toContainEqual(expect.objectContaining({ rule_id: "height" }));
    expect(compile(source.replace('in: "default";', 'in: "default"; in: ["advanced"];')).ok).toBe(false);
  });

  test("unbound or malformed states are rejected", () => {
    for (const states of ["every", "any", [""], ["missing"], 3])
      expect(compile(source.replace('in: "default"', "in: " + JSON.stringify(states))).ok).toBe(false);
  });
});

describe("DVL capture lists", () => {
  test("explicit capture lists retain every number and omitted lists stay absent", () => {
    const p = program(contractWith("widths: 320 375 767 768 1280; text-sizes: 16 20;"));
    expect(p.widths).toEqual([320, 375, 767, 768, 1280]);
    expect(p.text_sizes).toEqual([16, 20]);
    expect(program(source)).not.toHaveProperty("widths");
    expect(program(source)).not.toHaveProperty("text_sizes");
  });

  test("only positive integer dimensions are valid", () => {
    for (const line of ["text-sizes: 16.5;", "text-sizes: 0;", 'text-sizes: "16";', "widths: 0;", "widths: -1;", "widths: 375.5;"])
      expect(compile(contractWith(line)).ok).toBe(false);
  });

  test("a missing required dimension or duplicate is a run refusal", () => {
    for (const line of ["text-sizes: 20;", "text-sizes: 16 16;", "widths: 320 1280;", "widths: 375 375 1280;"])
      expect(program(contractWith(line)).refusals).toContainEqual(expect.objectContaining({ scope: "contract" }));
  });
});
