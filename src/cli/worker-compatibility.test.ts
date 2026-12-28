import { expect, test } from "bun:test";
import { controlsBinding } from "../core/test-support";
import { collectMatrixGroups } from "./browser-scheduler";
import { pinFixtureRecord, throwIfPageDeadline } from "./collect-page";
import { runMatrix, uniformMatrixPlan, type MatrixDriver, type MatrixPlan } from "./matrix";
import type { Page } from "playwright";
import { UnverifiedReason } from "../core/enums";
import { BrowserDeadlineError } from "../browser/deadline";
import { ActionKind } from "../core/schema/binding-schema";
import { performAction } from "../browser/transition";

test("parallel captures retain serial arrival semantics when a control is desktop-only", async () => {
  const plan: MatrixPlan = uniformMatrixPlan({
    binding: controlsBinding(),
    states: ["default", "advanced"],
    viewports: [
      { w: 1280, h: 720 },
      { w: 375, h: 812 },
    ],
    transitions: [],
  });
  const collect = async (lane: MatrixPlan) => {
    let width = 0;
    let held = "default";
    const observed: string[] = [];
    const driver: MatrixDriver = {
      async newContext() {},
      async goto() {
        held = "default";
      },
      async setViewportSize(viewport) {
        width = viewport.w;
      },
      async setTextSize() {},
      async detectStates() {
        return [held];
      },
      async driveAction() {
        if (width < 768) throw new Error("arrival control is hidden on mobile");
        held = "advanced";
      },
      async awaitRequestedState(state) {
        if (held !== state) throw new Error("state not observed");
      },
      async capture(cell) {
        observed.push(`${cell.state_id}:${cell.viewport.w}:${held}`);
        return { wall_ms: 1 };
      },
      async captureTransition() {},
      // SIS-1818: MatrixDriver's step members; this double holds no step.
      async runStep() { throw new Error("this double declares no data-change or scroll step"); }, async loadIdentity() { return 0; }, async holdScroll() { return { ok: true as const, value: undefined }; },
    };
    const result = await runMatrix(lane, driver);
    expect(result.ok).toBe(true);
    return observed;
  };
  const serial = (await collectMatrixGroups(plan, 1, collect)).flat().sort();
  const parallel = (await collectMatrixGroups(plan, 2, collect)).flat().sort();
  expect(parallel).toEqual(serial);
});

for (const mobileHidden of [false, true]) {
  test(`transition setup uses its target viewport in either order and worker mode (mobile hidden=${mobileHidden})`, async () => {
    const viewports = [{ w: 1280, h: 720 }, { w: 375, h: 812 }];
    const collect = async (lane: MatrixPlan) => {
      let width = 0;
      let held = "default";
      let loads = 0;
      const resetWidths: number[] = [];
      const captures: number[] = [];
      const driver: MatrixDriver = {
        async newContext() {},
        async goto() { held = "default"; if (++loads > 1) resetWidths.push(width); },
        async setViewportSize(viewport) { width = viewport.w; },
        async setTextSize() {},
        async detectStates() { return [held]; },
        async driveAction() { if (!mobileHidden || width >= 768) held = "advanced"; },
        async awaitRequestedState() {},
        async capture() { return { wall_ms: 1 }; },
        async captureTransition() { expect(held).toBe("advanced"); captures.push(width); held = "default"; },
        // SIS-1818: MatrixDriver's step members; this double holds no step.
        async runStep() { throw new Error("this double declares no data-change or scroll step"); }, async loadIdentity() { return 0; }, async holdScroll() { return { ok: true as const, value: undefined }; },
      };
      const result = await runMatrix(lane, driver);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      expect(resetWidths).toEqual(lane.transitions.map((entry) => entry.viewport.w));
      return { captures, failures: result.value.collection_failures.map((failure) => failure.state_id) };
    };
    for (const ordered of [viewports, [...viewports].reverse()]) {
      const plan: MatrixPlan = uniformMatrixPlan({
        binding: controlsBinding(), states: ["advanced"], document: { fixture_id: "faithful" }, viewports,
        transitions: ordered.map((viewport) => ({ viewport, transition: { from: "advanced", to: "default", action_id: "reset" } })),
      });
      for (const workers of [1, 2] as const) {
        const results = await collectMatrixGroups(plan, workers, collect);
        expect(results.flatMap((r) => r.captures).sort()).toEqual(mobileHidden ? [1280] : [1280, 375]);
        expect(results.flatMap((r) => r.failures)).toEqual(mobileHidden ? ["advanced|reset"] : []);
      }
    }
  });
}

test("a stalled action aborts its lane before state confirmation or further measurement", async () => {
  const action = {
    action_id: "advance",
    action: { kind: ActionKind.Keys, keys: "ArrowRight" },
    expected_after_state: "advanced",
  } as const;
  const binding = { ...controlsBinding(), actions: [action] };
  const page = { keyboard: { press: () => new Promise<never>(() => {}) } } as unknown as Page;
  let measurements = 0;
  let confirmations = 0;
  const driver: MatrixDriver = {
    async newContext() {},
    async goto() {},
    async setViewportSize() {},
    async setTextSize() {},
    async detectStates() {
      return ["default"];
    },
    async driveAction() {
      const result = await performAction(page, binding, action, 25);
      if (!result.ok) throwIfPageDeadline(result.error, 25);
    },
    async awaitRequestedState() {
      confirmations++;
    },
    async capture() {
      measurements++;
      return { wall_ms: 1 };
    },
    async captureTransition() {},
    // SIS-1818: MatrixDriver's step members; this double holds no step.
    async runStep() { throw new Error("this double declares no data-change or scroll step"); }, async loadIdentity() { return 0; }, async holdScroll() { return { ok: true as const, value: undefined }; },
  };
  const result = await runMatrix(
    uniformMatrixPlan({
      binding,
      states: ["advanced"],
      viewports: [{ w: 375, h: 812 }],
      transitions: [],
      document: { fixture_id: "faithful" },
    }),
    driver,
  );
  expect(result.ok).toBe(false);
  expect(measurements).toBe(0);
  expect(confirmations).toBe(0);
});

test("initial fixture identity is pinned once across lanes, including DOM-content fallback", async () => {
  const initial = {
    id: "fixture",
    files: [{ path: "document", sha256: "initial-source" }],
    identity_source: "initial document",
  };
  const later = {
    ...initial,
    files: [{ path: "document", sha256: "responsive-dom" }],
    identity_source: "later viewport/time dependent DOM",
  };
  const cache = new Map<string, Promise<typeof initial>>();
  let reads = 0;
  const records = await Promise.all([
    pinFixtureRecord(cache, "fixture", async () => {
      reads++;
      return initial;
    }),
    pinFixtureRecord(cache, "fixture", async () => {
      reads++;
      return later;
    }),
  ]);
  expect(records).toEqual([initial, initial]);
  expect(reads).toBe(1);
  await expect(
    pinFixtureRecord(cache, "other", async () => {
      throw new Error("no source");
    }),
  ).rejects.toThrow("no source");
});

test("explicit discard aborts even when the diagnostic phase is unfamiliar", () => {
  expect(() => throwIfPageDeadline({ reason: UnverifiedReason.ProducerUnavailable, page_disposition: "discard", diagnostics: [{ code: "future-observer-transport", message: "pending browser work" }] }, 25)).toThrow(BrowserDeadlineError);
});

test("explicit reuse is not promoted to fatal by a familiar-looking deadline diagnostic", () => {
  for (const code of ["collector-deadline", "action-deadline", "transition-deadline", "interaction-deadline"]) {
    expect(() => throwIfPageDeadline({ reason: UnverifiedReason.StateUnreachable, page_disposition: "reuse", diagnostics: [{ code, message: "ordinary responsive observation miss" }] }, 25)).not.toThrow();
  }
});
