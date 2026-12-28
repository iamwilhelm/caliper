import { expect, test } from "bun:test";
import { BrowserDeadlineError, withinDeadline } from "./deadline";

test("a never-settling browser operation has a host deadline; a later healthy operation still completes", async () => {
  const started = Date.now();
  await expect(withinDeadline("observation", 25, () => new Promise(() => {}))).rejects.toBeInstanceOf(BrowserDeadlineError);
  expect(Date.now() - started).toBeLessThan(500);
  expect(await withinDeadline("healthy", 100, async () => 42)).toBe(42);
});

test("an operation error remains an error, rather than becoming a timeout or pass", async () => {
  const error = new Error("invalid locator");
  await expect(withinDeadline("observation", 100, async () => { throw error; })).rejects.toBe(error);
});
