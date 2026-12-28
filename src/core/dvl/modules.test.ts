import { expect, test } from "bun:test";
import { AssetBoundary, SetupStepKind } from "../enums";
import { readSource } from "./source";

const root = `@dvl 2;
@contract sample 1 { consumer: example; }
@import "./subjects.dvl";
@binding example {
  readiness: app-ack-stable:v1 500ms;
  inventory: :ref(box);
}
@scene "two words" {
  navigate: test;
  scroll: row -0.5 3;
  confirm: row count 1;
}
@action go {
  keys: Enter on row;
  to: "two words";
  pending: row text "Loading";
  complete: row style opacity "1" within 400ms;
}`;
const subjects = `@dvl 2;
@bind within box { row key rows a.b "sub field": :ref(item):has(:is(i, b)); }
@selectors {
  item: [title=":ref(literal)"];
  box: .panel;
}`;
const resolve = () => ({ id: "subjects.dvl", text: subjects });

test("imports compose selectors, preserve literal strings and keep field segments distinct", () => {
  const result = readSource(root, resolve);
  if (!result.ok) throw Error(result.error);
  expect(result.value.binding).toMatchObject({
    native_control_inventory: { scope_locator: ".panel" },
    subjects: [{ locator: '.panel [title=":ref(literal)"]:has(:is(i, b))', key: { table: "rows", field: ["a.b", "sub field"] } }],
    actions: [{ action: { kind: "keys", keys: "Enter", subject: "row" }, expected_after_state: "two words",
      response: { kind: "async", completion_timeout_ms: 400, complete: { subject: "row", observation: { kind: "style", property: "opacity", equals: "1" } } } }],
  });
});

for (const [suffix, message] of [
  ["@selectors { box: x; }", "duplicate selector"],
  ["@selectors { other: :ref(other); }", "cycle"],
  ['@import "./subjects.dvl";', "cycle"],
  ["@selectors { other: :ref(unknown); }", "unknown selector"],
  ["@bind within box { escaped: a, body; }", "scope"],
  ["@bind within box { escaped: + b; }", "scope"],
  ["@bind within box { escaped: .child >> body; }", "scope"],
  ["@scene duplicate { confirm: missing count 1; }", "undeclared subject"],
] as const) {
  test("blocks invalid module declaration " + suffix, () => {
    const result = readSource(root, () => ({ id: "subjects.dvl", text: subjects + "\n" + suffix }));
    if (result.ok) throw Error("accepted " + suffix);
    expect(result.error).toContain("subjects.dvl");
    expect(result.error).toContain(message);
  });
}

test("every setup step and response form keeps its meaning and order", () => {
  const source = root + `
@defaults { state-entry: per-layout; }
@scenario-ready { timeout: 700ms; confirm: row text "Ready"; }
@asset page-module { url: "**/page*.js"; boundary: module-script; }
@trigger reject {
  fault: layout-rejection;
  mechanism: route-fulfill-stub;
  url: "**/page*.js";
  message: "test rejection";
}
@scene faulted {
  viewport: 375 812;
  harness: signin;
  fault: reject;
  navigate: example;
  data-change: add;
  scroll: row 25;
  capture: row;
  readiness: fonts-raf2-stable:v1 2000ms;
  confirm: row attribute data-state "bad";
}
@action submit { click: row; to: faulted; immediate: row style color "red"; }
@action blocked { native-disabled-activate: row; to: faulted; native-suppressed: faulted; }`;
  const result = readSource(source, resolve);
  if (!result.ok) throw Error(result.error);
  const binding = result.value.binding!;
  expect(binding.state_entry).toBe("per-layout");
  expect(binding.scenario_readiness).toEqual({ timeout_ms: 700, confirmation: { subject: "row", text: "Ready" } });
  expect(binding.states[1]).toEqual({
    state_id: "faulted", capture_subject: "row", readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 2000 },
    confirmation: { subject: "row", attribute: "data-state", equals: "bad" },
    setup: [{ kind: SetupStepKind.Viewport, w: 375, h: 812 }, { kind: SetupStepKind.Harness, harness_id: "signin" },
      { kind: SetupStepKind.Fault, trigger_id: "reject" }, { kind: SetupStepKind.Navigate, fixture_id: "example" },
      { kind: SetupStepKind.DataChange, change_id: "add" }, { kind: SetupStepKind.Scroll, subject: "row", dy: 25 }],
  });
  expect(binding.actions[1]?.response).toEqual({ kind: "immediate", visible: {
    subject: "row", observation: { kind: "style", property: "color", equals: "red" },
  } });
  expect(binding.actions[2]?.response).toEqual({ kind: "native-suppressed", unchanged_state: "faulted" });
  expect(binding.fault_triggers?.[0]?.message).toBe("test rejection");
  expect(binding.observed_assets?.[0]?.boundary).toBe(AssetBoundary.ModuleScript);
});

test("multiple imports share a dependency and never rewrite defect bodies", () => {
  const source = root + `
@import "./other.dvl";
@defect injected for C1 in start {
  builds: "a broken control";
  script: """import "./other.dvl"
const selector = "@{unknown}";""";
}`;
  const result = readSource(source, specifier => ({
    id: specifier,
    text: specifier === "./subjects.dvl" ? subjects : '@dvl 2;\n@import "./subjects.dvl";',
  }));
  if (!result.ok) throw Error(result.error);
  expect(result.value.binding!.subjects).toHaveLength(1);
  expect(result.value.defects[0]!.body[1]!.text).toBe('script import "./other.dvl"\nconst selector = "@{unknown}";');
});

test("imported text cannot add executable defects to a trusted entry file", () => {
  const result = readSource(root, () => ({ id: "controls", text: subjects + "\n@defect hidden for C1 in start { builds: \"gone\"; css: \"main { display: none }\"; }" }));
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("entry file") });
});

test("a quoted field named within remains part of the fixture key", () => {
  const text = subjects.replace('a.b "sub field"', 'a.b "within" box');
  const result = readSource(root, () => ({ id: "fields", text }));
  if (!result.ok) throw Error(result.error);
  expect(result.value.binding!.subjects[0]?.key?.field).toEqual(["a.b", "within", "box"]);
});

for (const bad of [
  '@import "/tmp/test.dvl";', '@import "https://example.com/test.dvl";', '@import "./retired.json";',
  "@scene extra { confirm: row count 1; confirm: row count 2; }",
  "@scene extra { confirm: row count 1; fault: missing; }",
  "@asset script { url: *.js; boundary: module; }", "@defaults { inventory: .other; }",
  '@action x { keys: Enter on missing; to: "two words"; }',
  '@action x { hover: row; to: "two words"; pending: row text "Loading"; }',
  '@action x { click: row; to: "two words"; immediate: missing text "ok"; }',
  "@scenario-ready { timeout: 0ms; confirm: row count 1; }",
]) test("invalid declarations cannot silently change coverage: " + bad, () => {
  expect(readSource(root + "\n" + bad, resolve).ok).toBe(false);
});

for (const css of ["a, b", "a >> b", "role=button", "xpath=//button", "text=Submit", '"Save"', "'Save'", "..", "(button)"]) {
  test("a fragment cannot escape the enclosing selector " + css, () => {
    const text = subjects + "\n@selectors { link: " + css + "; }";
    for (const expression of [":ref(box) :ref(link)", ":ref(link):not(.ok)"]) {
      const result = readSource(root + "\n@bind { absent link: " + expression + "; }", () => ({ id: "links", text }));
      expect(result.ok).toBe(false);
    }
  });
}

test("grouped choices are safe in a composed selector", () => {
  const text = subjects + "\n@selectors { link: :is(button, a); }";
  const result = readSource(root + "\n@bind { absent link: :ref(box) :ref(link):hover; }", () => ({ id: "links", text }));
  if (!result.ok) throw Error(result.error);
  expect(result.value.binding?.subjects.at(-1)?.locator).toBe(".panel :is(button, a):hover");
});
