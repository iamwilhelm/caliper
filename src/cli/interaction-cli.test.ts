import { withBinding } from "../core/test-binding";
// NOTE these runs exercise the actual CLI driver and served browser; fake MatrixDrivers
// cannot close readiness/input/rendered timing. They run in this process on the file's one browser
// (src/cli/test-cli.ts), awaited, so the fixture server keeps serving.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { obligationsFor, profileV1 } from "../core/test-support";
import { SetupStepKind, ViewportClass } from "../core/enums";
import { serveTimingFixture, timingBinding } from "../browser/interaction-test-support";
import { bounded } from "../browser/test-deadlines";
import { cli, closeCliBrowser, controlsHeader, stableRows } from "./test-cli";

const temporary = mkdtempSync(join(tmpdir(), "dv-interaction-cli-"));
let server: ReturnType<typeof serveTimingFixture>;
beforeAll(() => { server = serveTimingFixture(); });
afterAll(() => { server.stop(); rmSync(temporary, { recursive: true, force: true }); });
afterAll(bounded(closeCliBrowser));

function objects(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(objects);
  if (value === null || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  return [record, ...Object.values(record).flatMap(objects)];
}
async function run(delay: number, workers: number, mode: { baseUrl?: boolean; legacy?: boolean } = {}) {
  const input = mkdtempSync(join(temporary, "case-"));
  const out = join(input, "out");
  // Both rules request an actual transition; resizing an established state does not replay arrival.
  const measuredBinding = timingBinding();
  const { response: _response, ...legacyAction } = measuredBinding.actions[0]!;
  const binding = { ...measuredBinding, actions: mode.legacy ? [legacyAction] : measuredBinding.actions,
    states: mode.baseUrl ? measuredBinding.states.map((state, index) => ({ ...state, setup: index === 0 ? [{ kind: SetupStepKind.Navigate, fixture_id: "faithful" }] : [] })) : measuredBinding.states };
  writeFileSync(join(input, "contract.dvl"), withBinding(controlsHeader + stableRows("mobile") + stableRows("desktop"), binding));
  const fixtureServer = mode.baseUrl ? serveTimingFixture({ persistentAnimation: true, responseDelay: delay }) : server;
  const listed = obligationsFor(["DSB-9200:C19"]);
  const obligations = { ...listed, obligations: listed.obligations.map((entry) => ({ ...entry, applicability: { ...entry.applicability, viewport: ViewportClass.Both } })) };
  for (const [name, value] of Object.entries({ obligations, profile: profileV1() })) {
    writeFileSync(join(input, `${name}.json`), JSON.stringify(value));
  }
  try {
    const { code, stderr } = await cli(["run",
      "--contract", join(input, "contract.dvl"),
      "--obligations", join(input, "obligations.json"), "--profile", join(input, "profile.json"),
      ...(mode.baseUrl ? ["--base-url", new URL(fixtureServer.url()).origin] : ["--url", fixtureServer.url({ responseDelay: delay })]), "--state", "default,advanced",
      "--viewport", "375x812,1280x720", "--workers", String(workers), "--out", out,
    ]);
    const summary = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")) as unknown;
    return { code, stderr, records: objects(summary) };
  } finally { if (mode.baseUrl) fixtureServer.stop(); }
}

describe("CLI — measured transitions retain browser evidence in both viewport lanes", () => {
  test("legacy actions remain unmeasured on both real CLI arrival and transition routes", async () => {
    const result = await run(320, 1, { legacy: true });
    expect(result.code).toBe(0);
    expect(result.records.filter((record) => record.kind === "visible-response")).toEqual([]);
    expect(result.records.some((record) => record.code === "timing-contract-missing")).toBe(false);
  }, 60000);
  for (const delay of [0, 320]) {
    test(`base_url persistent animation ${delay === 0 ? "captures both snapshot states with authored input" : "rejects authored slow response"}`, async () => {
      const result = await run(delay, 1, { baseUrl: true });
      if (delay === 0) {
        const failures = result.records.filter((record) => record.status === "unverified" || record.status === "violated").map((record) => ({ code: record.code, message: record.message, rationale: record.rationale }));
        expect({ code: result.code, failures }).toEqual({ code: 0, failures: [] });
        expect(result.records.filter((record) => record.kind === "visible-response").length).toBeGreaterThanOrEqual(2);
      } else {
        expect(result.code).not.toBe(0);
        expect(result.records.filter((record) => record.kind === "visible-response")).toEqual([]);
        expect(result.records.some((record) => record.code === "response-too-late" || record.code === "response-unobserved")).toBe(true);
      }
    }, 60000);
  }
  for (const workers of [1, 2]) {
    test(`healthy real caller chain records trusted prompt receipts with workers=${workers}`, async () => {
      const result = await run(0, workers);
      const failures = result.records.filter((record) => record.status === "violated" || record.status === "unverified" || record.code)
        .map((record) => ({ status: record.status, reason: record.unverified_reason, code: record.code, rationale: record.rationale }));
      expect({ code: result.code, stderr: result.stderr, failures }).toEqual({ code: 0, stderr: result.stderr, failures: [] });
      const receipts = result.records.filter((record) => record.kind === "visible-response");
      expect(receipts.length).toBeGreaterThanOrEqual(2);
      const widths = new Set<number>();
      for (const receipt of receipts) {
        expect(receipt.ceiling_ms).toBe(150);
        expect(typeof receipt.response_ms).toBe("number");
        expect(receipt.response_ms as number).toBeGreaterThan(0);
        expect(receipt.response_ms as number).toBeLessThanOrEqual(150);
        expect(receipt.input).toMatchObject({ trusted: true, action_id: "advance" });
        const input = receipt.input as Record<string, unknown>;
        const viewport = input.viewport as { w: number; h: number };
        widths.add(viewport.w);
      }
      expect([...widths].sort((a, b) => a - b)).toEqual([375, 1280]);
    }, 60000);
    test(`late response fails despite eventual stable terminal state with workers=${workers}`, async () => {
      const result = await run(320, workers);
      expect(result.code).not.toBe(0);
      expect(result.records.filter((record) => record.kind === "visible-response")).toEqual([]);
      expect(result.records.some((record) => record.code === "response-too-late" || record.code === "response-unobserved")).toBe(true);
    }, 60000);
  }
});
