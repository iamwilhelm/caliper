import { expect, test } from "bun:test";
import { caseDirective } from "./case-directives";
import { declaredSubjects, inlineBinding } from "./binding";
import { executionMatrix } from "./matrix";
import { selectors } from "./selectors";
import { compileSetup } from "./setup";
import type { Block } from "./source";
import { parseSheet, type Node } from "./syntax";

function directive(text: string, ...children: (string | Node)[]): Node {
  return { line: { text, number: 7 }, children: children.map(item =>
    typeof item === "string" ? { line: { text: item, number: 8 } } : item) };
}

function lower(...nodes: Node[]): Block[] {
  return nodes.flatMap(node => caseDirective(node) ?? []);
}

const route = [
  directive("@binding buttons for demo", "inventory: :ref(panel)", "readiness: fonts-raf2-stable:v1 5000ms"),
  directive("@attributes", "id: data-subject"),
  directive("@selectors", "panel: main", "cta: @id(save)"),
  directive("@bind within panel", 'submit: > :ref(cta)[title=":ref(literal)"]', "every row key users id: li", "absent error: .error"),
  directive("@scene open", "navigate: start", "confirm: submit count 1"),
  directive("@scene saved", "confirm: error count 0"),
  directive("@action save", "to: saved", "click: submit at 5px 7px"),
];

test("case declarations resolve scoped selectors, keyed rows, navigation and actions", () => {
  const blocks = [{ head: { text: "contract product 1", number: 1 }, body: [] }, ...lower(...route)];
  const expand = selectors(blocks);
  const binding = inlineBinding(blocks, expand, declaredSubjects(blocks, expand));
  expect(binding.subjects).toMatchObject([
    { semantic_id: "submit", locator: 'main > [data-subject="save"][title=":ref(literal)"]' },
    { semantic_id: "row", locator: "main li", key: { table: "users", field: ["id"] } },
    { semantic_id: "error", locator: "main .error", expected_cardinality: { kind: "absent" } },
  ]);
  expect(binding.actions[0]!.action).toMatchObject({ kind: "click", position: { x: 5, y: 7 } });
  const matrix = lower(directive("@matrix", "enter: open", "transition-only: saved", "viewports: 375x812"))[0]!;
  expect(executionMatrix(matrix, binding, false)).toEqual({
    states: ["open"], transition_only: ["saved"], viewports: [{ w: 375, h: 812 }],
  });
  const setup = lower(
    directive("@targets within panel", "first tab: button"),
    directive("@setup activate reduced-motion", directive("@below 480px", directive("@if-visible tab", "click: tab")), "wait: submit visible"),
    directive("@prepare open", "mode: shared", "use: activate"),
  );
  expect(compileSetup(setup, binding, expand)[0]).toMatchObject({
    state_id: "open", mode: "shared", steps: [
      { kind: "click", guards: [{ kind: "below", width: 480 }, { kind: "if-visible" }], target: { locator: "main button", first: true }, motion: "reduce" },
      { kind: "wait", state: "visible" },
    ],
  });
});

test("interaction feedback, asset and trigger fields can be declared in any order", () => {
  const blocks = lower(
    directive("@action send", 'complete: status text "Done" within 1000ms', 'pending: status text "Saving"', "keys: Enter on submit", "to: saved"),
    directive("@trigger slow", 'url: "**/a.js"', "mechanism: route-abort", "fault: layout-timeout"),
    directive("@asset app", "boundary: module-script", 'url: "**/a.js"'),
    directive("@scenario-ready", 'confirm: marker attribute data-ready "true"', "timeout: 500ms"),
  );
  expect(blocks.map(b => b.head.text)).toEqual([
    "action send keys Enter on submit -> saved", 'trigger slow layout-timeout route-abort "**/a.js"',
    'asset app "**/a.js" module-script', "scenario-ready 500ms",
  ]);
  expect(blocks[0]!.body.map(line => line.text)).toEqual(['pending status text "Saving"', 'complete status text "Done" within 1000ms']);
});

for (const [node, problem] of [
  [directive("@setup bad", "click submit"), "property: value"],
  [directive("@setup bad", directive("@if-visible tab hover tab", "click: submit")), "guard"],
  [directive("@bind", "absent x: "), "property: value"],
  [directive("@action save", "to: next", "to: previous", "click: submit"), "duplicate"],
  [directive("@action save", "to: next", "click: submit", "hover: submit"), "one"],
  [directive("@action save", "click: submit", "to: next", "immedate: status"), "immediate"],
  [directive("@scene active", "confirm: button count 1", "foo: active"), "confirm"],
  [directive("@prepare state", "use: other shared"), "setup"],
] as const) {
  test("reject " + node.line.text + " " + problem, () => {
    expect(() => caseDirective(node)).toThrow(problem);
  });
}

test("independent binding, setup and matrix mistakes keep their own source positions", () => {
  const { nodes, diagnostics } = parseSheet(`@bind {
    exactly 0 rows: .row;
    control: button;
    every invalid key table: li;
  }
  @setup open {
    clik: control;
    @below 480px { hover: control; }
    press: ;
  }
  @matrix { unknown: foo; enter: open; bad: x; }`, "bad.dvl");
  const output = nodes.flatMap(node => caseDirective(node, diagnostics) ?? []);
  expect(diagnostics.map(d => [d.path, d.line])).toEqual([2, 4, 7, 9, 11, 11].map(n => ["bad.dvl", n]));
  expect(diagnostics.every(d => d.suggestion.length > 0)).toBe(true);
  expect(output.map(b => b.head.text)).toEqual(["subject control one = button", "setup open", "matrix"]);
  expect(output[1]!.body.map(b => b.text)).toEqual(["below 480px hover control"]);
  expect(output[2]!.body.map(b => b.text)).toEqual(["enter open"]);
});

test("bad reference syntax is rejected by the same expansion used in every CSS selector", () => {
  for (const value of [":ref(typo", "@{old}"]) {
    expect(() => selectors(lower(directive("@selectors", "item: " + value)))).toThrow(":ref");
  }
});
