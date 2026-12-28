import { expect, test } from "bun:test";
import { parseAriaOutline, parseEquality, parseOutline } from "../text/text-shape";
import { parseSheet } from "./syntax";
import { textDeclaration } from "./text-declarations";

function lower(kind: Parameters<typeof textDeclaration>[0], body: string, names: string[] = []) {
  const { nodes, diagnostics } = parseSheet("@" + kind + " { " + body + " }");
  expect(diagnostics).toEqual([]);
  const { text } = textDeclaration(kind, nodes[0]!, id => names.push(id));
  expect(text.split(" ")[0]).toBe(({ accessibility: "aria-outline", outline: "outline", region: "equality" })[kind]);
  return JSON.parse(text.slice(text.indexOf(" ") + 1));
}

test("a closed outline keeps named elements, quoted pieces, row keys and fixture sources distinct", () => {
  const result = lower("outline", 'of: card; exact: title "Quarterly plan"; exact: "due"; some-text: due where-shown 2; numbers: record body.start numbers-from-to body.end; word: fixture documents.title first-chars 8;');
  expect(result).toEqual({ of: "card", parts: [
    { subject: "title", match: { mode: "exact", value: { quote: "Quarterly plan" } } },
    { piece: { mode: "exact", value: { quote: "due" } } },
    { subject: "due", where_it_shows: { count: 2 }, match: { mode: "some text" } },
    { piece: { mode: "numbers", value: { record: ["body", "start"], change: { kind: "numbers-from-to", to: ["body", "end"] } } } },
    { piece: { mode: "word", value: { fixture: { table: "documents", field: ["title"] }, change: { kind: "first-chars", n: 8 } } } },
  ] });
  expect(parseOutline(result).ok).toBe(true);
});

test("accessibility roles, text, states and children use the same source vocabulary", () => {
  const result = lower("accessibility", 'of: tools; toolbar { name: exact "Formatting"; button { name: exact "Bold"; pressed: true; children: none; } button: exact "Italic"; text: word record body.name; }');
  expect(result.nodes[0]).toEqual({
    role: "toolbar", name: { mode: "exact", value: { quote: "Formatting" } },
    children: [
      { role: "button", name: { mode: "exact", value: { quote: "Bold" } }, states: { pressed: true }, children: [] },
      { role: "button", name: { mode: "exact", value: { quote: "Italic" } } },
      { text: { mode: "word", value: { record: ["body", "name"] } } },
    ],
  });
  expect(parseAriaOutline(result).ok).toBe(true);
});

test("region comparison keeps source order", () => {
  const names: string[] = [];
  const result = lower("region", "of: echo; is: first, last;", names);
  expect(names).toEqual(["echo", "first", "last"]);
  expect(result).toEqual({ of: "echo", is: ["first", "last"] });
  expect(parseEquality(result).ok).toBe(true);
});

test("malformed text sources and repeated declarations cannot silently drop constraints", () => {
  for (const body of ['of: x; exact: record a typo;', 'of: x; of: y; exact: "ok";', 'of: x; word: bare;', 'of: x; some-text: title where-shown 0;'])
    expect(() => lower("outline", body)).toThrow();
  for (const body of ['button { pressed: true; pressed: false; }', 'button { name: exact "A"; name: exact "B"; }', 'toolbar { children: none; button: word "B"; }'])
    expect(() => lower("accessibility", "of: a; " + body)).toThrow();
  expect(() => lower("region", "of: a; is: b; is: c;")).toThrow();
});

test("an opaque object cannot bypass subject and source checking", () => {
  expect(() => lower("outline", 'outline: {"of":"x","parts":[]};')).toThrow("of: SUBJECT");
  expect(() => lower("accessibility", 'aria-outline: {"of":"x","nodes":[]};')).toThrow("of: SUBJECT");
  expect(() => lower("region", 'equality: {"of":"x","is":["y"]};')).toThrow("of: SUBJECT");
});

test("integer reads a single keyed or fixture field including its provenance", () => {
  for (const path of ["record body.next_line", "fixture documents.line"]) {
    const field = path.startsWith("fixture") ? "line" : "body.next_line";
    expect(lower("outline", "of: note; integer: " + path + ";")).toEqual(
      lower("outline", "of: note; numbers: " + path + " numbers-from-to " + field + ";"),
    );
  }
  expect(() => lower("outline", "of: note; integer: record body.start first-chars 3;")).toThrow();
});
