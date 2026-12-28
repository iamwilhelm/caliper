// NOTE these declared transport seams support budget allocation only; they are not browser
// input/rendering evidence. A short settling read consumes budget on a virtual clock before a detached read.
import { expect, spyOn, test } from "bun:test";
import type { Page } from "playwright";
import { BrowserDeadlineError, withinDeadline } from "../browser/deadline";
import { controlsBinding } from "../core/test-support";
import { detectStates } from "./collect-page";

const binding = {
  ...controlsBinding(),
  states: controlsBinding().states.map((state) => ({ ...state, confirmation: { subject: "body", attribute: "data-phase", equals: state.state_id } })),
};
function pageWithRead(read: (options: { timeout: number }) => Promise<string>, count: () => Promise<number> = async () => 1) {
  const locator = { count, first() { return this; }, getAttribute: async (_attribute: string, options: { timeout: number }) => read(options) };
  return { locator: () => locator } as unknown as Page;
}

/**
 * NOTE a read that "takes" time advances one virtual clock, which both discovery clocks read: the phase budget's
 * `performance.now()` and the confirmation read's `Date.now()` deadline. A double that slept its timeout on a real
 * timer could not spend the budget exactly. Bun fires `setTimeout` up to ~0.8 ms before its delay, and the read's
 * deadline is on whole-millisecond `Date.now()`. So the detached read could return with a sub-millisecond remainder,
 * and discovery went on to its next poll (`page.waitForTimeout`, which this double does not have): 4 runs in 199
 * failed that way. On the virtual clock, a read handed the remainder ends exactly at the deadline. The deadline
 * backstops stay on real timers; they only bound a hang. The fake reads settle in microtasks, so no timer or I/O
 * callback of another test or file runs while the global clocks are replaced.
 */
async function onVirtualClock<T>(run: (advance: (ms: number) => void) => Promise<T>): Promise<T> {
  let now = 1_000_000;
  const monotonic = spyOn(performance, "now").mockImplementation(() => now);
  const wall = spyOn(Date, "now").mockImplementation(() => now);
  try {
    return await run((ms) => { now += ms; });
  } finally {
    monotonic.mockRestore();
    wall.mockRestore();
  }
}

test("state discovery finds a healthy held state within its semantic budget", async () => {
  expect(await detectStates(pageWithRead(async () => "default"), binding, 250)).toEqual(["default"]);
});

test("a detached later state receives only the remaining composite budget and stays semantic", async () => {
  const requested: number[] = [];
  const result = await onVirtualClock((advance) => {
    const page = pageWithRead(async (options) => {
      requested.push(options.timeout);
      if (requested.length === 1) {
        advance(40);
        return "neither";
      }
      // A detached subject never answers, so Playwright rejects after the whole timeout it was handed.
      advance(options.timeout);
      throw new Error("TimeoutError: subject detached");
    });
    return withinDeadline("discovery regression backstop", 2000, () => detectStates(page, binding, 80));
  });
  expect(result).toEqual([]);
  // The first read may use the whole budget; the later one gets only what the settling read left (80 − 40).
  expect(requested).toEqual([80, 40]);
});

test("a count resolving after semantic expiry cannot start an attribute read", async () => {
  let reads = 0;
  const page = pageWithRead(async () => { reads++; return "default"; }, async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return 1;
  });
  expect(await detectStates(page, binding, 80)).toEqual([]);
  expect(reads).toBe(0);
});

test("a nonsettling state read is a typed transport failure, contrasted with the healthy control", async () => {
  await expect(withinDeadline("discovery regression backstop", 2000, () =>
    detectStates(pageWithRead(() => new Promise<never>(() => {})), binding, 25),
  )).rejects.toThrow(BrowserDeadlineError);
  expect(await detectStates(pageWithRead(async () => "advanced"), binding, 250)).toEqual(["advanced"]);
});
