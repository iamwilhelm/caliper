import { expect, test } from "bun:test";
import { mechanicalAdvice, repairHint } from "./authoring";

test("advice distinguishes absent peers, too many matches, clipping and exact path errors", () => {
  expect(repairHint('"field" resolved 0 elements; expected exactly one')).toContain("absent");
  expect(repairHint('"field" resolved 14 elements; expected exactly one')).toContain("@within");
  expect(repairHint('"label" fails visible-text: clipped_by_ancestor=true')).toContain("readability");
  expect(repairHint('region "filename" text "/main.ts": at "/main.ts" the outline expects text piece #1')).toContain("last-segment-with-slash");
  expect(repairHint("numeric range mismatch")).toBe("");
});

test("a failed automatic edit identifies a lost state separately from an assertion miss", () => {
  const input = {
    entries: [{ edit_id: "url-remove", collection_failures: [
      { reason: "state-unreachable", state_id: "custom", detail: "confirmation failed" },
      { reason: "state-unreachable", state_id: "custom", detail: "confirmation failed" },
    ] }],
    incomplete: [{ edit_id: "url-remove", rule_id: "field-count", claim: "value" }],
  };
  const hints = mechanicalAdvice(input);
  expect(hints).toHaveLength(2);
  expect(hints[0]).toContain("custom");
  expect(hints[0]).toContain("confirmation");
  expect(hints[1]).toContain("field-count");
  expect(mechanicalAdvice({ entries: [], incomplete: [] })).toEqual([]);
});
