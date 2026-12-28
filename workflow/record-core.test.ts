import { describe, expect, test } from "bun:test";
import { compactJson } from "./record-core";

// NOTE compactJson's layout, checked against the value it was given rather than against itself: one top-level key per
// line, one entry per line inside a top-level array or object, every entry line a JSON value of its own, and the
// whole text parsing back to what JSON.stringify would have written.
describe("compactJson — one top-level key per line, one entry per line inside", () => {
  const value = { id: "rd:1", rows: [{ a: 1, b: [1, 2] }, { a: 2, b: [] }], labels: { x: "one", y: { z: null } }, empty: [], none: {}, flag: false, skipped: undefined };

  test("the text parses back to JSON.stringify's value, an undefined property dropped", () => {
    expect(JSON.parse(compactJson(value))).toEqual(JSON.parse(JSON.stringify(value)));
    expect(compactJson(value)).not.toContain("skipped");
  });

  test("each array element and each object entry is one line", () => {
    expect(compactJson(value).split("\n")).toEqual([
      "{",
      '  "id": "rd:1",',
      '  "rows": [',
      '    {"a":1,"b":[1,2]},',
      '    {"a":2,"b":[]}',
      "  ],",
      '  "labels": {',
      '    "x": "one",',
      '    "y": {"z":null}',
      "  },",
      '  "empty": [],',
      '  "none": {},',
      '  "flag": false',
      "}",
      "",
    ]);
  });

  test("an empty object is one line", () => {
    expect(compactJson({})).toBe("{}\n");
  });
});
