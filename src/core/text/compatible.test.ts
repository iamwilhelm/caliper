import { expect, test } from "bun:test";
import { OperatorId } from "../enums";
import { controlHeightRule, resolved } from "../test-support";
import { conflicts } from "../dvl/validate";
import { complementaryOutlines } from "./compatible";

const piece = (mode: string, value: unknown) => ({ piece: { mode, value } });
const word = (quote: string) => piece("word", { quote });
const lacks = (field: string) => piece("lacks", { record: ["body", field] });
const numbers = piece("numbers", []);
const outline = (...parts: unknown[]) => resolved(controlHeightRule({
  operator: { id: OperatorId.ClosedOutline, version: "1" },
  subjects: [],
  expected: { outline: { of: "note", parts } },
}));

test("whole-region words can coexist with a number check, and exclusions with other exclusions", () => {
  expect(conflicts([outline(word("empty")), outline(numbers)])).toEqual([]);
  expect(conflicts([outline(word("tool's")), outline(word("continue")), outline(numbers)])).toEqual([]);
  expect(conflicts([outline(lacks("path")), outline(lacks("repository")), outline(lacks("commit"))])).toEqual([]);
});

test("no relaxation for overlapping or contradictory predicates within a group", () => {
  for (const other of [
    outline(piece("exact", { quote: "empty" })),
    outline(piece("lacks", { quote: "em" })),
    outline(lacks("field")),
    outline(word("12")),
    outline(piece("numbers", { quote: "12" })),
    outline(piece("word", { record: ["body", "word"] })),
    outline(word("a"), word("b")),
    outline({ subject: "part", match: word("empty").piece }),
    outline({ piece: null }),
  ]) {
    const group = [outline(word("empty")), outline(numbers), other];
    expect(complementaryOutlines(group)).toBe(false);
    expect(conflicts(group)).toHaveLength(1);
  }
});
