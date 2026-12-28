import { expect, test } from "bun:test";
import { resolved, rowsStableRule, stableCapture } from "../test-support";
import { exerciseBoundary, movementSamples } from "./boundaries";

test("exercise both sides of an approved limit through the geometry operator without altering browser evidence", () => {
  const { before } = stableCapture();
  const original = JSON.stringify(before);
  const declared = rowsStableRule();
  const withTolerance = (tolerance: number) => resolved({ ...declared, expected: { ...declared.expected, tolerance } });
  expect(movementSamples(0.5).map(s => s.delta)).toEqual([0, 0.5, 1, 18, -0.5, -1, -18]);
  expect(exerciseBoundary(withTolerance(0.5), before, "sequence-row-1", { axis: "y", tolerance: 0.5 })).toBeUndefined();
  for (const wrong of [0, 20])
    expect(exerciseBoundary(withTolerance(wrong), before, "sequence-row-1", { axis: "y", tolerance: 0.5 })).toContain("sequence-row-1.y");
  expect(exerciseBoundary(withTolerance(0.5), before, "sequence-row-1", { axis: "x", tolerance: 0.5 })).toContain("sequence-row-1.x");
  expect(JSON.stringify(before)).toBe(original);
});
