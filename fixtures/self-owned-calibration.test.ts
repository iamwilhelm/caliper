// The calibration suite is an engine oracle. It must remain runnable when the product package is
// absent, so its fixtures and oracle inputs are owned by this package rather than resolved from a
// product worktree.
import { describe, expect, test } from "bun:test";
import { lstatSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dir, "..");
const CALIBRATION_ROOT = join(PACKAGE_ROOT, "calibration");
const FIXTURES_ROOT = join(PACKAGE_ROOT, "fixtures");

function filesUnder(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function isWithin(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return pathFromRoot !== "" && !pathFromRoot.startsWith("..") && !pathFromRoot.includes("../");
}

describe("calibration fixtures and oracle — self-owned package boundary", () => {
  test("calibration assertions use DVL without JSON contract copies", () => {
    const sources = filesUnder(join(CALIBRATION_ROOT, "inputs"));
    expect(sources.some((path) => path.endsWith(".dvl"))).toBe(true);
    expect(sources.filter((path) => path.endsWith("-contract.json"))).toEqual([]);
  });

  test("keeps every calibration input and fixture as a regular file beneath the engine package", () => {
    const inputs = filesUnder(CALIBRATION_ROOT);
    const fixtures = filesUnder(FIXTURES_ROOT);
    expect(inputs.length).toBeGreaterThan(0);
    expect(fixtures.length).toBeGreaterThan(0);

    for (const path of [...inputs, ...fixtures]) {
      expect(isWithin(PACKAGE_ROOT, path)).toBe(true);
      expect(lstatSync(path).isSymbolicLink()).toBe(false);
    }
  });
});
