// proves ADR-0094:D52 (a faithful and a violating calibration page that carry every new key, measurement and refusal
//        shape) / ADR-0094:D29 (this leaf's part: a faithful and a violating control per new key) / ADR-0094:D7 (the
//        controls are real served pages) / ADR-0094:PA-7 / plan-0648 U1 / KTD12
// The two pages are the CLI controls' calibration HTML (style-measurements-cli.test.ts binds them). The subject hooks
// and what each page must render are fixed in src/core/test-support.ts (STYLE_MEASUREMENT_SUBJECTS and its NOTE);
// whether each subject renders its value is judged through the real CLI, not by reading CSS text here.
// Plausible violators: a hook that appears twice (every rule on it would be unverified as ambiguous, for the wrong
// reason); a violating page that drops a subject (its row would be subject-missing, not fail); two pages that differ
// in their hooks instead of their values; a page that loads a network resource.
import { describe, expect, test } from "bun:test";
import { STYLE_MEASUREMENT_FIXTURES as IDS, STYLE_MEASUREMENT_SUBJECTS } from "../src/core/test-support";
import { fixture, fixtureHash, fixtureIds } from "./index";

const hooksOf = (html: string): string[] => [...html.matchAll(/data-subject="([^"]+)"/g)].map((m) => m[1] ?? "");
const countOf = (html: string, id: string) => hooksOf(html).filter((h) => h === id).length;
// NOTE Consumer-specific naming checks live in the consuming project.

describe("style-measurements — registration (ADR-0094:D52 / plan-0648 KTD12)", () => {
  test("both control pages are registered, once each, beside every existing fixture id", () => {
    expect(Object.values(IDS)).toEqual(["style-measurements-faithful", "style-measurements-violating"]);
    expect(fixtureIds).toEqual(expect.arrayContaining([IDS.faithful, IDS.violating]));
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);
  });

  test("each page's bytes are stable across calls, and the two pages differ", () => {
    for (const id of Object.values(IDS)) expect({ id, stable: fixture(id) === fixture(id) }).toEqual({ id, stable: true });
    expect(fixtureHash(fixture(IDS.faithful))).not.toBe(fixtureHash(fixture(IDS.violating)));
  });
});

describe("style-measurements — subject hooks (ADR-0094:D52)", () => {
  test("every subject the CLI controls bind appears exactly once on each page", () => {
    expect(STYLE_MEASUREMENT_SUBJECTS.length).toBe(new Set(STYLE_MEASUREMENT_SUBJECTS).size);
    for (const page of Object.values(IDS)) {
      const html = fixture(page);
      for (const id of STYLE_MEASUREMENT_SUBJECTS) expect({ page, id, count: countOf(html, id) }).toEqual({ page, id, count: 1 });
    }
  });

  test("negative control: the two pages carry the same hook set and no other hook — they differ in each subject's value, not in its hook", () => {
    const faithful = hooksOf(fixture(IDS.faithful)).sort();
    const violating = hooksOf(fixture(IDS.violating)).sort();
    expect(faithful).toEqual([...STYLE_MEASUREMENT_SUBJECTS].sort());
    expect(violating).toEqual(faithful);
    expect(fixture(IDS.faithful)).not.toBe(fixture(IDS.violating));
  });
});

describe("style-measurements — self-owned pages (ADR-0094:D7 / plan-0648 U1)", () => {
  test("neither page references a network resource (an image is a data: URL)", () => {
    for (const page of Object.values(IDS)) {
      const html = fixture(page);
      expect({ page, network: /\bhttps?:\/\//i.test(html) }).toEqual({ page, network: false });
    }
  });
});
