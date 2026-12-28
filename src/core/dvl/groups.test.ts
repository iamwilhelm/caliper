import { expect, test } from "bun:test";
import { compileFixture } from "../test-binding";
import { controlsBinding, controlsObligations, profileV1 } from "../test-support";
import { VerifierKind } from "../enums";
import { readInlineBinding } from "./source";

const inputs = {
  binding: controlsBinding(), profile: profileV1(),
  obligations: { ...controlsObligations(), obligations: controlsObligations().obligations.map(o => ({
    ...o, source_revision: "r1", verifier_kinds: [VerifierKind.Browser, VerifierKind.Measure],
  })) },
};
const header = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 r1;
  profile: test-profile 1;
  fixture: faithful;
}
`;

function compile(source: string) {
  const result = compileFixture(header + source, inputs);
  if (!result.ok) throw Error(result.error);
  return result.value;
}

test("separate rule names, claims, instructions and transitions survive reuse", () => {
  const grouped = compile(`@checks size {
  @rule height C5,C2 { self { height: >= 44px; } }
  @rule width C2 { self { width: >= 10px; } }
}
@state default {
  where: mobile;
  @use size for control as button;
}
@each default, advanced {
  @rule label C5 { control { text: "self"; } }
}
@from default after advance {
  @rule hidden C5 { answer { count: stays 0; } }
}`);
  const explicit = compile(`@state default {
  where: mobile;
  @rule button-height C5,C2 { control { height: >= 44px; } }
  @rule button-width C2 { control { width: >= 10px; } }
}
@state default { @rule label-default C5 { control { text: "self"; } } }
@state advanced { @rule label-advanced C5 { control { text: "self"; } } }
@from default after advance { @rule hidden C5 { answer { count: stays 0; } } }`);
  const claims = (p: typeof grouped) => p.claims.map(({ span: _span, ...c }) => c);
  expect(claims(grouped)).toEqual(claims(explicit));
  expect(grouped.instructions).toEqual(explicit.instructions);
  expect(grouped.claims[0]!.span).toMatchObject({ start: 8, end: 8 });
});

test("structured rows preserve explicit card, fixture, scope, unit and tolerance", () => {
  const old = compile(`@rule count {
  verify: measure;
  capability: layout-box;
  cite: C5;
  fixture: "faithful";
  in: "default";
  where: "mobile";
  @operator numeric-range@1 1 control {
    measurement: "resolved_count";
    unit: "count";
    min: 1;
    max: 1;
    tolerance: 0;
  }
}`);
  const next = compile(`@state default {
  where: mobile;
  @rule count C5 { @range 1 control { count: 1; } }
}`);
  expect(next.instructions).toEqual(old.instructions);
  expect(next.claims).toEqual([{ ...old.claims[0]!, span: { start: 9, end: 9 } }]);
});

for (const [bad, error] of [
  ["@state default {}", "empty"],
  ["@state default { @use missing as a; }", "unknown"],
  ["@state default { @rule a C5 { answer { count: 0; } } @rule a C5 { answer { count: 0; } } }", "duplicate rule"],
  ["@state default { @rule a C5 { answer { count: 0; } } where: mobile; }", "expected"],
  ["@state default { where: desktop; where: mobile; @rule a C5 { answer { count: 0; } } }", "repeated"],
  ["@each default, default { @rule a C5 { answer { count: 0; } } }", "repeated"],
  ["@checks a { @use a as b; } @state default { @use a as x; }", "expected"],
  ["@state default { @rule a C5 { @range control { height: 3; } } }", "css-px"],
  ["@state default { @rule a C5 { @range control { count: 3; max: 4; } } }", "duplicate"],
  ["@state default { @rule a C5 { @appearance control { color: #fff; color: #000; } } }", "duplicate"],
  ["@state default { @rule a C5 { unknown { height: >= 3px; } } }", "unknown subject"],
] as const) {
  test("reject " + bad, () => expect(() => compile(bad)).toThrow(error));
}

const binding = `@dvl 2;
@contract sample 1 {}
@binding example for example {
  readiness: app-ack-stable:v1 500ms;
  inventory: :ref(panel);
}
@selectors { panel: .panel; }
@attributes { hook: data-design-subject; }
@bind within panel {
  row: @hook(row);
  every child: @hook(row) > [title="@hook(item)"];
  absent obsolete: button.old;
}
@scene default { navigate: test; confirm: row count 1; }`;
test("subject scopes share a single prefix and retain cardinalities", () => {
  const result = readInlineBinding(binding);
  if (!result.ok) throw Error(result.error);
  expect(result.value.subjects.map(s => [s.semantic_id, s.locator, s.expected_cardinality.kind])).toEqual([
    ["row", '.panel [data-design-subject="row"]', "one"],
    ["child", '.panel [data-design-subject="row"] > [title="@hook(item)"]', "at-least-one"],
    ["obsolete", ".panel button.old", "absent"],
  ]);
});

test("a quoted key cannot hide the parent scope or its selector checks", () => {
  const keyed = binding.replace("row:", 'row key things "foo = bar":');
  const result = readInlineBinding(keyed);
  if (!result.ok) throw Error(result.error);
  expect(result.value.subjects[0]).toMatchObject({
    key: { table: "things", field: ["foo = bar"] },
    locator: '.panel [data-design-subject="row"]',
  });
  expect(readInlineBinding(keyed.replace("@hook(row)", ".row, body")).ok).toBe(false);
});

for (const bad of ["@hook(item), body", "+ .escape", "@missing(name)", "@hook(a,b)", "@hook(x) >> nth=0"]) {
  test("grouped selector rejects " + bad, () => expect(readInlineBinding(binding.replace("@hook(row)", bad)).ok).toBe(false));
}

test("layout decisions keep their own citations and never infer unclaimed", () => {
  const source = `@state [default] {
  within: body 1;
  @rule row C5,C2 {
    @line {
      tolerance: 0px;
      parts: control, answer;
      in-order: C5,C2;
      starts-at: C2 control;
      unclaimed: even-gaps, equal, on-one-line, gives-way, nearer-than, hides-only-when-not-fit;
    }
  }
}`;
  const result = compile(source);
  expect(result.claims[0]!.applicability.states).toEqual(["default"]);
  expect(result.claims[0]!.expected.line).toEqual({
    parts: ["control","answer"],
    in_order: { cites: ["DSB-9200:C5","DSB-9200:C2"] },
    starts_at: { cites: ["DSB-9200:C2"], part: "control" },
    even_gaps: "unclaimed", equal: "unclaimed",
    on_one_line: "unclaimed", gives_way: "unclaimed", nearer_than: "unclaimed", hides_only_when_not_fit: "unclaimed",
  });
  expect(result.refusals).toEqual([]);
  expect(result.problems).toEqual([]);
  const missing = compile(source.replace(" on-one-line,", ""));
  expect(missing.refusals.map(r => r.code)).toEqual(["line:claim-missing"]);
  expect(missing.refusals[0]!.message).toContain("on_one_line");
  expect(compile(source.replace("tolerance: 0px;", "")).refusals.map(r => r.code)).toEqual(["line:tolerance-missing"]);
  for (const bad of ['unclaimed: in-order;', 'equal: C2 {"cites":[]};', 'equal: unknown;']) {
    expect(() => compile("@state default { @rule row C5 { @line { in-order: C5; " + bad + " } } }")).toThrow();
  }
});

test("share a list of allowed families without changing its order", () => {
  const program = compile(`@style serif {
  font-family: one-of("Iowan Old Style", "Charter");
}
@state default {
  @rule title C5 { @appearance control { matches: serif; } }
}`);
  expect(program.claims[0]!.expected.value).toEqual({ font_family_first: ["Iowan Old Style","Charter"] });
});

test("a measurement interval checks units on both limits", () => {
  const source = "@state default { @rule row C5 { @range control { width: 8px..12px; } } }";
  expect(compile(source).claims[0]!.expected).toMatchObject({ min: 8, max: 12, unit: "css-px" });
  expect(() => compile(source.replace("12px", "12"))).toThrow("css-px");
});

test("a spatial relation takes the declared subjects in order", () => {
  const source = "@state default { @rule row C5 { @layout control, answer { ";
  expect(compile(source + "contains: x; } } }").claims[0]!.expected.relation).toEqual({ kind: "contains", axis: "x", outer: "control", inner: "answer" });
  expect(compile(source + "gap-y: 1px..2px; } } }").claims[0]!.expected.relation).toEqual({
    kind: "order", axis: "y", before: "control", after: "answer", min_gap: 1, max_gap: 2,
  });
  expect(() => compile(source.replace(", answer", "") + "disjoint: y; } } }")).toThrow("two distinct");
});

test("a bare subject declaration is an error even next to valid grouped subjects", () => {
  expect(readInlineBinding(binding + "\n@bind;").ok).toBe(false);
});
