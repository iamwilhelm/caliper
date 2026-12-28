import { expect, test } from "bun:test";
import { controlsBinding, controlsObligations } from "../test-support";
import { defectDirective } from "./defect-directives";
import { defectBlocks, defectOf } from "./source";
import { parseSheet } from "./syntax";

function directive(text: string) {
  const sheet = parseSheet(text);
  expect(sheet.diagnostics).toEqual([]);
  expect(sheet.nodes).toHaveLength(1);
  const result = defectDirective(sheet.nodes[0]!);
  if (!result) throw Error("expected a defect");
  return result;
}

function edit(payload: string, binding = controlsBinding()) {
  const input = directive('@defect compact for C5@r1 in default { builds: "Short; } // button"; ' + payload + " }");
  return defectOf(input, ref => ({ id: ref, revision: "r1" }), binding, controlsObligations());
}

test("one grouped style keeps one defect identity and validates every binding", () => {
  const entry = edit("@media (max-width: 767px) { control, answer { margin-top: -120px; } }");
  expect(entry.raw).toMatchObject({ edit_id: "compact", state: "default" });
  expect(entry.change).toMatchObject({
    op: "style", max_width: 767, selector: 'button[data-subject="control"],[data-subject="answer"]',
    declarations: [{ property: "margin-top", value: "-120px" }],
  });
  expect(edit("control,missing { height: 10px; }").error).toContain("unknown subject missing");
  const binding = controlsBinding();
  for (const locator of ["button, body", "text=Answer"]) {
    const subjects = binding.subjects.map(s => s.semantic_id === "answer" ? { ...s, locator } : s);
    expect(edit("control,answer { height: 10px; }", { ...binding, subjects }).error).toContain("single native CSS selector for answer");
  }
});

test("defect list headers must name one contract and cannot have children", () => {
  expect(directive("@defects for controls;").head.text).toBe("defects for controls");
  expect(() => directive("@defects for controls { extra: here; }")).toThrow("@defects for CONTRACT;");
  expect(() => directive("@defects;")).toThrow("@defects for CONTRACT;");
  expect(defectDirective({ line: { number: 1, text: "@state default" } })).toBeUndefined();
});

test("typed defect blocks preserve the target, condition and ordered properties", () => {
  const entry = edit("@media (max-width: 767px) { control:hover { height: 20px; min-height: 0; } }");
  expect(entry.raw).toMatchObject({ edit_id: "compact", state: "default", builds: "Short; } // button" });
  expect(entry.change).toMatchObject({
    op: "style", subject: "control", pseudo: "hover", max_width: 767,
    declarations: [{ property: "height", value: "20px" }, { property: "min-height", value: "0" }],
  });
  expect(edit("control:focus-visible { outline: none; }").change).toMatchObject({ pseudo: "focus-visible" });
  expect(edit("control { remove: true; }").change).toMatchObject({ op: "remove" });
  expect(edit('control { text: ""; }').change).toMatchObject({ op: "text", value: "" });
  expect(edit('control { text: "a; } // b"; }').change).toMatchObject({ op: "text", value: "a; } // b" });
  expect(edit('control { role: "link"; tabindex: "-1"; class: "two tokens"; }').change)
    .toMatchObject({ op: "attributes", values: { role: "link", tabindex: "-1", class: "two tokens" } });
});

test("raw scripted and stylesheet changes preserve bytes including comments and literal indentation", () => {
  const script = ' // comment\n\nif (true) {\n  fn("} ;");\n}\n';
  expect(edit('script: """' + script + '""";').raw).toMatchObject({ script });
  expect(edit("script: " + JSON.stringify(script) + ";").raw).toMatchObject({ script });
  const css = '.test:is(a,b) { content: ";"; /* important */ }';
  expect(edit('css: """' + css + '""";').raw).toMatchObject({ css });
});

for (const payload of [
  "control,control { height: 20px; }", "control, { height: 20px; }", "control,,answer { height: 20px; }",
  "control, .answer { height: 20px; }", "control, answer:hover { height: 20px; }", "control:hover, answer { height: 20px; }",
  "control, answer { remove: true; }", "control, answer { append-to: body; }", 'control,answer { text: "Oops"; }',
  'control,answer { role: "link"; }', "control,answer { x: beyond 0.5px; }", "control,answer { y: beyond 0.5px; }",
  "", "change control height: 12px;", 'script: "";', "css: .item;", 'script: "a()"; css: "b{}";',
  'builds: "twice"; control { remove: true; }', "control { remove: false; }", "control { remove: true; color: #fff; }",
  'control { role: "link"; text: ""; }', "control:hover { remove: true; }", "control { text: unquoted; }",
  'control { role: "link"; role: "button"; }', 'control { role: "link\\" class=\\"value"; }',
  "control { margin: 5px; margin-left: 1px; }", "control { height: 10px !important; }",
  "@media (max-width: 0px) { control { height: 12px; } }", "@media (max-width: 320px) { control { remove: true; } }",
  "@media (max-width: 500px) { control { height: 12px; } answer { height: 12px; } }",
]) test("invalid payload remains one identified broken defect: " + payload, () => {
  const entry = edit(payload);
  expect(entry.raw).toMatchObject({ edit_id: "compact", state: "default" });
  expect(entry.error).toBeTruthy();
  expect(entry.change).toBeUndefined();
});

test("the standalone defect reader accepts only the selected contract and retains failures per edit", () => {
  const source = `@dvl 2;
@defects for controls;
@defect first for C5@r1 in default { builds: "One"; control { color: #fff; } }
@defect second for C5@r1 in default {
  builds: "Two";
  control { remove: false; }
}
@defect last for C5@r1 in default { control { text: "Three"; } builds: "Last"; }`;
  const decoded = defectBlocks(source, "controls");
  if (!decoded.ok) throw Error(decoded.error);
  const edits = decoded.value.map(block => defectOf(block, id => ({ id, revision: "r1" }), controlsBinding(), controlsObligations()));
  expect(edits.map(e => e.change?.op)).toEqual(["style", undefined, "text"]);
  expect(edits[1]).toMatchObject({ raw: { edit_id: "second" }, line: 6, error: expect.stringContaining("remove: true") });
  expect(defectBlocks(source, "other").ok).toBe(false);
  for (const more of ['@import "./controls.dvl";', '@bind { foo: #bar; }', "@defects for controls;"])
    expect(defectBlocks(source + "\n" + more, "controls").ok).toBe(false);
  expect(defectBlocks(source.replace("@dvl 2;", "dvl 1"), "controls").ok).toBe(false);
});

test("typed changes accept common CSS and keep property conflicts order independent", () => {
  for (const text of ["border-width: 1px; border-style: dashed; border-color: #333",
    "border-top-color: #fafafa; border-bottom: 2px dotted #333", "border: 2px none #b69a6b",
    "padding-inline: 8px 4px; pointer-events: none; visibility: hidden", "box-shadow: 0 1px 3px #333333"]) {
    expect(edit("control { " + text + "; }").change?.op, text).toBe("style");
  }
  expect(edit("@media (min-width: 768px) { control { border-top-width: 1px; } }").change).toMatchObject({min_width: 768});
  expect(edit("control { append-to: answer; }").change).toMatchObject({op: "append-to", parent: "answer"});
  for (const text of ["border: none; border-top-color: #fff", "border-color: #fff; border-bottom: none",
    "padding-right: 1px; padding-inline: 4px", "border-left-width: 1px; border-width: 2px",
    "visibility: maybe", "box-shadow: 0 1px -2px #fff", "append-to: control", "append-to: unknown"]) {
    expect(edit("control { " + text + "; }").error, text).toBeTruthy();
  }
});
