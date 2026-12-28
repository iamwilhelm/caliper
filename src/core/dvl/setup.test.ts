import { prepareFixture, compileFixture } from "../test-binding";
import { expect, test } from "bun:test";
import { controlsBinding, controlsObligations, SAMPLE_REV, profileV1 } from "../test-support";
import type { SetupInstruction } from "./setup";
import { specialize } from "./program";

const inputs = { binding: controlsBinding(), obligations: controlsObligations(), profile: profileV1() };
const base = `@dvl 2;
@contract calibration-controls 1 {
  profile: test-profile 1;
  source: DSB-9200 ${SAMPLE_REV};
}
@cite C5 { @state default { control { height: >= 44px; } } }

`;
const compile = (suffix: string) => compileFixture(base + suffix, inputs);

test("reduced motion belongs only to the marked setup and its included steps", () => {
  const result = compile(`@setup click-control { click: control; }
@setup open reduced-motion {
  @from 768px { use: click-control; }
  wait: control visible;
}
@setup exercise { use: open; use: click-control; }
@prepare default { use: exercise; mode: isolated; }
`);
  if (!result.ok) throw Error(result.error);
  const steps = result.value.setup![0]!.steps;
  expect(steps.map(step => [step.kind, step.motion])).toEqual([
    ["click", "reduce"], ["wait", "reduce"], ["click", undefined],
  ]);
  expect(steps[0]!.guards).toEqual([{ kind: "from", width: 768 }]);
  expect(compile("@setup open reduced-motion always { click: control; }").ok).toBeFalse();
});

test("named setup compiles to immutable ordered operations with original lines and resolved targets", () => {
  const result = compile(`@prepare default, advanced { use: compose; mode: shared; }
@setup compose {
  use: open;
  @unless-attribute panel aria-expanded "true" { click: control; }
  @if-attribute panel data-id "first item" { @if-visible panel { focus: editor; } }
  fill: editor "hello \\"there\\"";
  press: Shift+Enter;
  type: "and more";
  move: 8 12;
  @from 768px { scroll: panel end; }
  wait: panel attached;
  wait: panel detached;
  wait: panel hidden;
}
@setup open {
  @below 768px { use: narrow; }
  wait: panel visible;
}
@setup narrow {
  @unless-visible panel { hover: control; }
}
@targets {
  first panel: role=region[name="First item"];
  editor:
    [data-mode="two words"] input,
    [data-mode="edit"] textarea;
}
`);
  if (!result.ok) throw Error(result.error);
  const { setup } = result.value;
  const control = { locator: inputs.binding.subjects[0]!.locator, first: false };
  const panel = { locator: 'role=region[name="First item"]', first: true };
  const editor = { locator: '[data-mode="two words"] input, [data-mode="edit"] textarea', first: false };
  const steps: SetupInstruction[] = [
    { kind: "hover", target: control, guards: [{ kind: "below", width: 768 }, { kind: "unless-visible", target: panel }], line: 27 },
    { kind: "wait", state: "visible", target: panel, guards: [], line: 24 },
    { kind: "click", target: control, guards: [{ kind: "unless-attribute", target: panel, attribute: "aria-expanded", value: "true" }], line: 11 },
    { kind: "focus", target: editor, guards: [{ kind: "if-attribute", target: panel, attribute: "data-id", value: "first item" }, { kind: "if-visible", target: panel }], line: 12 },
    { kind: "fill", target: editor, value: 'hello "there"', guards: [], line: 13 },
    { kind: "press", key: "Shift+Enter", guards: [], line: 14 },
    { kind: "type", value: "and more", guards: [], line: 15 },
    { kind: "move", x: 8, y: 12, guards: [], line: 16 },
    { kind: "scroll", position: "end", target: panel, guards: [{ kind: "from", width: 768 }], line: 17 },
    { kind: "wait", state: "attached", target: panel, guards: [], line: 18 },
    { kind: "wait", state: "detached", target: panel, guards: [], line: 19 },
    { kind: "wait", state: "hidden", target: panel, guards: [], line: 20 },
  ];
  if (!setup) throw Error("no setup emitted");
  expect(setup).toEqual(["default", "advanced"].map(state_id => ({ state_id, name: "compose", steps, mode: "shared" })));
  expect(setup[0]!.steps).toBe(setup[1]!.steps);
  expect(Object.isFrozen(setup[0]!.steps[0]?.guards)).toBe(true);
  expect(specialize(result.value, () => false).setup).toBe(setup);
  const original = compile("");
  if (!original.ok) throw Error(original.error);
  expect(original.value).not.toHaveProperty("setup");
  expect(result.value.instructions).toEqual(original.value.instructions);
  expect(result.value.evidence).toEqual(original.value.evidence);
});

test("inline subjects are setup targets and sharing requires an explicit state assignment", () => {
  const prepared = prepareFixture({ profile: inputs.profile, obligations: inputs.obligations, dvl: base + `@binding controls for calibration {
  inventory: main;
  readiness: fonts-raf2-stable:v1 5000ms;
}
@bind { control: button; }
@scene default { navigate: faithful; confirm: control count 1; }
@setup open { click: control; }
@prepare default { use: open; }
` });
  if (!prepared.ok) throw Error(prepared.error.message);
  expect(prepared.value.program.setup).toMatchObject([{ state_id: "default", mode: "fresh", steps: [{ kind: "click", target: { locator: "button", first: false } }] }]);
  const unused = compile("@targets { toolbar: #bar; }\n@setup unused { click: toolbar; }");
  if (!unused.ok) throw Error(unused.error);
  expect(unused.value).not.toHaveProperty("setup");
});

test("setup rejects bad declarations and operations at the line that needs repair", () => {
  const single = "@setup named {\n  click: control; }\n";
  for (const [source, line, message] of [
    ["@targets { control: #control; }", 8, "target"],
    ["@targets { tool: #a;\n  tool: #b; }", 9, "duplicate"],
    ["@targets { tool: ; }", 8, "selector"],
    ["@targets { first foo tool: #a; }", 8, "target"],
    ["@targets { tool: #a;\n  #b; }", 9, "selector"],
    ["@setup named {}", 8, "empty"],
    ["@setup named extra { click: control; }", 8, "setup"],
    [single + single, 10, "duplicate"],
    [single + "@prepare unknown { use: named; }", 10, "unknown state"],
    [single + "@prepare default, default { use: named; }", 10, "duplicate"],
    [single + "@prepare default { use: named; }\n@prepare default { use: named; }", 11, "duplicate"],
    [single + "@prepare default { use: named; mode: shared extra; }", 10, "prepare"],
    [single + "@prepare default { use: named;\n  press: A; }", 11, "prepare"],
    ["@prepare default { use: missing; }", 8, "unknown setup"],
    ["@setup one {\n  use: missing; }", 9, "unknown setup"],
    ["@setup one {\n  use: two; }\n@setup two {\n  use: one; }", 11, "cycle"],
    ["@setup one {\n  click: missing; }", 9, "unknown target"],
    ["@setup one {\n  @if-visible missing { click: control; } }", 9, "unknown target"],
    ["@setup one {\n  @if-visible control { use: one; } }", 9, "use"],
    ["@setup one {\n  @unless-attribute control title value { click: control; } }", 9, "quoted"],
    ["@setup one {\n  wait: control unknown; }", 9, "wait"],
    ["@setup one {\n  scroll: control start; }", 9, "end"],
    ["@setup one {\n  move: Infinity 10; }", 9, "coordinate"],
    ["@setup one {\n  click: control press Enter; }", 9, "unexpected"],
    ["@setup one {\n  fill: control unquoted; }", 9, "quoted"],
    ['@setup one {\n  type: "unfinished\n}', 9, "unterminated string"],
    ["@setup one {\n  press: ; }", 9, "key"],
    ["@setup one {\n  @below 0px { press: Tab; } }", 9, "width"],
    ["@setup one {\n  @from 10em { press: Tab; } }", 9, "width"],
    ["@setup one {\n  script: alert(); }", 9, "operation"],
    ["@targets { tool: #a; }\n@cite C5 {\n  @state default {\n    tool { height: >= 44px; } } }", 11, "unknown subject"],
  ] as const) {
    const result = compile(source);
    if (result.ok) throw Error("accepted " + source);
    expect(result.error).toMatch(new RegExp("line " + line + "\\b"));
    expect(result.error).toContain(message);
  }
});

test("short setup definitions cannot expand to exponential work or exhaust the call stack", () => {
  const definitions = ["@setup step0 { press: Tab; }"];
  for (let n = 1; n <= 11; n++) definitions.push(`@setup step${n} { use: step${n - 1}; use: step${n - 1}; }`);
  const allowed = compile(definitions.slice(0, 11).join("\n") + "\n@prepare default { use: step10; }");
  if (!allowed.ok) throw Error(allowed.error);
  expect(allowed.value.setup?.[0]?.steps).toHaveLength(1024);
  const tooMany = compile(definitions.join("\n") + "\n@prepare default { use: step11; }");
  expect(tooMany).toEqual({ ok: false, error: expect.stringMatching(/^line \d+ .*limit of 1024 steps/) });

  const deep = Array.from({ length: 80 }, (_, n) => `@setup link${n} { use: link${n + 1}; }`);
  for (const order of [deep, [...deep].reverse()]) {
    const source = order.join("\n") + "\n@setup link80 { press: Tab; }\n@prepare default { use: link0; }";
    expect(compile(source)).toEqual({ ok: false, error: expect.stringMatching(/^line \d+ .*setup depth exceeds limit/) });
  }
});

test("shared and isolated execution require independent, mutually exclusive declarations", () => {
  const route = "@setup named {\n  click: control; }\n@prepare default { use: named; mode:";
  const result = compile(route + " isolated; }\n@prepare advanced { use: named; }");
  if (!result.ok) throw Error(result.error);
  expect(result.value.setup?.[0]).toMatchObject({ state_id: "default", mode: "isolated" });
  expect(result.value.setup?.[1]?.mode).toBe("fresh");
  expect(compile(route + " on-load; }").ok).toBe(true);
  for (const combination of ["on-load shared", "shared isolated", "isolated shared", "shared shared", "isolated isolated"]) {
    const rejected = compile(route + " " + combination + "; }");
    expect(rejected).toEqual({ ok: false, error: expect.stringMatching(/^line 10\b.*prepare/) });
  }
});

test("an explicit origin is distinct from the end of a scroll container", () => {
  const result = compile("@prepare default { use: reset; mode: isolated; }\n@setup reset { scroll: control origin; }");
  if (!result.ok) throw Error(result.error);
  expect(result.value.setup?.[0]?.steps).toMatchObject([{ kind: "scroll", position: "origin" }]);
});
