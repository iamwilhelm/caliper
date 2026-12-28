import { expect, test } from "bun:test";
import { readSource } from "./source";

const source = `@dvl 2;
@contract case 1 {}
@binding example for test {
  inventory: main;
  readiness: fonts-raf2-stable:v1 5000ms;
}
@bind { box: main; }
@scene initial { navigate: example; confirm: box count 1; }
@scene "second state" { navigate: example; confirm: box count 1; }
@scene end { navigate: example; confirm: box count 1; }
@action open { click: box; to: end; }
`;

test("ordered entry states and transition destinations resolve in DVL without changing the binding", () => {
  const parsed = readSource(source + `@matrix {
  enter: "second state";
  enter: initial;
  transition-only: end;
  viewports: 320x568 1440x810;
  defects: edits.json;
}`);
  if (!parsed.ok) throw Error(parsed.error);
  expect(parsed.value.matrix).toEqual({
    states: ["second state", "initial"], transition_only: ["end"],
    viewports: [{ w: 320, h: 568 }, { w: 1440, h: 810 }], defects: "edits.json",
  });
  expect(parsed.value.binding!.states.map(s => s.state_id)).toEqual(["initial", "second state", "end"]);
});

test("transition-only leaves new direct states in declaration order by default", () => {
  const parsed = readSource(source + "@matrix { transition-only: end; }");
  if (!parsed.ok) throw Error(parsed.error);
  expect(parsed.value.matrix?.states).toEqual(["initial", "second state"]);
});

for (const [input, message] of [
  ["enter: missing", "unknown state"],
  ["enter: initial; enter: initial", "duplicate"],
  ["enter: initial end; transition-only: end", "duplicate"],
  ["transition-only: initial", "action destination"],
  ["viewports: 320x0", "viewport"],
  ["viewports: 320x568 320x568", "duplicate"],
  ["viewports: 320x568; viewports: 720x720", "duplicate"],
  ["defects: inline", "no inline"],
  ["defects: ../edits.json", "defects"],
  ["defects: edits.json; defects: edits.json", "duplicate"],
  ["harness: ./script.ts", "matrix"],
  ["page-load-budget-ms: 9999", "matrix"],
  ["enter: initial; } @matrix { enter: end", "duplicate"],
] as const) {
  test("matrix rejects " + input, () => {
    const parsed = readSource(source + "@matrix { " + input + "; }");
    if (parsed.ok) throw Error("accepted invalid matrix");
    expect(parsed.error).toContain(message);
    expect(parsed.error).toContain("line ");
  });
}

test("libraries cannot select their importer's entry points", () => {
  const parsed = readSource(source + '@import "./library.dvl";', () => ({ id: "library.dvl", text: "@dvl 2; @matrix { enter: end; }" }));
  if (parsed.ok) throw Error("accepted an imported matrix");
  expect(parsed.error).toContain("library.dvl");
});

test("a matrix cannot turn one quoted state into several CLI entries", () => {
  const ambiguous = source.replace('"second state"', '"second,state"') + "@matrix { viewports: 375x812; }";
  const parsed = readSource(ambiguous);
  if (parsed.ok) throw Error("accepted a state containing a list separator");
  expect(parsed.error).toContain("entry state");
});

test("the matrix can recommend a sibling DVL defect source without reading it", () => {
  const result = readSource(source + "@matrix { defects: defects.dvl; }");
  if (!result.ok) throw Error(result.error);
  expect(result.value.matrix?.defects).toBe("defects.dvl");
});
