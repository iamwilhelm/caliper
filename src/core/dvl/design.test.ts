import { prepareRun } from "../evaluate/prepare-run";
import { expect, test } from "bun:test";
import { claimsOf } from "../edits/claims";
import { InstanceState, VerifierKind } from "../enums";
import { withBinding } from "../test-binding";
import { ariaRule, controlsBinding, controlsObligations, judgeText, profileV1, textSnapshot, textVerdict } from "../test-support";
import { compileDvl } from "./compile";
import { lintDesign } from "./design";

const inputs = {
  profile: profileV1(),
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

function compile(text: string, inline = false) {
  const source = withBinding(header + (inline ? text : '@import "./design.dvl";'), controlsBinding());
  const result = compileDvl(source, { ...inputs, resolveImport: id => ({ id, text }) });
  if (!result.ok) throw Error(result.error);
  return result.value;
}

const transition = `@subjects control, answer;
@cite C5 {
  @desktop {
    @from default after advance {
      control, answer { x: unchanged; y: unchanged ± 0.5px; }
    }
  }
}`;

test("a designer can specify stable positions before bindings exist", () => {
  expect(lintDesign(transition)).toEqual({
    subjects: ["control", "answer"], states: ["default"], actions: ["advance"], rules: 4, diagnostics: [],
  });
  const program = compile(transition);
  expect(program.claims).toHaveLength(4);
  expect(program.problems).toEqual([]);
  expect(program.claims[1]).toMatchObject({
    span: { path: "./design.dvl", start: 5 },
    applicability: { where: "desktop", transition: { from: "default", action_id: "advance", to: "advanced" } },
    operator: { id: "stable-geometry" }, expected: { stable_fields: ["x"], tolerance: 0 },
  });
  expect(program.claims[2]!.expected).toMatchObject({ stable_fields: ["y"], tolerance: 0.5 });
  expect(() => compile(transition.replaceAll("answer", "unknown"))).toThrow("unknown subject unknown");
});

test("lint and inline compilation preserve scope, peers, exact gaps, transitions and named properties", () => {
  const body = `@state default {
    @cite C5, C2 {
      @mobile {
        control {
          gap-above: 8px from answer ± .5px;
          center-x: answer ± 1px;
          height: <= 288px;
          max-height: 288px;
          overflow-y: auto;
          overflow-y: > 0px;
          font-family: "Iowan Old Style";
          border-style: solid;
          pointer-events: none;
          border-radius: 5px;
          background-image: none;
          opacity: .7;
        }
      }
    }
  }
@from default after advance { @cite C2 { answer { count: 0 -> 1; } } }`;
  const result = lintDesign(body);
  expect(result.diagnostics).toEqual([]);
  expect(result.rules).toBe(13);
  expect(result.subjects).toEqual(["control", "answer"]);
  const program = compile(body, true);
  expect(program.claims).toHaveLength(25);
  expect(program.problems).toEqual([]);
  const checks = program.claims.filter((_, i) => i % 2 === 0);
  expect(checks[0]!.expected).toMatchObject({
    relation: { kind: "order", axis: "y", before: "answer", after: "control", min_gap: 8, max_gap: 8 },
    tolerance: 0.5,
  });
  expect(checks[1]!.expected).toMatchObject({ relation: { kind: "align", edge: "center-x", of: "control", to: "answer" }, tolerance: 1 });
  expect(checks[2]!.expected.max).toBe(288);
  expect(checks[3]!.expected.value).toEqual({ max_height_px: 288 });
  expect(checks[4]!.expected.value).toEqual({ overflow_y: "auto" });
  expect(checks[5]!.expected.min_exclusive).toBe(true);
  expect(checks[6]!.expected.value).toEqual({ font_family_first: "Iowan Old Style" });
  expect(checks[9]!.expected.value).toEqual({ border_radius_px: 5, border_radius_min_px: 5 });
  expect(checks[12]!.expected).toEqual({ before_count: 0, after_count: 1 });
  expect(compile("@dvl 2;\n" + body).instructions).toEqual(program.instructions);
});

test("no cascade, independent conflicting claims and contradictory ranges stay visible", () => {
  const body = "@cite C5 { @state default { control { color: #fff; color: #333; width: >= 80px; width: <= 50px; } } }";
  expect(lintDesign(body).diagnostics.filter(d => d.message.includes("conflicting"))).toHaveLength(4);
  const program = compile(body);
  expect(program.claims).toHaveLength(4);
  expect(program.problems).toHaveLength(2);
  expect(lintDesign(body.replace("color: #333;", "").replace("50px", "90px")).diagnostics).toEqual([]);
});

test("one lint invocation collects errors with actionable source positions and keeps valid siblings", () => {
  const result = lintDesign(`@subjects control, answer;
@cite C5 { @state default {
  control {
    heigth: 2px; colro: #fff;
    x: unchanged;
    height 44px;
    below: anser;
    width: >= 34px;
    opacity: 3;
    text: "a ; } // /* string";
  }
} }`);
  expect(result.diagnostics).toHaveLength(6);
  expect(result.diagnostics.map(d => d.line)).toEqual([4, 4, 5, 6, 7, 9]);
  expect(result.diagnostics.slice(0, 2).map(d => d.column)).toEqual([5, 18]);
  expect(result.diagnostics[0]!.suggestion).toContain("height");
  expect(result.diagnostics[1]!.suggestion).toContain("color");
  expect(result.diagnostics[4]!.suggestion).toContain("answer");
  expect(result.diagnostics.every(d => d.suggestion.length > 0)).toBe(true);
  expect(result.rules).toBe(2);
});

test("the linked compiler reports independent property and binding errors in one run", () => {
  const bad = "@cite C5 { @state default { control { heigth: 4px; colro: #fff; } missing { height: 3px; } } }";
  expect(() => compile(bad)).toThrow(/heigth.*height[\s\S]*colro.*color[\s\S]*unknown subject missing/);
});

test("standalone and linked modules accept identical indentation, roles, literal delimiters and row scopes", () => {
  const body = `
    /* design */
    @state default {
      @cite C5 {
        @within answer 3 {
          control { color: $ink; text: "a; } // {"; }
        }
      }
    }
  `;
  expect(lintDesign(body).diagnostics[0]!.suggestion).toContain("profile");
  expect(lintDesign(body, inputs.profile).diagnostics).toEqual([]);
  const program = compile(body);
  expect(program.claims[0]!.for_each).toEqual({ subject: "answer", count: 3 });
  expect(program.claims[0]!.resolved_roles[0]!.role).toBe("ink");
  expect(program.claims[1]!.expected.text).toBe("a; } // {");
});

for (const invalid of [
  "font-family: \"Arial, serif\";", "height: 22em;", "x: unchanged;", "count: 0 -> 1;", "gap-above: 8px;",
  "pointer-events: bad;", "background-image: url(foo);", "border-style: underline;", "border-radius: -2px;",
  "center-x: control;", "color: #fff !important;", "opacity: 1.2;", "width: 1px; width: 1px;",
]) test("reject invalid declaration " + invalid, () => {
  const source = "@cite C5 { @state default { control { " + invalid + " } } }";
  expect(lintDesign(source).diagnostics.length).toBeGreaterThan(0);
  expect(() => compile(source)).toThrow();
});

test("outer semantic subject groups, surrounding whitespace, comments and CSS zero are valid on both paths", () => {
  const body = `  /* No selectors or browser bindings. */
    control, answer {
      @state default {
        @cite C2 {
          overflow-x: 0;
          font-weight: bold;
          border-width: 0;
          color: #fff; /* quote-like // ; } */
        }
      }
    }
    answer { @state advanced { @cite C5 { width: 0; } } }`;
  expect(lintDesign(body).diagnostics).toEqual([]);
  const program = compile(body);
  expect(program.claims).toHaveLength(9);
  expect(program.claims[0]!.expected.max).toBe(0);
  expect(program.claims[2]!.expected.value).toEqual({ font_weight: 700 });
});

test("malformed blocks do not hide later independent diagnostics", () => {
  const result = lintDesign(`@cite C5 {
    @state default {
      control { overflow-y: nonsense; white-space: bad; }
      answer {
        text: "unterminated
        font-size: 5%;
      }
    }
    @missing { foo { width: 3px; } }
    @state advanced { answer { background-image: url(data); } }
  }`);
  expect(result.diagnostics.map(d => d.line)).toEqual([3, 3, 5, 6, 9, 10]);
});

test("only semantic declarations infer a shared evidence kind from the linked requirements", () => {
  const host = (body: string) => compileDvl(withBinding(header + body, controlsBinding()), {
    profile: inputs.profile,
    obligations: { ...inputs.obligations, obligations: inputs.obligations.obligations.map(o => ({
      ...o, verifier_kinds: [VerifierKind.Browser],
    })) },
  });
  const design = "@cite C5 { @state default { control { height: 44px; } } }";
  const result = host(design);
  if (!result.ok) throw Error(result.error);
  expect(result.value.claims.map(c => c.verifier_kind)).toEqual([VerifierKind.Browser]);
  expect(host(design.replace("control { height: 44px; }", "@measure { control { height: 44px; } }")).ok).toBe(false);
  expect(host("@state default\n  @cite C5\n    one control\n      height: 44px").ok).toBe(false);
});

test("named styles keep independent largest and smallest corner checks", () => {
  const source = `@style corners {
  border-radius-max: 12px;
  border-radius-min: 4px;
}
@state default {
  @rule corners C5 { control { matches: corners; } }
}`;
  expect(compile(source, true).claims[0]!.expected.value).toEqual({ border_radius_px: 12, border_radius_min_px: 4 });
  expect(compile(source.replace("  border-radius-min: 4px;", ""), true).claims[0]!.expected.value).toEqual({ border_radius_px: 12 });
});

test("malformed syntax in one module cannot mask independent declarations or binding errors in another", () => {
  const source = withBinding(header + '@import "./one.dvl";\n@import "./two.dvl";', controlsBinding());
  const result = compileDvl(source, { ...inputs, resolveImport: id => ({ id, text: id === "./one.dvl"
    ? "@cite C5 { @state default { control { width 44px; colro: #333; } } }"
    : "@cite C5 { @state default { missing { height: 44px; } control { heigth: 22px; } } }",
  }) });
  if (result.ok) throw Error("invalid modules must block execution");
  expect(result.error).toContain("expected property: value");
  expect(result.error).toContain("Try color");
  expect(result.error).toContain("unknown subject missing");
  expect(result.error).toContain("Try height");
});

test("CSS keywords are case insensitive and names keep their case", () => {
  const body = '@cite C5 { @state default { control { pointer-events: visiblepainted; border-style: SOLID; font-family: "Arial"; } } }';
  expect(lintDesign(body).diagnostics).toEqual([]);
  expect(compile(body).claims.map(c => c.expected.value)).toEqual([
    { pointer_events: "visiblePainted" }, { border_style: "solid" }, { font_family_first: "Arial" },
  ]);
});

test("design errors survive invalid headers, missing bindings and other source failures", () => {
  const body = header + "@cite C5 { @state default { control { width 44px; } } }";
  const full = withBinding(body, controlsBinding());
  for (const [dvl, message] of [
    [body, "missing binding"],
    [full.replace("test-profile 1", "test-profile 99"), "profile id or version mismatch"],
    [full + "\n@bind { one control: #duplicate; }", "duplicate"],
    [full + "\n@state default { @rule bad C5 { control { matches: unknown; } } }", "unknown"],
  ] as const) {
    const compiled = compileDvl(dvl, inputs);
    const prepared = prepareRun({ dvl, ...inputs });
    if (compiled.ok || prepared.ok) throw Error("invalid designer source must block execution");
    expect(prepared.error.code).toBe("contract-unreadable");
    for (const error of [compiled.error, prepared.error.message]) {
      expect(error).toContain("expected property: value");
      expect(error).toContain(message);
    }
  }
});

test("a later unexpected statement preserves earlier diagnostics from the same import", () => {
  const source = withBinding(header + '@import "./one.dvl";', controlsBinding());
  const resolveImport = (id: string) => ({ id, text:
    "@cite C5 { @state default { control { width 44px; height: 44px; } } }\n  unexpected",
  });
  const compiled = compileDvl(source, { ...inputs, resolveImport });
  const prepared = prepareRun({ dvl: source, ...inputs, resolveImport });
  if (compiled.ok || prepared.ok) throw Error("invalid module must block execution");
  for (const error of [compiled.error, prepared.error.message]) {
    expect(error).toContain("expected property: value");
    expect(error).toContain("expected a block");
  }
});

test("a later named check cannot erase spelling corrections from a designer module", () => {
  const source = withBinding(header + '@import "./one.dvl";\n@state default { @rule bad C5 { control { matches: missing-style; } } }', controlsBinding());
  const resolveImport = (id: string) => ({ id, text:
    "@cite C5 { @state default { control { width 44px; colro: #fff; } } }",
  });
  const result = compileDvl(source, { ...inputs, resolveImport });
  if (result.ok) throw Error("invalid rules must block execution");
  expect(result.error).toContain("expected property: value");
  expect(result.error).toContain("missing-style");
  expect(result.error).toContain("Try color");
});

test("grouped assertions preserve explicit identity, units and multi-subject transitions", () => {
  const design = `@subjects control, answer;
@state default {
  @rule size C5 { @range control { width: 100px..240px; tolerance: 0.5px; } }
  @rule appearance C5 [css-visible] { @appearance control { font-weight: bold; color: #fff; } }
  @rule aligned C5 { @layout control, answer { gap-y: 4px..8px; } }
}
@from default after advance {
  @rule still C5 { @geometry control, answer { unchanged: x, y; tolerance: .5px; } }
}`;
  expect(lintDesign(design).diagnostics).toEqual([]);
  const program = compile(design);
  expect(program.claims.map(c => c.rule_id)).toEqual(["size", "appearance", "aligned", "still"]);
  expect(program.claims[0]!.expected).toMatchObject({ min: 100, max: 240, tolerance: 0.5 });
  expect(program.claims[1]!.expected.value).toEqual({ font_weight: 700, color_srgb: "#ffffff" });
  expect(program.claims[2]!.expected.relation).toMatchObject({ min_gap: 4, max_gap: 8, axis: "y" });
  expect(program.claims[3]!.expected).toMatchObject({ stable_fields: ["x", "y"], tolerance: 0.5 });
});

test("a state can mix shorthand and named assertions with the same citation and row scope", () => {
  const design = `@subjects control, answer;
@state default {
  @rule size C5 { control { width: 100px; } }
  @cite C5 {
    @within answer 2 {
      @rule named { control { color: #fff; } }
      control { height: >= 44px; }
    }
  }
}`;
  expect(lintDesign(design)).toMatchObject({ rules: 3, diagnostics: [] });
  const program = compile(design);
  expect(program.claims.map(c => c.rule_id)).toEqual(["size", "named", expect.stringContaining("control-height-")]);
  expect(program.claims.slice(1).map(c => c.for_each)).toEqual(Array(2).fill({ subject: "answer", count: 2 }));
});

test("reusable checks lint with styles, named states and per-subject expansion", () => {
  const design = `@subjects control;
@style ink { color: #333; }
@states shown: default, advanced;
@checks labels { @rule ink C5 { self { matches: ink; } } }
@each @shown { @use labels for control as target; }`;
  expect(lintDesign(design)).toMatchObject({ rules: 2, states: ["default", "advanced"], subjects: ["control"], diagnostics: [] });
  expect(compile("@dvl 2;\n" + design).claims.map(c => c.rule_id)).toEqual(["target-ink-default", "target-ink-advanced"]);
});

test("a failed named assertion does not hide independent named errors or valid siblings", () => {
  const result = lintDesign(`@state default {
  @rule typo C5 { control { heigth: 22px; } }
  @rule second C5 { @appearance control { colro: #fff; } }
  @rule ok C5 { control { width: 18px; } }
}`);
  expect(result.diagnostics.map(d => d.line)).toEqual([2, 3]);
  expect(result.diagnostics[0]!.suggestion).toContain("height");
  expect(result.diagnostics[1]!.suggestion).toContain("color");
  expect(result.rules).toBe(1);
});

test("scene names containing spaces survive state selection", () => {
  for (const name of ["sparse frames", '"sparse frames"']) {
    const result = lintDesign(`@state ${name} { @rule label C5 { control { height: >= 44px; } } }`);
    expect(result.diagnostics).toEqual([]);
    expect(result.states).toEqual(["sparse frames"]);
  }
});

test("ranges reject impossible intervals and tolerances in the wrong unit", () => {
  for (const body of ["height: 22px..3px", "count: 3; tolerance: 2px", "contrast: >= 4.5; tolerance: 1px"]) {
    const design = `@state default { @cite C5 { @range control { ${body}; } } }`;
    expect(lintDesign(design).diagnostics.length).toBeGreaterThan(0);
    expect(() => compile(design)).toThrow();
  }
});
test("declaration and selector scopes accept the same pixel tolerance", () => {
  const direct = compile("@state default { @cite C5 { control { align-top: answer ± .5px; } } }");
  const scoped = compile("@state default { @css { @cite C5 { one control { align-top: one answer ± .5px; } } } }");
  expect(scoped.instructions).toEqual(direct.instructions);
});

test("count intervals keep exact decimal boundaries without fractional count equality", () => {
  const design = "@state default { @rule cardinality C5 { @range 4 control { count: 3.99..4.01; } } }";
  expect(compile(design).claims[0]!.expected).toEqual({ measurement: "resolved_count", unit: "count", min: 3.99, max: 4.01, tolerance: 0 });
  expect(() => compile(design.replace("3.99..4.01", "3.99"))).toThrow("invalid count");
  expect(() => compile(design.replace("3.99..4.01", "3.1..3.8"))).toThrow("whole count");
});
test("citations use @cite in selector scopes too", () => {
  const source = "@state default { @css { .row { C5 height: >= 44px; } } }";
  expect(() => compile(source)).toThrow("@cite");
});

test("all thirteen assertion families infer evidence subjects without bindings, selectors or rule IDs", () => {
  const design = `@cite C1 {
  @state ready {
    @range toolbar { height: 44px..64px; }
    @appearance caption { font-size: 12px; color: #545454; }
    @layout label, input { gap-y: 4px..8px; }
    @element button { contents: sequence("Save", "now"); }
    @text message { text: "Save"; normalize-whitespace: true; }
    @within items 3 {
      @line {
        tolerance: 0.5px;
        parts: lead, title, trail;
        in-order: C1;
        even-gaps: C1;
        equal: C1 height of lead, trail;
        unclaimed: on-one-line, starts-at, gives-way, nearer-than, hides-only-when-not-fit;
      }
    }
    @outline { of: card; exact: title "Quarterly plan"; exact: "due"; some-text: due; }
    @accessibility {
      of: tools;
      toolbar {
        name: exact "Formatting";
        button { name: exact "Bold"; pressed: true; children: none; }
        button: exact "Italic";
        text: word record body.name;
      }
    }
    @region { of: summary; is: first, last; }
    @same-as undo, redo { state: other; unchanged: x, y; tolerance: 0.5px; }
  }
  @from ready after submit {
    @geometry save, cancel { unchanged: x, y; tolerance: 0.5px; }
    @attribute button { aria-expanded: changed; }
    @presence absent mark { count: 0 -> 1; }
  }
}`;
  const lint = lintDesign(design);
  expect(lint.diagnostics).toEqual([]);
  expect(lint.rules).toBe(13);
  expect(lint.actions).toEqual(["submit"]);
  expect(lint.states).toEqual(["ready", "other"]);
  expect(lint.subjects.sort()).toEqual([
    "toolbar", "caption", "label", "input", "button", "message", "save", "cancel", "mark", "items", "card",
    "title", "due", "tools", "summary", "first", "last", "undo", "redo", "lead", "trail",
  ].sort());
});

test("lint rejects absent comparisons and unfounded visibility marks before binding", () => {
  const source = `@state default { @cite C5 {
    @same-as absent control { state: advanced; }
    @outline { of: control; some-text: answer where-shown 2; }
  } }`;
  const result = lintDesign(source);
  expect(result.diagnostics.map(d => d.line)).toEqual([2, 3]);
  expect(result.diagnostics[0]!.message).toContain("absent");
  expect(result.diagnostics[1]!.message).toContain("where it shows");
  expect(result.rules).toBe(0);
  const valid = source.replace("absent control", "control").replace("@outline", "answer { visible: true; } @outline");
  expect(lintDesign(valid)).toMatchObject({ rules: 3, diagnostics: [] });
});

test("every invalid appearance property receives a correction and source position", () => {
  const source = `@state default { @cite C5 {
  @appearance control { colro: #fff; heigth: 44px; }
  answer { text: "Next"; }
} }`;
  const result = lintDesign(source);
  expect(result.diagnostics.map(d => d.column)).toEqual([25, 38]);
  expect(result.diagnostics[0]!.suggestion).toContain("color");
  expect(result.diagnostics[1]!.suggestion).toContain("height");
  expect(result.rules).toBe(1);
  expect(() => compile(source)).toThrow(/colro.*color[\s\S]*heigth.*height/);
});

test("the element group and simple subject use identical visible sequence semantics", () => {
  const group = '@state default { @cite C5 { @element answer { contents: sequence("A", "·", "B"); } } }';
  const direct = group.replace("@element ", "");
  expect(compile(group).instructions).toEqual(compile(direct).instructions);
  expect(() => compile(group.replace('"A"', '""'))).toThrow("non-empty");
});

test("a missing style reference cannot hide independent appearance typos", () => {
  const design = `@state default { @cite C5 {
    @appearance control {
      heigth: 20px;
      matches: missing;
      colro: red;
    }
  } }`;
  const issues = lintDesign(design).diagnostics;
  expect(issues.map(issue => issue.line)).toEqual([3, 4, 5]);
  expect(issues[1]!.suggestion).toContain("@style");
  expect(() => compile(design)).toThrow(/heigth[\s\S]*unknown style missing[\s\S]*colro/);
});

test("grouped CSS reports bad tolerances, role references and spelling independently", () => {
  const design = `@state default { @cite C5 {
    @appearance control {
      heigth: 20px;
      matches: $missing;
      tolerance: wrong;
      colro: red;
    }
  } }`;
  const issues = lintDesign(design).diagnostics;
  expect(issues.map(issue => issue.line)).toEqual([3, 4, 5, 6]);
  expect(issues[0]!.suggestion).toContain("@range");
  expect(issues[1]!.suggestion).toContain("profile");
  expect(issues[2]!.suggestion).toContain("tolerance");
  expect(issues[3]!.suggestion).toContain("color");
  expect(() => compile(design)).toThrow(/heigth[\s\S]*missing[\s\S]*tolerance[\s\S]*colro/);
});

test("a missing profile role alone invalidates the individual appearance claim", () => {
  const program = compile(`@state default {
    @rule unavailable C5 { @appearance control { matches: $missing; } }
    @rule healthy C5 { answer { height: 44px; } }
  }`);
  expect(program.claims).toHaveLength(2);
  expect(program.problems).toEqual([expect.objectContaining({ rule_id: "unavailable" })]);
});

test("a repeated match preserves the first role diagnostic and equivalent tolerances keep their IDs", () => {
  const source = (body: string) => `@state default { @cite C5 { @appearance control { ${body} } } }`;
  const lint = lintDesign(source("matches: $missing; matches: $ink; colro: red;"), inputs.profile);
  expect(lint.diagnostics.map(issue => issue.message)).toEqual([
    expect.stringContaining("unknown profile role $missing"),
    expect.stringContaining("duplicate expectation"),
    expect.stringContaining("unknown style property"),
  ]);
  const id = (value: string) => compile(source("font-size: 12px; tolerance: " + value + ";")).claims[0]!.rule_id;
  expect(id(".5px")).toBe(id("0.50px"));
});

test("a nested content assertion inherits exactly one subject and keeps its rule identity", () => {
  const wrap = (body: string) => "@cite C5 { @state default { " + body + " } }";
  for (const [name, contents] of [["outline", 'exact: "Save";'], ["accessibility", 'button: exact "Save";'], ["region", "is: answer;"]]) {
    const explicit = "@" + name + " { of: control; " + contents + " }";
    const nested = "control { @" + name + " { " + contents + " } }";
    const expected = compile(wrap(explicit)).claims;
    expect(lintDesign(wrap(nested)).diagnostics).toEqual([]);
    expect(compile(wrap(nested)).claims).toEqual(expected);
    expect(compile(wrap("control { " + explicit + " }")).claims).toEqual(expected);
    expect(lintDesign(wrap("answer { " + explicit + " }")).diagnostics[0]?.message).toContain("answer");
    for (const ambiguous of ["every control", "control, answer"]) {
      expect(lintDesign(wrap(ambiguous + " { " + explicit + " }")).diagnostics[0]?.message).toContain("single");
    }
  }
});

test("an outer scope can restate a matching local option but cannot override a different one", () => {
  const scoped = (opts: string) => `@cite C5 { @desktop { @measure { @state default { ${opts} control { height: >= 44px; } } } } }`;
  expect(compile(scoped("where: desktop; verify: measure;")).claims).toEqual(compile(scoped("")).claims);
  for (const wrong of ["where: mobile;", "verify: browser;", "where: desktop; where: desktop;"]) {
    expect(lintDesign(scoped(wrong)).diagnostics[0]?.message).toContain("repeated option");
  }
});

test("a misplaced expansion suggests the state list instead", () => {
  const report = lintDesign("@cite C5 { @each a, b { control { height: 44px; } } }");
  expect(report.diagnostics[0]?.suggestion).toContain("@state a, b");
});

test("a pixel tolerance on a measured property has the same bounds as a range block", () => {
  const source = (body: string) => "@cite C5 { @state default { " + body + " } }";
  for (const key of ["height", "width", "content-width", "overflow-x"]) {
    const simple = compile(source(`control { ${key}: <= 288px ± 0.5px; }`));
    const full = compile(source(`@range control { ${key}: <= 288px; tolerance: 0.5px; }`));
    expect(simple.claims[0]!.expected).toEqual(full.claims[0]!.expected);
    expect(simple.claims[0]!.expected).toMatchObject({ max: 288, tolerance: 0.5 });
  }
  for (const bad of ["height: 20px ± 1", "height: 20px ± -1px", "count: 1 ± 1px", "contrast: 4.5 ± 1px"]) {
    expect(lintDesign(source("control { " + bad + "; }")).diagnostics).not.toEqual([]);
  }
});

test("intent shorthands retain both edges, axes and distinct text capabilities", () => {
  const program = compile(`@cite C5 {
    @from default after advance { control { movement: unchanged ± 0.5px; } }
    @state default {
      control { span-x: answer ± 0.5px; content: exact "Open"; }
      answer { visible-text: word "Save"; }
    }
  }`);
  expect(program.claims).toHaveLength(6);
  expect(new Set(program.claims.map(c => c.rule_id)).size).toBe(6);
  expect(program.claims.filter(c => c.rule_id.startsWith("outline-")).map(c => String(c.capability_required)).sort()).toEqual(["css-visible","visible-text"]);
  const outline = lintDesign(`@cite C5 { @state open { body { content-order: location, code, note; } } }`);
  expect(outline.diagnostics).toEqual([]);
  expect(outline.subjects).toEqual(["body", "location", "code", "note"]);
});

test("intent declarations refuse ambiguous peers, missing endpoints and conflicting text evidence", () => {
  const { diagnostics } = lintDesign(`@cite C5 { @state open {
    capability: visible-text;
    every item { content: exact "Go"; }
    item { span-x: left to; content: word "Go"; content-order: title, ; }
  } }`);
  expect(diagnostics).toHaveLength(4);
});

test("paired state and row scopes expand exactly like explicit blocks, without a Cartesian product", () => {
  const body = 'answer { inside: control; }';
  const shorthand = compile(`@cite C5 { @rows default within control 1, advanced within answer 2 { ${body} } }`);
  const long = compile(`@cite C5 {
    @state default { @within control 1 { ${body} } }
    @state advanced { @within answer 2 { ${body} } }
  }`);
  expect(shorthand.claims).toHaveLength(2);
  expect(shorthand.claims.map(c => c.rule_id)).toEqual(long.claims.map(c => c.rule_id));
  expect(shorthand.claims.map(c => c.for_each)).toEqual(long.claims.map(c => c.for_each));
  expect(shorthand.instructions).toEqual(long.instructions);
  for (const row of ["a within x 0", "a within x 1, a within x 1", "a within x", "a within x 1,"]) {
    expect(lintDesign(`@cite C1 { @rows ${row} { ${body} } }`).diagnostics[0]?.message).toContain("unique");
  }
});

test("literal content and visible text default to exact matching without changing their capabilities", () => {
  for (const key of ["content", "visible-text"]) {
    const rule = (mode: string) => compile(`@cite C5 { @state default { control { ${key}: ${mode}"Next"; } } }`);
    const explicit = rule("exact ");
    expect(rule("").instructions).toEqual(explicit.instructions);
    expect(rule("").claims.map(c => c.rule_id)).toEqual(explicit.claims.map(c => c.rule_id));
  }
});

test("a repeated state and row cannot specify two different counts", () => {
  const result = lintDesign('@cite C5 { @rows default within item 1, default within item 2 { control { height: 44px; } } }');
  expect(result.diagnostics[0]?.message).toContain("unique");
});

test("correction examples match the property grammar, not a pixel value for a subject", () => {
  for (const [source, hint] of [
    ['@state open { answer { span-x: 8px; } }', 'span-x: first to last'],
    ['@state open { @rows open within item 1 { answer { above: control; } } }', '@cite C1 { @rows'],
  ]) {
    const issue = lintDesign('@cite C1 { ' + source + ' }').diagnostics[0];
    expect(issue?.suggestion).toContain(hint!);
  }
});

test("an action owns the destination and a closed list requires nonempty parts", () => {
  for (const bad of ["@to next;", "to: next;"]) {
    const r = lintDesign(`@cite C1 { @from ready after expand { ${bad} title { x: unchanged; } } }`);
    expect(r.diagnostics[0]?.suggestion).toContain("destination");
  }
  const r = lintDesign('@cite C1 { @state open { part { content: nonempty; } } }');
  expect(r.diagnostics[0]?.suggestion).toContain("content-order");
});

test("repair a plural part inside an existing row without changing its binding", () => {
  for (const declaration of ["content: exact record title", "above: body", "gap-above: 8px from body", "spans: body, badge"]) {
    const source = `@cite C1 { @state ready { @within items 1 { every label { ${declaration}; } } } }`;
    const failure = lintDesign(source).diagnostics[0];
    expect(failure?.message).toContain("replace 'every label' with 'one label'");
    expect(lintDesign(source.replace("every label", "one label")).diagnostics).toEqual([]);
  }
});

const actions = (mode: string) => compile(`@cite C5 { @browser { @state default {
  control { @accessibility {
    ${mode}
    toolbar { button: exact "Retry"; button: exact "Cancel"; }
  } }
} } }`).claims[0]!;

test("accessibility lists default to exact at the root and every listed child group", () => {
  const rule = actions("");
  expect(rule.expected).toEqual(actions("match: exact;").expected);
  expect(claimsOf(rule)).toContain("group count");
  expect(claimsOf(rule)).toContain("child count at 1");
});

test("subset allows siblings at both levels but still checks names, multiplicity and order", () => {
  const subset = actions("match: subset;");
  expect(claimsOf(subset)).toHaveLength(3);
  const verdict = (rule: typeof subset, aria: string) => textVerdict(judgeText([
    ariaRule({ ...rule.expected.aria_outline, of: "panel" }),
  ], {
    snapshots: [textSnapshot({ panel: [{ text: "", aria }] })],
    readings: { "T:C1": 'The toolbar offers "Retry" and "Cancel".' },
  }));
  const good = '- toolbar:\n  - button "Retry"\n  - button "Cancel"';
  for (const tree of [good + '\n- button "More"', good.replace('  - button "Cancel"', '  - button "More"\n  - button "Cancel"')]) {
    expect(verdict(subset, tree)).toBe(InstanceState.Pass);
    expect(verdict(actions(""), tree)).toBe(InstanceState.Fail);
  }
  for (const tree of [good.replace("Retry", "Retry later"), good.replace("Cancel", "Retry"),
    '- toolbar:\n  - button "Cancel"\n  - button "Retry"', '- toolbar:\n  - button "Retry"']) {
    expect(verdict(subset, tree)).toBe(InstanceState.Fail);
  }
});

test("accessibility lists reject invalid, duplicate and conflicting modes", () => {
  for (const mode of ["match: extras;", "match: exact; match: exact;", "match: subset; match: exact;", "match: subset; match: subset;"])
    expect(() => actions(mode)).toThrow(/match: exact.*match: subset/);
});
