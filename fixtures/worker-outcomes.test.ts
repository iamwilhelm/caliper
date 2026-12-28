// proves SIS-1341:AC2 / SIS-1341:AC4 / SIS-1341:AC6 (case constructions i, iii, iv) / SIS-1341:AC7 (R19: every supporting family exercised on a real row)
//        ADR-0094:D7 (faithful + defective pairs) / ADR-0094:C-legacy-4 / R20 / R21 / R33 (fixture half of case i) / S13 / S14 / FM-12 / KTD8
// The worker-outcomes family is a project-agnostic surface with a REAL served Worker script so every
// classification guard has a faithful control and an intended-reason violating control. The page mirrors
// the product's semantic DOM (F9) so one contract shape binds both.
// Plausible violators: a stale pinned Worker hash (the calibration obligations file then declares a hash the
// server never serves — the control is equality with the served bytes); a fixture that starts the Worker
// before `load` (navigation held open); a broken-face fixture that still retains the source.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fixtureHash, fixtureIds, serveFixtures } from "./index";
import type { FixtureServer } from "./index";
import { LAYOUT_WORKER_SHA256, WORKER_PATH } from "./worker-outcomes";
import { D2_NODES, D2_SOURCE_LINES, WORKER_OUTCOMES_FIXTURES as IDS } from "../src/core/test-support";
import { prepareRun } from "../src/core/evaluate/prepare-run";

const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
/** These declaration inputs are frozen with the engine, not borrowed from a consumer package. */
const CALIBRATION = join(import.meta.dir, "..", "calibration", "inputs");
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

describe("worker-outcomes — registration (FM-12 / KTD8)", () => {
  test("the eight ids are registered, unique, and each generator yields distinct markup", () => {
    const ids = Object.values(IDS);
    expect(ids).toEqual(["worker-outcomes-faithful", "worker-outcomes-invalid-source", "worker-outcomes-broken-error-face", "worker-outcomes-missing-asset", "worker-outcomes-fake-worker", "worker-outcomes-unlabeled-nodes", "worker-outcomes-disconnected-edges", "worker-outcomes-stub-edges"]);
    expect(fixtureIds).toEqual(expect.arrayContaining(ids));
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);
    expect(new Set(ids.map((id) => fixtureHash(fixture(id)))).size).toBe(8);
  });

  test("WORKER_PATH is the served script path and LAYOUT_WORKER_SHA256 is a sha256 hex", () => {
    expect(WORKER_PATH).toBe("/layout-worker.js");
    expect(LAYOUT_WORKER_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("worker-outcomes — the faithful page mirrors the product's semantic DOM (F9)", () => {
  test("declares the block host, constructs `new Worker(WORKER_PATH)` on load, races a 1500 ms deadline that yields `layout timeout`, and retains the authored source in the error face", () => {
    const html = fixture(IDS.faithful);
    expect(html).toContain('data-component-block-id="component-fixture-0"');
    expect(html).toMatch(/new Worker\((["'])\/layout-worker\.js\1/);
    expect(html).toMatch(/addEventListener\((["'])load\1|window\.onload/);
    expect(html).toContain("1500");
    expect(html).toContain("layout timeout");
    // NOTE the retained source may be HTML-escaped inside the <pre>; either spelling proves retention.
    for (const line of D2_SOURCE_LINES) expect({ line, present: html.includes(line) || html.includes(escapeHtml(line)) }).toEqual({ line, present: true });
  });

  test("the authored node names are in the page's graph (the rendered g[data-id] ids are asserted in the browser suites)", () => {
    const html = fixture(IDS.faithful);
    for (const n of D2_NODES) expect(html).toContain(n);
  });
});

describe("worker-outcomes — the defective constructions (cases i and iii; R21 invalid source)", () => {
  test("missing-asset references /layout-worker-missing.js and never the real Worker path (case i: an ambient failure with no declared trigger)", () => {
    const html = fixture(IDS.missingAsset);
    expect(html).toContain("/layout-worker-missing.js");
    expect(html).not.toContain(`"${WORKER_PATH}"`);
    expect(html).toContain('data-component-block-id="component-fixture-0"');
  });

  test("broken-error-face renders the error face WITHOUT a <pre> (the source is dropped) — case iii's rule-violation control", () => {
    const html = fixture(IDS.brokenErrorFace);
    expect(html).toContain('data-diagram-face="error"');
    expect(html).not.toMatch(/<pre[\s>]/);
    expect(html).not.toBe(fixture(IDS.faithful));
  });

  test("invalid-source shows raw editable text with a source-located lint marker and NO diagram block at all", () => {
    const html = fixture(IDS.invalidSource);
    expect(html).toMatch(/class="[^"]*\bcm-content\b/);
    expect(html).toMatch(/class="[^"]*\bcm-lintRange\b[^"]*\bcm-lintRange-error\b|class="[^"]*\bcm-lintRange-error\b[^"]*\bcm-lintRange\b/);
    expect(html).not.toMatch(/data-component-block-id/);
    expect(html).not.toMatch(/data-diagram-face/);
    expect(html).not.toMatch(/new Worker\(/);
  });

  // SIS-1367 #3 / #8 negative controls.
  test("fake-worker fetch()es the genuine Worker path and constructs NO Worker (CRH-0035: fetched bytes are not an exercised boundary)", () => {
    const html = fixture(IDS.fakeWorker);
    expect(html).toMatch(/fetch\((["'])\/layout-worker\.js\1/);
    expect(html).not.toMatch(/new Worker\(/);
    expect(html).toContain('data-component-block-id="component-fixture-0"');
  });

  test("unlabeled-nodes and disconnected-edges construct the REAL Worker (the served dependency is exercised; the figure is what is wrong)", () => {
    for (const id of [IDS.unlabeledNodes, IDS.disconnectedEdges, IDS.stubEdges]) {
      const html = fixture(id);
      expect({ id, worker: /new Worker\((["'])\/layout-worker\.js\1/.test(html) }).toEqual({ id, worker: true });
      expect(html).not.toBe(fixture(IDS.faithful));
    }
    expect(fixture(IDS.unlabeledNodes)).toContain("DROP_LABELS = true");
    expect(fixture(IDS.disconnectedEdges)).toContain("DISCONNECT_EDGES = true");
    expect(fixture(IDS.stubEdges)).toContain("STUB_EDGES = true");
  });

  test("the faithful and broken-face pages share the Worker path (one stub script induces the fault on both)", () => {
    expect(fixture(IDS.brokenErrorFace)).toContain(`"${WORKER_PATH}"`);
  });
});

describe("worker-outcomes — the served Worker script (KTD8 / F8)", () => {
  let server: FixtureServer;
  beforeAll(() => {
    server = serveFixtures();
  });
  afterAll(() => {
    server.stop();
  });
  const origin = () => new URL(server.url(IDS.faithful)).origin;

  test("GET /layout-worker.js is 200 text/javascript and its bytes hash to LAYOUT_WORKER_SHA256", async () => {
    const res = await fetch(`${origin()}${WORKER_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/^text\/javascript/);
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.byteLength).toBeGreaterThan(0);
    expect(sha256(body)).toBe(LAYOUT_WORKER_SHA256);
  });

  test("the Worker speaks the elk-shaped protocol: `register` → data, `layout` → data | error", async () => {
    const script = await (await fetch(`${origin()}${WORKER_PATH}`)).text();
    expect(script).toMatch(/register/);
    expect(script).toMatch(/layout/);
    expect(script).toMatch(/postMessage/);
    expect(script).toMatch(/onmessage|addEventListener\((["'])message\1/);
  });

  test("GET /layout-worker-missing.js is 404 (the missing-asset fixture's packaging regression is real, not simulated)", async () => {
    expect((await fetch(`${origin()}/layout-worker-missing.js`)).status).toBe(404);
  });

  test("the calibration hashes of the pre-existing fixtures are unchanged by the new server branch", async () => {
    const res = await fetch(server.url("faithful"));
    expect(await res.text()).toBe(fixture("faithful"));
  });
});

describe("worker-outcomes — the frozen calibration files pin the SERVED identities (AC7 / R25)", () => {
  const prepared = prepareRun({
    dvl: readFileSync(join(CALIBRATION, "worker-outcomes.dvl"), "utf8"),
    obligations: JSON.parse(readFileSync(join(CALIBRATION, "worker-outcomes-obligations.json"), "utf8")),
    profile: JSON.parse(readFileSync(join(CALIBRATION, "..", "profile", "frozen-profile-v1.json"), "utf8")),
  });
  if (!prepared.ok) throw new Error(prepared.error.message);
  const { binding, obligations, program } = prepared.value;
  const healthy = obligations.obligations.find((o) => o.source_obligation_id === "WORKER:T5")?.outcome;

  test("the healthy entry's closing_asset.expected_sha256 equals LAYOUT_WORKER_SHA256 (a stale pin is the violator)", () => {
    expect(healthy?.closing_asset?.expected_sha256).toBe(LAYOUT_WORKER_SHA256);
  });

  test("the invalid entry's invalid_fixture_ref.fixture_hash equals sha256(fixture(worker-outcomes-invalid-source))", () => {
    const invalid = obligations.obligations.find((o) => o.source_obligation_id === "WORKER:AC7")?.outcome;
    expect(invalid?.invalid_fixture_ref?.fixture_hash).toBe(fixtureHash(fixture(IDS.invalidSource)));
  });

  test("the healthy entry declares all five supporting families so AC7's 'each family exercised' is a real row", () => {
    const families = healthy?.supporting_evidence?.map((s): string => s.family).sort();
    expect(families).toEqual(["asset-url-assertion", "build-completion", "fake-worker", "injected-result", "source-compile"]);
  });

  test("the binding declares the observed asset and both triggers, and the DVL cites T5/T6/S7/AC7", () => {
    expect(binding.observed_assets).toHaveLength(1);
    expect(binding.fault_triggers).toHaveLength(2);
    expect(program.refusals).toEqual([]);
    expect(program.problems).toEqual([]);
    const cited = new Set(program.claims.map((claim) => claim.source_obligation_id));
    expect([...cited].sort()).toEqual(["WORKER:AC7", "WORKER:S7", "WORKER:T5", "WORKER:T6"]);
  });
});
