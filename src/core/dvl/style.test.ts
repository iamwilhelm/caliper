import { compileFixture } from "../test-binding";
import { expect, test } from "bun:test";
import { evaluateComputedStyle } from "../operators/computed-style";
import { OutcomeKind } from "../operators/outcome";
import { controlsBinding, controlsObligations, controlSnapshot, SAMPLE_REV, element, profileV1, style } from "../test-support";
import { readInputs } from "./program";

const inputs = { binding: controlsBinding(), profile: profileV1(), obligations: controlsObligations() };
const header = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
`;
const check = `@state default {
  @rule paints C5 { @appearance control { matches: palette; } }
}`;
const plain = `@style palette { fill: #abc; }
`;

test("a reused palette shares its paint reads and keeps custom properties local to each composition", () => {
  const compiled = compileFixture(header + `@style base {
  fill: one-of(none, #abc);
  stroke: one-of(#ffffff, rgb(0, 0, 0));
  --ink: #222222;
}
@style palette {
  use: base;
  --surface: one-of(#fff, paper);
}
${check}
@state default {
  @rule sibling C2 { control { matches: base; } }
}`, inputs);
  if (!compiled.ok) throw new Error(compiled.error);
  const program = compiled.value;
  expect(program.refusals).toEqual([]);
  expect(program.problems).toEqual([]);
  const [paints, sibling] = program.claims;
  expect(paints!.expected.value).toEqual({
    fill_srgb: ["none", "#aabbcc"], stroke_srgb: ["#ffffff", "#000000"],
    custom_property: { "--ink": "#222222", "--surface": ["#fff", "paper"] },
  });
  expect(sibling!.expected.value).toMatchObject({ custom_property: { "--ink": "#222222" } });
  const reads = program.claims.map(c => readInputs(program, c.instruction));
  expect(reads.map(group => group.map(r => r.field).sort())).toEqual([
    ["--ink", "--surface", "fill", "stroke"], ["--ink", "fill", "stroke"],
  ]);
  for (const read of reads[1]!) expect(reads[0]!).toContainEqual(read);
});

test("named styles cannot override other operands or supply values to another operator", () => {
  const use = (declarations: string) => check.replace("matches: palette;", declarations);
  for (const body of [
    use("matches: unknown;"),
    use("style: 42;"),
    use('style: "palette";').replace("@appearance", "@range"),
    use('matches: palette; value: {"fill_srgb":"#222222"};'),
    use('matches: palette; role-ref: "control-mono";'),
    use('role-ref: "control-mono"; matches: palette;'),
    use("matches: palette; min: 4;"),
    use("matches: palette; matches: palette;"),
  ]) expect(compileFixture(header + plain + body, inputs)).toMatchObject({ ok: false, error: expect.stringMatching(/^line /) });
});

test("display alternatives accept only listed layouts and transparent backgrounds match observed rgba", () => {
  const compiled = compileFixture(header + `@style palette {
  display: one-of(inline, Grid);
  background-color: transparent;
}
` + check, inputs);
  if (!compiled.ok) throw new Error(compiled.error);
  const claim = compiled.value.claims[0]!;
  const result = (display: string, background_color = "rgba(0, 0, 0, 0)") =>
    evaluateComputedStyle(claim, controlSnapshot(element({ computed_style: style({ display, background_color }) }))).kind;
  expect(result("inline")).toBe(OutcomeKind.Satisfied);
  expect(result("grid")).toBe(OutcomeKind.Satisfied);
  expect(result("none")).toBe(OutcomeKind.Violated);
  expect(result("grid", "rgb(0, 0, 0)")).toBe(OutcomeKind.Violated);
});

test("allowed sets and custom declarations reject malformed values and duplicate names before collection", () => {
  for (const value of [
    "fill: one-of()", "fill: one-of(1)", "stroke: one-of(url(#gradient))", "stroke: one-of(#111,", "color: one-of(none)",
    "display: one-of()", "display: one-of(flex, 1)", "display: one-of(unknown-layout)", 'display: one-of("")',
    "--ink: one-of()", "--ink: one-of(#222, 0)", '--ink: ""', "--: 0", "--ink: red;\n  --ink: blue",
  ]) {
    const source = header + "@style palette {\n  " + value + ";\n}\n" + check;
    expect(compileFixture(source, inputs), value).toMatchObject({ ok: false, error: expect.stringMatching(/^line [78]\b/) });
  }
});

test("single CSS keywords are case-insensitive", () => {
  const compiled = compileFixture(header + "@style palette { display: GRID; }\n" + check, inputs);
  if (!compiled.ok) throw Error(compiled.error);
  const observed = controlSnapshot(element({ computed_style: style({ display: "grid" }) }));
  expect(evaluateComputedStyle(compiled.value.claims[0]!, observed).kind).toBe(OutcomeKind.Satisfied);
});

test("a solid background excludes image layers, color alone leaves them unconstrained", () => {
  for (const property of ["background", "background-color"]) {
    for (const value of ["transparent", "one-of(transparent, #fff)"]) {
      const compiled = compileFixture(header + `@style palette { ${property}: ${value}; }\n` + check, inputs);
      if (!compiled.ok) throw Error(compiled.error);
      const result = (background_image?: string) => evaluateComputedStyle(compiled.value.claims[0]!,
        controlSnapshot(element({ computed_style: style({ background_color: "rgba(0, 0, 0, 0)", background_image }) }))).kind;
      expect(result("none")).toBe(OutcomeKind.Satisfied);
      expect(result("present")).toBe(property === "background" ? OutcomeKind.Violated : OutcomeKind.Satisfied);
      expect(result()).toBe(property === "background" ? OutcomeKind.Unavailable : OutcomeKind.Satisfied);
    }
  }
});

test("an upper bound on the explicit minimum side uses the minimum", () => {
  const compiled = compileFixture(header + "@style palette { border-width-min: <= 1px; }\n" + check, inputs);
  if (!compiled.ok) throw Error(compiled.error);
  expect(compiled.value.claims[0]!.expected.value).toEqual({ border_width_px: { max: 1 } });
});
