// SIS-1502: transport waits must terminate independently of the page's event loop.
import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { UnverifiedReason } from "../core/enums";
import { ActionKind } from "../core/schema/binding-schema";
import { controlsBinding } from "../core/test-support";
import { BrowserDeadlineError, withinDeadline } from "./deadline";
import { awaitConfirmation, performAction } from "./transition";

const binding = controlsBinding();
const confirmation = { subject: "control", count: 1 };
const pending = () => new Promise<never>(() => {});
// A stalled transport seam, not a fabricated confirmation or rendered snapshot.
const pageWithCount = (count: () => Promise<number>) =>
  ({
    locator: () => ({ count }),
    waitForTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  }) as unknown as Page;

test("an ordinary confirmation miss retains the real count rather than reporting a transport stall", async () => {
  const result = await awaitConfirmation(
    pageWithCount(async () => 0),
    binding,
    confirmation,
    25,
  );
  expect(result).toEqual({ holds: false, observed: "count=0", interrupted: false });
});

for (const kind of ["attribute", "text"] as const) {
  test(`a disappearing ${kind} subject uses the remaining budget and remains an ordinary miss`, async () => {
    const requested: number[] = [];
    const read = async (options: { timeout: number }) => {
      requested.push(options.timeout);
      await new Promise((resolve) => setTimeout(resolve, options.timeout));
      throw new Error("TimeoutError: subject disappeared");
    };
    const locator = {
      count: async () => 1,
      first() { return this; },
      getAttribute: async (_name: string, options: { timeout: number }) => read(options),
      textContent: read,
    };
    const page = { ...pageWithCount(async () => 1), locator: () => locator } as unknown as Page;
    const predicate = kind === "attribute"
      ? { subject: "control", attribute: "class", equals: "advanced" }
      : { subject: "control", text: "advanced" };
    const result = await withinDeadline("regression backstop", 1500, () =>
      awaitConfirmation(page, binding, predicate, 25),
    );
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((budget) => budget > 0 && budget <= 25)).toBe(true);
    expect(result.holds).toBe(false);
    expect(result.observed).toContain("subject disappeared");
  });
  test(`a genuinely stalled ${kind} read is fatal while a healthy read still succeeds`, async () => {
    const predicate = kind === "attribute"
      ? { subject: "control", attribute: "class", equals: "advanced" }
      : { subject: "control", text: "advanced" };
    const pageWithRead = (read: () => Promise<string>) => {
      const locator = { count: async () => 1, first() { return this; }, getAttribute: read, textContent: read };
      return { ...pageWithCount(async () => 1), locator: () => locator } as unknown as Page;
    };
    await expect(withinDeadline("regression backstop", 1500, () =>
      awaitConfirmation(pageWithRead(pending), binding, predicate, 25),
    )).rejects.toThrow(BrowserDeadlineError);
    const healthy = await awaitConfirmation(pageWithRead(async () => "advanced"), binding, predicate, 250);
    expect(healthy.holds).toBe(true);
  });
}

test("a count finishing after the semantic budget cannot start a new attribute read", async () => {
  let reads = 0;
  const locator = {
    count: async () => { await new Promise((resolve) => setTimeout(resolve, 40)); return 1; },
    first() { return this; },
    getAttribute: async () => { reads++; return "advanced"; },
  };
  const page = { ...pageWithCount(async () => 1), locator: () => locator } as unknown as Page;
  const result = await awaitConfirmation(page, binding,
    { subject: "control", attribute: "class", equals: "advanced" }, 25);
  expect(result.holds).toBe(false);
  expect(reads).toBe(0);
});

test("confirmation terminates a stalled count; a later healthy confirmation is observed", async () => {
  await expect(
    withinDeadline("regression backstop", 1500, () =>
      awaitConfirmation(pageWithCount(pending), binding, confirmation, 25),
    ),
  ).rejects.toThrow(BrowserDeadlineError);
  const healthy = await awaitConfirmation(
    pageWithCount(async () => 1),
    binding,
    confirmation,
    250,
  );
  expect(healthy).toEqual({ holds: true, observed: "count=1", interrupted: false });
});

test("confirmation bounds a stalled interrupt without accepting a concurrently observed state", async () => {
  await expect(
    withinDeadline("regression backstop", 1500, () =>
      awaitConfirmation(
        pageWithCount(async () => 1),
        binding,
        confirmation,
        25,
        pending,
      ),
    ),
  ).rejects.toThrow(BrowserDeadlineError);
});

test("native activation bounds a stalled evaluation and never produces successful action evidence", async () => {
  const page = { locator: () => ({ first: () => ({ evaluate: pending }) }) } as unknown as Page;
  const action = {
    action_id: "disabled",
    action: { kind: ActionKind.NativeDisabledActivate, subject: "control" },
    expected_after_state: "default",
  } as const;
  const result = await withinDeadline("regression backstop", 1500, () =>
    performAction(page, binding, action, 25),
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.reason).toBe(UnverifiedReason.ProducerUnavailable);
    expect(result.error.diagnostics[0]?.code).toBe("action-deadline");
  }
});

test("an inspection completing after timeout cannot dispatch a late native activation", async () => {
  let release: (disabled: boolean) => void = () => {};
  const inspection = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  let evaluations = 0;
  const page = {
    locator: () => ({
      first: () => ({
        evaluate: () => {
          evaluations++;
          return evaluations === 1 ? inspection : Promise.resolve();
        },
      }),
    }),
  } as unknown as Page;
  const action = {
    action_id: "disabled",
    action: { kind: ActionKind.NativeDisabledActivate, subject: "control" },
    expected_after_state: "default",
  } as const;
  const result = await withinDeadline("regression backstop", 1500, () =>
    performAction(page, binding, action, 25),
  );
  expect(result.ok).toBe(false);
  release(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(evaluations).toBe(1);
});
