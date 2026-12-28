import { expect, test } from "bun:test";
import { parseSheet } from "./syntax";

test("quoted literals, selectors, comments and raw defects stay opaque", () => {
  const result = parseSheet(`/* header */ @dvl 2;
@bind { label: [data-key="x;}\\""] :is(a,b); }
@defect broken { script: """if (ok) { f(";"); }
// exact"""; }
@style name { --tokens: {"x":[1,2]}; }`, "example");
  expect(result.diagnostics).toEqual([]);
  expect(result.nodes[1]?.children?.[0]?.line).toMatchObject({
    number: 2, path: "example", column: 9, text: 'label: [data-key="x;}\\""] :is(a,b)',
  });
  expect(result.nodes[2]?.children?.[0]?.line.text).toBe('script: """if (ok) { f(";"); }\n// exact"""');
  expect(result.nodes[3]?.children?.[0]?.line.text).toBe('--tokens: {"x":[1,2]}');
});

test("diagnostics preserve subsequent declarations and identify open delimiters", () => {
  const bad = parseSheet('}\n@state demo { button { text: "lost\nwidth: 42px; }');
  expect(bad.diagnostics.map(d => d.line)).toEqual([1, 2, 2]);
  expect(bad.diagnostics.every(d => d.suggestion)).toBe(true);
  expect(bad.nodes[0]!.children![0]!.children![0]!.line.text).toBe("width: 42px");
});

test("selector lists can wrap after the colon and commas", () => {
  const parsed = parseSheet("@bind { title:\n  h1,\n  [data-name=title]; }");
  expect(parsed.nodes[0]!.children!.map(node => node.line.text)).toEqual(["title: h1, [data-name=title]"]);
});
