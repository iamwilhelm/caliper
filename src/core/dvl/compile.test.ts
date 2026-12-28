import { sha256Hex } from "../identity";
import { prepareFixture, compileFixture } from "../test-binding";
import { prepareRun } from "../evaluate/prepare-run";
import { compileDvl } from "./compile";
import { expect, test } from "bun:test";
import { LoadedEditKind } from "../edits/edits-schema";
import { ActionKind } from "../schema/binding-schema";
import { CardinalityKind, SetupStepKind, VerifierKind } from "../enums";
import { readInputs } from "./program";
import { controlsBinding, controlsObligations, profileV1, controlSnapshot, element, resolved } from "../test-support";
import { evaluateNumericRange } from "../operators/numeric-range";
import { OutcomeKind } from "../operators/outcome";

const inputs = {
  binding: controlsBinding(), profile: profileV1(),
  obligations: { ...controlsObligations(), obligations: controlsObligations().obligations.map((o) => ({
    ...o, source_revision: "r1", verifier_kinds: [VerifierKind.Browser, VerifierKind.Measure],
  })) },
};
const head = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 Proposed;
  revision: r1;
  profile: test-profile 1;
}
`;
test("structured operators compile one instruction per claim, with no last-write-wins", () => {
  const source = head + `@rule height {
  verify: measure;
  capability: layout-box;
  cite: "DSB-9200:C5" "r1";
  in: "default";
  fixture: "faithful";
  where: "mobile";
  @operator numeric-range@1 control {
    measurement: "rect.height";
    min: 44;
    unit: "css-px";
    tolerance: 0;
  }
}`;
  const compiled = compileFixture(source, inputs);
  if (!compiled.ok) throw Error(compiled.error);
  expect(readInputs(compiled.value,compiled.value.claims[0]!.instruction)).toEqual([expect.objectContaining({subject:"control",field:"rect"})]);
  expect(compileFixture(source.replace("min: 44;", "min: 44; min: 20;"), inputs).ok).toBe(false);
  expect(compileFixture(source.replace("control {", "contrlo {"), inputs))
    .toMatchObject({ ok: false, error: expect.stringMatching(/^line 7 .*unknown subject contrlo/) });
  expect(compileFixture(source.replace('"r1"','"stale"'), inputs).ok).toBe(false);
  expect(compileFixture(source.replace('"default"','"typo"'), inputs).ok).toBe(false);
  expect(compileFixture(source + "\n" + source.slice(head.length), inputs).ok).toBe(false);
});

const plain = `@style plain {
  border-width: 0px;
  background-color: transparent;
  font-size: 12px;
}
`;
const target = `@state default {
  @rule type C5 { every control { matches: plain with color $ink; } }
}`;

test("explicit style composition, named state groups and multi-clause expansion preserve identity", () => {
  const prepared = prepareFixture({ ...inputs, dvl: head.replace("profile:", "fixture: faithful; profile:") + plain + `
@style label {
  use: plain;
  font-weight: 500;
}
@states both: default, advanced;
@state @both {
  @rule type C5,C2 { every control { matches: label with color $ink; } }
}` });
  if (!prepared.ok) throw Error(prepared.error.message);
  expect(prepared.value.program.refusals).toEqual([]);
  const contract = prepared.value.program;
  expect(contract.claims).toHaveLength(2);
  expect(contract.claims[0]).toMatchObject({
    applicability: { fixture_id: "faithful", states: ["default", "advanced"], where: "all" },
    subjects: [{ semantic_id: "control", cardinality: { kind: "at-least-one" } }],
    expected: { value: { border_width_max_px: 0, background_color_srgb: "#000000/0", font_size_px: 12, font_weight: 500, color_srgb: "#402900" } },
  });
  expect(contract.claims[0]!.instruction).toBe(contract.claims[1]!.instruction);
  expect(contract.claims.map((r) => [r.rule_id, r.source_obligation_id])).toEqual([["type", "DSB-9200:C5"], ["type", "DSB-9200:C2"]]);
});

test("a transition takes its destination from the binding, and a rendered bound takes its value from the profile", () => {
  const result = compileFixture(head + `
@from default after advance {
  @rule absent C5 { answer { count: stays 0; } }
}
@state default {
  where: mobile;
  @rule height C2 { control { height: >= $touch-target-min-mobile; } }
}
@state default {
  @rule marks C2 { control { drawn-marks: >= 1; } }
}`, inputs);
  if (!result.ok) throw Error(result.error);
  expect(result.value.claims[0]).toMatchObject({ operator: { id: "presence-transition" },
    applicability: { transition: { from: "default", action_id: "advance", to: "advanced" } },
    expected: { before_count: 0, after_count: 0 } });
  expect(result.value.claims[1]?.expected).toEqual({ measurement: "rect.height", unit: "css-px", min: 44, tolerance: 0 });
  expect(result.value.claims[2]?.expected).toEqual({ measurement: "drawn_marks", unit: "count", min: 1, tolerance: 0 });
});

test("text and relations keep subject order, units, tolerance, and the required evidence", () => {
  const result = compileFixture(head + `
@state default {
  @rule position C5 { control { above: answer 4px ± 0.5px; } }
}
@state default {
  @rule label C2 { control { text: "Next"; } }
}
@state default {
  @rule ink C2 { every answer { color: $ink; } }
}`, inputs);
  if (!result.ok) throw Error(result.error);
  expect(result.value.claims[0]).toMatchObject({ subjects: [{ semantic_id: "control" }, { semantic_id: "answer" }],
    expected: { relation: { kind: "order", axis: "y", before: "control", after: "answer", min_gap: 4 }, tolerance: 0.5, unit: "css-px" } });
  expect(result.value.claims[1]).toMatchObject({ capability_required: "visible-text", expected: { text: "Next" } });
  expect(result.value.claims[2]?.expected.value).toEqual({ color_srgb: "#402900" });
});

test("an attribute transition plans just the named attribute on both sides", () => {
  const result = compileFixture(head + `@rule changed {
  verify: browser;
  capability: presence;
  cite: "DSB-9200:C5" "r1";
  transition: {"from":"default","action_id":"advance","to":"advanced"};
  fixture: "faithful";
  where: "mobile";
  @operator attribute-transition@1 control {
    attribute-name: "aria-expanded";
    attribute-change: "changed";
  }
}`, inputs);
  if (!result.ok) throw Error(result.error);
  expect(readInputs(result.value, result.value.claims[0]!.instruction).map(r => [r.side,r.field]).sort()).toEqual([["after","attribute:aria-expanded"],["before","attribute:aria-expanded"]]);
});

test("an attribute transition needs a singular subject before collecting either side", () => {
  for (const cardinality of ["one", "1", "2", "every", "absent"]) {
    const result = compileFixture(head + `@from default after advance {
  @rule changed C5 { @attribute ${cardinality} control { aria-expanded: unchanged; } }
}
@state default {
  @rule height C2 { control { height: >= 44px; } }
}`, inputs);
    if (!result.ok) throw Error(result.error);
    const singular = cardinality === "one" || cardinality === "1";
    expect(result.value.problems).toEqual(singular ? [] : [expect.objectContaining({ rule_id: "changed" })]);
    const [transition, sibling] = result.value.claims;
    expect(readInputs(result.value, transition!.instruction)).toHaveLength(singular ? 2 : 0);
    expect(readInputs(result.value, sibling!.instruction)).toHaveLength(1);
  }
});

test("a group spanning two fixture documents needs explicit fixture selection", () => {
  const binding = controlsBinding({ states: inputs.binding.states.map((s) => s.state_id === "default" ? s : {
    ...s, setup: [{ kind: SetupStepKind.Navigate, fixture_id: "other" }],
  }) });
  const dvl = head + plain + "@states all: default, advanced;\n" + target.replace("@state default", "@state @all");
  expect(compileFixture(dvl, { ...inputs, binding })).toMatchObject({ ok: false, error: expect.stringContaining("multiple fixtures") });
  const explicit = compileFixture(dvl.replace("@state @all {", "@state @all { fixture: other;"), { ...inputs, binding });
  if (!explicit.ok) throw Error(explicit.error);
  expect(explicit.value.claims[0]?.applicability.fixture_id).toBe("other");
});

test("explicit composition treats the minimum and maximum border widths as one property", () => {
  const profile = { ...inputs.profile, roles: { ...inputs.profile.roles,
    card: { ...inputs.profile.roles.ink!, value: { border_width_px: 2 } },
  } };
  const compile = (lines: string) => compileFixture(head + "@style plain { " + lines + " }" + target, { ...inputs, profile });
  for (const lines of ["  use: $card;\n  border-width: 0px", "  border-width: 0px\n  use: $card;"]) {
    expect(compile(lines)).toMatchObject({ ok: false, error: expect.stringContaining("duplicate border-width") });
  }
  const single = compile("  border-width: 2px");
  if (!single.ok) throw Error(single.error);
  expect(single.value.claims[0]?.expected.value).toMatchObject({ border_width_px: 2, border_width_max_px: 2 });
});

test("a count judges zero, one and two matches numerically", () => {
  const result = compileFixture(head + "@state default { @rule counted C5 { control { count: 1; } } }", inputs);
  if (!result.ok) throw Error(result.error);
  const rule = resolved(result.value.claims[0]!);
  const judge = (n: number) => evaluateNumericRange(rule, controlSnapshot(...Array.from({ length: n }, () => element()))).kind;
  expect([judge(0), judge(1), judge(2)]).toEqual([OutcomeKind.Violated, OutcomeKind.Satisfied, OutcomeKind.Violated]);
});

test("a positive count can identify a present subject by text while zero still requires a structural locator", () => {
  const binding = controlsBinding({ subjects: inputs.binding.subjects.map(subject => subject.semantic_id === "control"
    ? { ...subject, locator: 'button[aria-label="Saved"]' } : subject) });
  const count = (value: number) => ({ value, unit: "count", source: inputs.profile.roles.ink!.source });
  const profile = { ...inputs.profile, roles: { none: count(0), single: count(1) } };
  const check = (comparison: string) => {
    const scope = comparison.startsWith("stays") ? "@from default after advance" : "@state default";
    const result = compileFixture(head + `${scope} { @rule counted C5 { control { count: ${comparison}; } } }`, { ...inputs, binding, profile });
    if (!result.ok) throw Error(result.error);
    expect(result.value.problems).toEqual([]);
    return result.value.refusals.map(r => r.code);
  };
  for (const comparison of ["= 1", "> 0", ">= 2", "stays 1", "= $single"]) expect(check(comparison)).toEqual([]);
  for (const comparison of ["= 0", "< 1", "<= 0", "stays 0", "= $none"]) expect(check(comparison)).toEqual(["binding:text-test-on-absent"]);
});

for (const [name, source, message] of [
  ["direct duplicates", plain.replace("}", "  font-size: 13px; }") + target, "duplicate font_size_px"],
  ["overrides through reuse", plain + "@style second { use: plain; use: plain; }" + target, "duplicate"],
  ["inline override", plain.replace("}", "  color: #111; }") + target, "duplicate color_srgb"],
  ["unknown role", plain + target.replace("$ink", "$nope"), "unknown profile role"],
  ["unknown state", plain + target.replace("default", "nope"), "unknown state"],
  ["unknown subject", plain + target.replace("control", "nope"), "unknown subject"],
  ["stale revision", plain + target.replace("C5", "C5@r0"), "stale revision"],
  ["units", plain.replace("12px", "12em") + target, "in px"],
  ["unsupported CSS", plain.replace("font-size", "height") + target, "unknown style property"],
  ["silent trailing input", plain + target + "\n  extra;", "expected a block"],
  ["empty body", "@state default {}", "empty"],
  ["wrong cardinality", "@state default { @rule type C5 { answer { count: 0.5; } } }", "invalid count"],
] as const) test("refuses " + name + " at its source line", () => {
  const result = compileFixture(head + source, inputs);
  if (result.ok) throw Error("expected rejection");
  expect(result.error).toMatch(/^line \d+/);
  expect(result.error).toContain(message);
});

test("two obligations share a typed height projection and retain their distinct claim sites", () => {
  const result = compileFixture(head + `@state default {
  @rule tall C5,C2 { control { height: >= $touch-target-min-mobile; } }
}
@state advanced {
  fixture: faithful;
  @rule bound C5 { control { height: <= 64px; } }
}`, inputs);
  if (!result.ok) throw Error(result.error);
  const { instructions, claims } = result.value;
  expect(claims).toHaveLength(3);
  expect(claims[0]!.instruction).toBe(claims[1]!.instruction);
  expect(claims[2]!.instruction).not.toBe(claims[0]!.instruction);
  expect(instructions.filter(i => i.op === "measure")).toHaveLength(1);
  expect(claims[0]!.span).toEqual({start:8,end:8});
  expect(claims[0]!.resolved_roles).toEqual([{ role:"touch-target-min-mobile", value:44 }]);
});

test("compiled values and citation metadata cannot change between captures", () => {
  const caller = { ...inputs, profile: profileV1(), binding: controlsBinding(), obligations: structuredClone(inputs.obligations) };
  const result = compileFixture(head + "@state default { @rule height C5 { control { height: >= $touch-target-min-mobile; } } }", caller);
  if (!result.ok) throw Error(result.error);
  const program = result.value;
  expect(Object.isFrozen(program.instructions[0])).toBe(true);
  expect(Object.isFrozen(program.claims[0]!.resolved_roles)).toBe(true);
  expect(Object.isFrozen(program.obligations.obligations)).toBe(true);
  expect(Object.isFrozen(caller.obligations.obligations)).toBe(false);
  const range = program.instructions.find(op => op.op === "assert.range");
  expect(range).toMatchObject({ bounds: { min: 44, tolerance: 0 } });
  expect(range).not.toHaveProperty("expected");
});

test("style provenance follows references through composition, independent of spacing", () => {
  const compiled = compileFixture(head + `@style text {
  color:$ink;
}
@style badge {
  use: text;
}
@state default {
  @rule badge C5 { control { matches: badge; } }
}
@state default {
  @rule other C2 { control { matches: $control-mono with opacity 1; } }
}`, inputs);
  if (!compiled.ok) throw Error(compiled.error);
  expect(compiled.value.claims.map(claim => claim.resolved_roles.map(r => r.role))).toEqual([["ink"], ["control-mono"]]);
});

const oneFile = head + `@binding control-page for calibration {
  inventory: main;
  readiness: app-ack-stable:v1 3000ms;
}
@bind {
  control: main > button:is(.label, .active),
    [aria-label="one = two"];
  exactly 2 rows: [data-row];
}
@scene ready {
  navigate: faithful;
  confirm: control count 1;
}
@scene hover { confirm: control text "Click me."; }
@action point { hover: control; to: hover; }
@action tab { keys: Tab; to: ready; }
@states front: ready;
@state @front { @rule control-height C5 { control { height: >= 44px; } } }
@defect small for C5 in ready {
  builds: "Shorter button";
  script: """// Intentional comment

if (true) {
  document.querySelector('button').style.height = "10px";
}""";
}
`;
const shared = { profile: inputs.profile, obligations: inputs.obligations };

test("a DVL case resolves locators, confirmations, and defects in memory", () => {
  const parsed = prepareRun({ ...shared, dvl: oneFile });
  if (!parsed.ok) throw Error(parsed.error.message);
  const { binding, program, inlineEdits } = parsed.value;
  expect(binding.subjects[0]?.locator).toBe('main > button:is(.label, .active), [aria-label="one = two"]');
  expect(binding.subjects[1]?.expected_cardinality).toEqual({ kind: CardinalityKind.Exactly, n: 2 });
  expect(binding.actions[1]?.action).toEqual({ kind: ActionKind.Keys, keys: "Tab" });
  expect(binding.states[1]).toMatchObject({ setup: [], readiness: { policy_id: "app-ack-stable:v1", timeout_ms: 3000 }, confirmation: { subject: "control", text: "Click me." } });
  expect(program.claims[0]?.span).toEqual({ start: 24, end: 24 });
  expect(inlineEdits?.edits[0]).toMatchObject({ kind: "runnable", edit: {
    cites: { id: "DSB-9200:C5", revision: "r1" }, body: {
      kind: "script", script: `// Intentional comment

if (true) {
  document.querySelector('button').style.height = "10px";
}`,
    },
  } });
});

test("click offsets are a pair of unsigned CSS pixel distances from the subject's padding edge", () => {
  const parse = (action: string) => prepareRun({ ...shared, dvl: oneFile.replace("hover: control;", action.replace(" ", ": ") + ";") });
  const click = parse("click control at 0px 12px");
  if (!click.ok) throw Error(click.error.message);
  expect(click.value.binding.actions[0]?.action).toEqual({ kind: ActionKind.Click, subject: "control", position: { x: 0, y: 12 } });
  for (const invalid of ["click control at 1px", "click control at 1px -1px", "click control at 2px 0", "hover control at 2px 3px"])
    expect(parse(invalid).ok).toBe(false);
});

test("inline declaration errors identify the offending source line before collection", () => {
  for (const [before, after, line, reason] of [
    ["confirm: control count 1", "confirm: wrong count 1", 18, "wrong"],
    ["hover: control", "hover: missing", 21, "missing"],
    ["to: ready", "to: other", 22, "other"],
    ["exactly 2 rows", "exactly 2 control", 14, "duplicate"],
    ["app-ack-stable:v1", "misspelled", 9, "readiness"],
    ["3000ms", "0ms", 9, "readiness"],
    ["exactly 2", "exactly 0", "14, column 3", "exactly"],
  ] as const) {
    const result = prepareRun({ ...shared, dvl: oneFile.replace(before, after) });
    if (result.ok) throw Error("accepted " + after);
    expect(result.error.message).toContain("line " + line + (typeof line === "number" ? " (" : ":"));
    expect(result.error.message).toContain(reason);
  }
});

test("a program-only compile refuses an invalid inline edit while preparation keeps its siblings", () => {
  const source = oneFile + `
@defect missing-state for C5 in missing {
  builds: "Unknown state";
  css: "button { height: 8px; }";
}
`;
  const prepared = prepareRun({ ...shared, dvl: source });
  if (!prepared.ok) throw Error(prepared.error.message);
  const edits = prepared.value.inlineEdits?.edits;
  expect(edits?.map(e => e.kind)).toEqual([LoadedEditKind.Runnable, LoadedEditKind.Broken]);
  const compiled = compileDvl(source, shared);
  expect(compiled).toEqual({ ok: false, error: expect.stringMatching(/^line \d+: the state missing/) });
});

test("every malformed inline defect keeps its own diagnostic and leaves valid siblings intact", () => {
  const defect = (id: string, body: string) => `@defect ${id} for C5 in ready {\n${body}\n}`;
  const good = '  builds: "Smaller button";\n  css: "button { height: 8px; }";';
  const broken = [
    ["unknown", defect("unknown", good).replace("C5", "C404"), 0, "C404"],
    ["typo", defect("typo", '  build: "Typo";\n  css: "body {}";'), 1, "builds"],
    ["missing", defect("missing", '  builds: "Empty";'), 0, "css or script"],
    ["second", defect("second", good + '\n  script: "alert()";'), 3, "one css or script"],
    ["header", defect("header", good).replace("for C5", "C5"), 0, "expected defect"],
    [null, defect("", good).replace("  for C5 in ready", ""), 0, "expected defect"],
    ["empty", defect("empty", '  builds: "No code";\n  script: "  ";'), 2, "script"],
    ["invalid", defect("invalid", good).replace("in ready", "in nowhere"), 0, "nowhere"],
    ["twins", defect("twins", good), 0, "more than once"],
    ["twins", defect("twins", '  builds: "Broken twin";\n  css: "";'), 2, "css"],
    ["bad-ref", defect("bad-ref", good).replace("C5", "C5@"), 0, "clause"],
    ["bad-header", defect("bad-header", good), 0, "more than once"],
    ["bad-header", defect("bad-header", good).replace(" in ready", ""), 0, "expected defect"],
  ] as const;
  let dvl = oneFile;
  const expected = broken.map(([edit_id, block, offset, message]) => {
    const line = dvl.split("\n").length + offset;
    dvl += block + "\n";
    return { kind: LoadedEditKind.Broken, edit_id, error: expect.stringMatching(new RegExp(`^line ${line}: .*${message}`)) };
  });
  dvl += defect("last", good);
  const prepared = prepareRun({ ...shared, dvl });
  if (!prepared.ok) throw Error(prepared.error.message);
  const edits = prepared.value.inlineEdits?.edits;
  expect(edits).toMatchObject([
    { kind: LoadedEditKind.Runnable, edit: { edit_id: "small" } },
    ...expected,
    { kind: LoadedEditKind.Runnable, edit: { edit_id: "last" } },
  ]);
  expect(edits?.[2]).toMatchObject({ state: "ready", cites: { id: "DSB-9200:C5", revision: "r1" } });
  expect(prepared.value.program.claims.map(c => c.rule_id)).toEqual(["control-height"]);
  expect(compileDvl(dvl, shared)).toEqual({ ok: false, error: expect.stringContaining("C404") });
});

test("defect revisions are carried even when different from the revision required of a rule", () => {
  const dvl = oneFile.replace("defect small for C5", "defect small for C5@older");
  const prepared = prepareRun({ ...shared, dvl });
  if (!prepared.ok) throw Error(prepared.error.message);
  expect(prepared.value.inlineEdits?.edits[0]).toMatchObject({
    kind: LoadedEditKind.Runnable, edit: { cites: { id: "DSB-9200:C5", revision: "older" } },
  });
  expect(compileDvl(dvl, shared).ok).toBe(true);
  expect(compileDvl(dvl.replace("control-height C5", "control-height C5@older"), shared))
    .toEqual({ ok: false, error: expect.stringContaining("stale revision") });
});

test("library callers cannot supply a second binding source or revive JSON-only bindings", () => {
  for (const dvl of [oneFile, head]) {
    const caller = { ...shared, dvl, binding: controlsBinding() };
    expect(prepareRun(caller)).toMatchObject({ ok: false, error: { code: "binding-invalid" } });
    expect(compileDvl(dvl, caller)).toEqual({ ok: false, error: expect.stringContaining("binding in DVL") });
  }
});

test("declarative defects resolve subjects once, keep media constraints, and isolate malformed siblings", () => {
  const changes = [
    "@media (max-width: 767px) { rows:hover { height: 10px; color: var(--ink,#112233); } }",
    "rows { remove: true; }",
    'rows { text: "Hello, world!"; }',
    'rows { role: "button"; tabindex: "0"; }',
    "roes { height: 1px; }",
    "rows { height: 10; }",
    "rows { width: 2px; width: 3px; }",
    "rows { padding-left: 3px; padding: 1px; }",
    "rows { background: #fff; background-color: #000; }",
    "rows { inset: 0; left: 1px; }",
    "rows { background: url(https://example.com); }",
    "rows { color: #123456 } body { display: none }",
    "rows { no-such-property: 2px; }",
    "control:hover { color: #000; }",
    "@media (max-width: 0px) { rows { width: 1px; } }",
    'rows { onclick: "alert(1)"; }',
    'rows { role: "button"; role: "link"; }',
    'rows { height: 2px; }\n  script: "alert()";',
    "rows:visited { remove: true; }",
    "rows { color: var(--x,blue); padding: -1px; }",
    "rows { text: unquoted; }",
    "rows { width: 100%; }",
  ];
  const source = oneFile + changes.map((line, i) =>
    `@defect d${i} for C5 in ready {\n  builds: "This is a wrong build";\n  ${line}\n}\n`).join("");
  const parsed = prepareRun({ ...shared, dvl: source });
  if (!parsed.ok) throw Error(parsed.error.message);
  const edits = parsed.value.inlineEdits!.edits.slice(1);
  expect(edits[0]).toMatchObject({ kind: "runnable", edit: { body: { kind: "change", change: {
    op: "style", subject: "rows", selector: "[data-row]", pseudo: "hover", max_width: 767,
    declarations: [{ property: "height", value: "10px" }, { property: "color", value: "var(--ink,#112233)" }],
  } } } });
  expect(edits[1]).toMatchObject({ edit: { body: { change: { op: "remove", subject: "rows" } } } });
  expect(edits[2]).toMatchObject({ edit: { body: { change: { op: "text", value: "Hello, world!" } } } });
  expect(edits[3]).toMatchObject({ edit: { body: { change: { op: "attributes", values: { role: "button", tabindex: "0" } } } } });
  for (const [i, entry] of edits.entries()) {
    if (i < 4 || i === changes.length - 1) continue;
    expect(entry, changes[i]).toMatchObject({ kind: "broken", edit_id: "d" + i, error: expect.stringMatching(/^line \d+:/) });
  }
  expect(edits.at(-1)?.kind).toBe(LoadedEditKind.Runnable);
});

test("a directly prepared state's text must be observable independently of its confirmation", () => {
  const source = oneFile.replace("height: >= 44px", 'text: "Click me."');
  // Same locator in a different state is fine. Keep the exact predicate for action routing.
  expect(compileDvl(source, shared).ok).toBe(true);
  const targeted = source.replace("confirm: control count 1", 'confirm: control text "Click me."');
  const masked = targeted.replace("@action tab { keys: Tab; to: ready; }", "");
  const aliased = masked.replace("exactly 2 rows", 'alias: main > button:is(.label, .active), [aria-label="one = two"];\n  exactly 2 rows')
    .replace("control { text:", "alias { text-exact:");
  const prepared = targeted.replace("@states front", "@setup loaded { wait: control visible; }\n@prepare ready { use: loaded; mode: isolated; }\n@states front");
  for (const dvl of [masked, aliased, targeted, prepared]) {
    const result = prepareRun({ ...shared, dvl });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/line \d+.*control-height.*ready.*confirm control text.*independent/);
    expect(compileDvl(dvl.replace('confirm: control text "Click me."', 'confirm: control attribute data-state "ready"'), shared).ok).toBe(true);
  }
});

test("only the exact character sent by an editor action can identify its typed entry", () => {
  const dvl = oneFile.replace("height: >= 44px", 'text: "x"')
    .replace("confirm: control count 1", 'confirm: control text "x"')
    .replace("tab { keys: Tab", "type { keys: x on control");
  expect(prepareRun({ ...shared, dvl })).toMatchObject({ ok: true, value: { confirmation_hints: [{ state: "ready", message: expect.stringContaining("ready") }] } });
  expect(compileDvl(dvl.replace("keys: x", "keys: y"), shared).ok).toBe(false);
});

test("inline examples resolve only in their approved clause and revision", () => {
  const builds = "The control shrinks.";
  const token = sha256Hex(JSON.stringify(["DSB-9200:C5", "r1", builds])).slice(0, 12);
  const dvl = oneFile.replace('"Shorter button"', 'example(' + token + ')');
  const attempt = (meaning: string, source = dvl) => {
    const obligations = structuredClone(shared.obligations);
    const row = obligations.obligations.find(o => o.source_obligation_id === "DSB-9200:C5")!;
    Object.assign(row, { reading: meaning, complete_meaning: "Notes.\n  - Wrong builds:\n    - " + builds });
    const result = prepareRun({ ...shared, obligations, dvl: source });
    if (!result.ok) throw Error(result.error.message);
    return result.value.inlineEdits?.edits[0];
  };
  const item = "\n    - " + builds;
  const meaning = "The button.\n  - Wrong builds:" + item;
  expect(attempt(meaning)).toMatchObject({ kind: "runnable", edit: { builds } });
  expect(attempt(meaning + "\n    - Another.")).toMatchObject({ kind: "runnable" });
  expect(attempt(meaning.replace(item, "\n    - Another." + item))).toMatchObject({ kind: "runnable" });
  expect(attempt(meaning + "\n      - Nested.")).toMatchObject({ kind: "broken", error: expect.stringContaining("reading line 4") });
  for (const invalid of [meaning + item, meaning.replace("Wrong builds", "Reading"), meaning + " More.", "None"])
    expect(attempt(invalid)).toMatchObject({ kind: "broken", error: expect.stringContaining("example") });
  expect(attempt(meaning, dvl.replace("for C5 in", "for C5@r2 in"))).toMatchObject({ kind: "broken" });
});
