// proves ADR-0094:D7 (extend the pack; reuse fixtures not verdicts) / SIS-1340:AC5 / SIS-1340:AC6 / SIS-1340:AC10
//        SIS-1340:preamble-1333-import / SIS-1340:preamble-1337-import / R39 / R41 / R43 / R45 / R47 (content hash) / R53
//        AC12 (byte-identical port) / AC13–AC17 AC20 AC25 AC28 AC41 (fixture side) / KTD11
// Plausible violators: a port that normalizes whitespace (hash drift hidden by re-copying the .mjs);
// an `alt-markup-4x4` that still carries data-subject hooks (the false-positive control is then not
// alternate markup); a fixture server that serves the wrong case or 200s on an unknown id.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fixtureHash, fixtureIds, serveFixtures } from "./index";
import type { FixtureServer } from "./index";

/** Frozen with the engine: verifier tests never read a consumer package for their oracle. */
const SUMMARY = JSON.parse(readFileSync(join(import.meta.dir, "..", "calibration", "fixture-hashes-v1.json"), "utf8")) as Record<string, string>;

const CALIBRATION = [
  "faithful", "wrapper", "oversized", "small", "larger", "transformed", "hidden-answer", "absent-answer",
  "wrong-answer", "unannotated", "map-4x4", "map-3x6", "serialized", "stable", "shifting",
];
const CHALLENGES = [
  "v1-serialized-list", "v3-iteration-order", "v4-destructive-shuffle", "v5-labeled-reorder", "v6-map-4x4", "v6-map-3x6", "alt-markup-4x4",
  "sequence-faithful", "sequence-numbered-list", "sequence-shifting-lanes",
  "class-rename", "flex-to-grid",
  "foundation",
  "font-never-resolves", "state-unreachable", "unstable-geometry",
  // SIS-1341 KTD8: the worker-outcomes family (a real served Worker; worker-outcomes.test.ts has the structure)
  "worker-outcomes-faithful", "worker-outcomes-invalid-source", "worker-outcomes-broken-error-face", "worker-outcomes-missing-asset",
  // SIS-1819 plan-0652 KTD13: the text-forms controls (src/cli/text-forms-cli.test.ts's NOTE table has the structure)
  "text-forms-faithful", "text-forms-violating",
];

describe("fixtures — the 15 calibration cases are ported byte-identically (AC12 / D7)", () => {
  test("fixtureIds contains every calibration id", () => {
    expect(fixtureIds).toEqual(expect.arrayContaining(CALIBRATION));
  });

  test.each(CALIBRATION)("sha256(fixture(%s)) equals the 2026-09-12 summary.json fixtureHash", (id) => {
    const recorded = SUMMARY[id];
    expect(recorded).toMatch(/^[0-9a-f]{64}$/);
    expect(fixtureHash(fixture(id))).toBe(recorded!);
  });

  test("`stable` and `faithful` are the same markup (the transition, not the markup, is the difference)", () => {
    expect(fixtureHash(fixture("stable"))).toBe(fixtureHash(fixture("faithful")));
  });
});

describe("fixtures — independent challenges exist and are structurally what they claim (AC16 / AC17 / AC20 / AC28 / AC41)", () => {
  test("fixtureIds contains every challenge id, and ids are unique", () => {
    expect(fixtureIds).toEqual(expect.arrayContaining(CHALLENGES));
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);
  });

  test("an unknown id throws (a generator is (id) => string; there is no default markup)", () => {
    expect(() => fixture("no-such-case")).toThrow();
  });

  test("the hash is stable across calls and is 64 hex", () => {
    for (const id of fixtureIds) {
      const a = fixtureHash(fixture(id));
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(fixtureHash(fixture(id))).toBe(a);
    }
  });

  test("alt-markup-4x4 uses table markup and NO data-subject hooks (a genuinely different adapter surface)", () => {
    const html = fixture("alt-markup-4x4");
    expect(html).toMatch(/<table/);
    expect(html).toMatch(/<th/);
    expect(html).toMatch(/<td/);
    expect(html).not.toMatch(/data-subject=/);
  });

  test("v6 maps carry the last cell of their shape; v1 is a list; v4 shuffles cell content across rows", () => {
    expect(fixture("v6-map-4x4")).toContain('data-subject="cell-3-3"');
    expect(fixture("v6-map-3x6")).toContain('data-subject="cell-2-5"');
    expect(fixture("v1-serialized-list")).toMatch(/<(ul|ol)/);
    expect(fixture("v4-destructive-shuffle")).not.toBe(fixture("v6-map-4x4"));
  });

  test("the sequence fixture has lanes, lifelines and arrows; the numbered-list substitute has an <ol> and none of them", () => {
    const seq = fixture("sequence-faithful");
    expect(seq).toMatch(/data-subject="lane-/);
    expect(seq).toMatch(/data-subject="lifeline-/);
    expect(seq).toMatch(/data-subject="arrow-/);
    const list = fixture("sequence-numbered-list");
    expect(list).toMatch(/<ol/);
    expect(list).not.toMatch(/data-subject="lane-|data-subject="lifeline-|data-subject="arrow-/);
  });

  test("refactor fixtures keep the faithful control hook but differ in markup from faithful", () => {
    for (const id of ["class-rename", "flex-to-grid"]) {
      expect(fixture(id)).toContain('data-subject="control"');
      expect(fixtureHash(fixture(id))).not.toBe(fixtureHash(fixture("faithful")));
    }
  });

  test("the foundation composition declares ordinary and specialized controls with state hooks", () => {
    const html = fixture("foundation");
    expect(html).toMatch(/data-subject="control-ordinary"/);
    expect(html).toMatch(/data-subject="control-specialized"/);
    expect(html).toMatch(/disabled/);
  });

  test("readiness fixtures: font-never-resolves declares a FontFace; state-unreachable has a click handler that never sets the after state; unstable-geometry animates every frame", () => {
    expect(fixture("font-never-resolves")).toMatch(/FontFace/);
    const unreachable = fixture("state-unreachable");
    expect(unreachable).toMatch(/addEventListener\('click'|addEventListener\("click"/);
    expect(unreachable).not.toMatch(/classList\.add\(['"]advanced['"]\)/);
    expect(fixture("unstable-geometry")).toMatch(/requestAnimationFrame/);
  });
});

describe("fixtures — serveFixtures (KTD11)", () => {
  let server: FixtureServer;
  beforeAll(() => {
    server = serveFixtures();
  });
  afterAll(() => {
    server.stop();
  });

  test("binds to 127.0.0.1 on an ephemeral port and serves ?case=<id> with the exact generator output", async () => {
    const url = server.url("faithful");
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?case=faithful$/);
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(fixture("faithful"));
  });

  test("an unknown case is 404, never a default page", async () => {
    const res = await fetch(server.url("no-such-case"));
    expect(res.status).toBe(404);
  });

  test("two servers get two different ports (port 0 each time)", () => {
    const other = serveFixtures();
    try {
      expect(other.url("faithful")).not.toBe(server.url("faithful"));
    } finally {
      other.stop();
    }
  });
});
