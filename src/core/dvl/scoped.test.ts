import { expect, test } from "bun:test";
import { CardinalityKind, VerifierKind } from "../enums";
import { compileFixture, withBinding } from "../test-binding";
import { controlsBinding, controlsObligations, profileV1 } from "../test-support";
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
function mapping(source: string) {
  const result = readInlineBinding(withBinding(header + source, inputs.binding));
  if (!result.ok) throw Error(result.error);
  return new Map(result.value.subjects.map(s => [s.semantic_id, s.locator]));
}

const named = `@state default { @css {
  @mobile {
    @cite C5,C2@r1 {
      one control {
        height: >= 44px;
        height: <= 64px;
        color: $ink;
      }
    }
  }
  @desktop { @cite C5 { one answer { count: 1; } } }
} }
@from default after advance { @css {
  @cite C2 { one answer { count: stays 0; } }
} }`;

test("lexical options and citations lower to shared instructions with original source lines", () => {
  const scoped = compile(named);
  const flat = compile(`@state default {
  where: mobile;
  @rule min C5,C2@r1 { control { height: >= 44px; } }
  @rule max C5,C2@r1 { control { height: <= 64px; } }
  @rule ink C5,C2@r1 { control { color: $ink; } }
}
@state default {
  where: desktop;
  @rule count C5 { answer { count: 1; } }
}
@from default after advance {
  @rule stay C2 { answer { count: stays 0; } }
}`);
  expect(scoped.instructions).toEqual(flat.instructions);
  const claims = (p: typeof scoped) => p.claims.map(({ rule_id, span, ...claim }) => claim);
  expect(claims(scoped)).toEqual(claims(flat));
  expect(scoped.claims.map(c => c.span.start)).toEqual([11,11,12,12,13,13,17,20]);
  expect(scoped.problems).toEqual([]);
  const id = scoped.claims[0]!.rule_id;
  expect(id).toContain("control-height");
  expect(compile(named.replace("height: >=", "width: 24px\n        height: >=")).claims[2]!.rule_id).toBe(id);
  expect(new Set(scoped.claims.map(c => c.rule_id)).size).toBe(5);
  expect(() => compile(named.replace("C2@r1", "C2@r0"))).toThrow("stale");
});

const nested = `@attributes { hook: data-subject; }
@selectors { parent: main; }
@state default { @css {
  @cite C5 {
    :ref(parent) {
      @mobile {
        > @hook(control) {
          font-size: >= 12px;
          below: [data-label="a b"] 4px;
          align-left: [data-label="a b"] ± 1px;
        }
      }
      @hook(answer) { absent: true; }
    }
  }
} }`;
test("CSS fragments are bound once and layout peers stay under the same parent", () => {
  const program = compile(nested);
  const locators = mapping(nested);
  expect(program.problems).toEqual([]);
  expect(program.refusals).toEqual([]);
  const [size, below, align, absence] = program.claims;
  expect(size!.expected.value).toEqual({ font_size_px: { min: 12 } });
  const control = size!.subjects[0]!.semantic_id;
  expect(locators.get(control)).toBe('main > [data-subject="control"]');
  const label = below!.subjects[0]!.semantic_id;
  expect(locators.get(label)).toBe('main [data-label="a b"]');
  expect(below!.expected.relation).toEqual({ kind: "order", axis: "y", before: label, after: control, min_gap: 4 });
  expect(align!.expected).toMatchObject({ relation: { kind: "align", edge: "left", of: control, to: label }, tolerance: 1 });
  expect(absence!.applicability.where).toBe("all");
  expect(absence!.expected).toMatchObject({ measurement: "resolved_count", min: 0, max: 0 });
  expect(absence!.for_each).toEqual({ subject: size!.for_each!.subject, count: 1 });
  expect(locators.get(absence!.for_each!.subject)).toBe("main");
});

test("explicit row count, style reuse and evidence kind survive lexical scopes", () => {
  const source = `@style plain { background-color: transparent; }
@states all: default, advanced;
@state @all { @css {
  @within body 2 {
    @measure { @cite C2 {
      .item {
        matches: plain;
        border-width: <= 3px;
        count: 1;
        right-of: .icon 8px;
      }
      every control { opacity: >= 0.5; }
    } }
  }
} }`;
  const program = compile(source);
  expect(program.problems).toEqual([]);
  expect(program.refusals).toEqual([]);
  for (const claim of program.claims) {
    expect(claim.for_each).toEqual({ subject: "body", count: 2 });
    expect(claim.verifier_kind).toBe(VerifierKind.Measure);
    expect(claim.applicability.states).toEqual(["default", "advanced"]);
  }
  expect(program.claims[1]!.expected.value).toEqual({ border_width_max_px: { max: 3 } });
  expect(program.claims[3]!.expected.relation).toMatchObject({ axis: "x", min_gap: 8 });
  expect(program.claims[4]!.subjects[0]!.cardinality.kind).toBe(CardinalityKind.AtLeastOne);
});

test("conflicting expectations never override one another", () => {
  const source = `@state default { @css {
  .label {
    @cite C5 { color: #f00; }
    @cite C2 { color: #fff; }
  }
} }`;
  expect(compile(source).problems.length).toBeGreaterThan(0);
});

for (const [bad, error] of [
  ["@state default {}", "empty"],
  ["@state default { @css { .label { visible: true; } } }", "@cite"],
  ["@state default { @css { @cite C5 { color: #fff; } } }", "selector"],
  ["@state default { @css { .panel { .child, body { @cite C5 { count: 1; } } } } }", "single CSS chain"],
  ["@state default { @css { .panel { + .child { @cite C5 { count: 1; } } } } }", "single CSS chain"],
  ["@state default { @css { .panel { @cite C5 { below: + .child; } } } }", "single CSS chain"],
  ["@state default { @css { .panel { @cite C5 { height: 2px; } } @cite C5 { height: 3px; } } }", "selector"],
  ["@state default { @css { @mobile { @desktop { .panel { @cite C5 { height: 2px; } } } } } }", "repeated"],
  ["@state default { @css { .panel { @cite C5 { absent: maybe; } } } }", "true"],
  ["@state default { @css { .panel { @cite C5 { width: 2; } } } }", "css-px"],
  ["@state default { @css { .panel { @cite C5 { repeated: 2; } } } }", "unknown style"],
  ["@state default { @css { .panel { @cite C5 { color: >= #fff; } } } }", "numeric"],
  ["@state default { @css { .panel { @cite C5 { font-size: >= 12em; } } } }", "px"],
  ["@state default { @css { .panel { @cite C5 { count: 1.5; } } } }", "count"],
  ["@state default { @css { .panel { @cite C5 { visible: maybe; } } } }", "true"],
  ['@state default { @css { .panel { @cite C5 { contents: sequence("","hi"); } } } }', "sequence"],
  ['@state default { @css { .panel { @cite C5 { contents: sequence("a",42); } } } }', "sequence"],
] as const) {
  test("reject " + bad, () => expect(() => compile(bad)).toThrow(error));
}

test("numeric style bounds select the limiting side and shorthand composes with a named style", () => {
  const source = `@style quiet {
  background: transparent;
  border: none;
  shadow: none;
}
@state default { @css {
  @width independent { @fixture modal { @capability layout-box {
    @cite C2 { .item {
      matches: quiet;
      border-radius: >= 3px;
    } }
  } } }
} }`;
  const result = compile(source);
  expect(result.claims[0]).toMatchObject({
    applicability: { fixture_id: "modal", width: "independent" },
    capability_required: "layout-box",
    expected: { value: { background_color_srgb: "#000000/0", border_width_max_px: 0, box_shadow_kind: "none" } },
  });
  expect(result.claims[1]!.expected.value).toEqual({ border_radius_min_px: { min: 3 } });
  expect(() => compile(source.replace("shadow: none", "shadow: none\n  box-shadow: none"))).toThrow("duplicate");
});

test("explicit row selectors and generated names resist escaping the binding checks", () => {
  const rows = `@state default { @css { @within 2 .row {
  @cite C5 { .icon { align-left: .label; } }
} } }`;
  const result = compile(rows);
  const row = result.claims[0]!.for_each!;
  expect(row.count).toBe(2);
  expect(mapping(rows).get(row.subject)).toBe(".row");
  expect(compile(rows.replace(".icon { align-left: .label", '[aria-label="dismiss"] { absent: true')).refusals)
    .toContainEqual(expect.objectContaining({ code: "binding:text-test-on-absent" }));
});

test("a missing intermediate selector cannot prove absence inside a repeated row", () => {
  expect(() => compile(`@state default { @css { @within 2 .row {
  .panel { .warning { @cite C5 { absent: true; } } }
} } }`)).toThrow("parent");
});

test("independent numeric style bounds may delimit one consistent interval", () => {
  const base = `@state default { @css { @cite C5 {
  .label { font-size: >= 12px; font-size: VALUE; }
} } }`;
  expect(compile(base.replace("VALUE", "<= 16px")).problems).toEqual([]);
  for (const bound of ["<= 10px", ">= 15px", "13px"])
    expect(compile(base.replace("VALUE", bound)).problems).toContainEqual(expect.objectContaining({ kind: "conflicting-expectations" }));
});

test("reserved words in citations cannot erase a generated claim", () => {
  for (const ref of ["selector", "subject", "attribute", "fixture", "state", "checks"]) {
    expect(() => compile(named + "\n@state default { @css { @cite " + ref + " { .item { visible: true; } } } }")).toThrow("unknown clause");
  }
});

test("implicit CSS targets and peers do not hide out-of-scope native controls from inventory", () => {
  for (const [scope, css] of [["2 .row", ".row"], ["body 1", "body"]]) {
    const source = `@state default { @css { @within ${scope} {
  button { @cite C5 { align-left: input; } }
} } }`;
    const locators = mapping(source);
    const rule = compile(source).claims[0]!;
    expect(rule.subjects.map(s => locators.get(s.semantic_id))).toEqual([css + " button", css + " input"]);
  }
});
