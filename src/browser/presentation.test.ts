// NOTE this protocol seam proves ownership/order, not rendered timing. Healthy real-browser
// deterministic snapshots remain covered by interaction.test.ts and the base-url CLI controls.
import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { BrowserDeadlineError } from "./deadline";
import { withSnapshotPresentation } from "./presentation";

test("fatal snapshot work leaves capture style disposal to the page owner", async () => {
  const calls: string[] = [];
  const fatal = new BrowserDeadlineError("unfamiliar snapshot transport", 25);
  const page = {
    async addStyleTag() {
      calls.push("install");
      return { async evaluate() { calls.push("remove"); } };
    },
    async evaluate() { calls.push("page work"); },
  } as unknown as Page;
  await expect(withSnapshotPresentation(page, "deterministic", 100, async () => {
    calls.push("snapshot");
    throw fatal;
  })).rejects.toBe(fatal);
  expect(calls).toEqual(["install", "snapshot"]);
});

test("a responsive snapshot acknowledges capture style removal before resolving or starting input", async () => {
  const calls: string[] = [];
  let signalRemoval!: () => void;
  const removalStarted = new Promise<void>((resolve) => { signalRemoval = resolve; });
  let acknowledge!: () => void;
  const acknowledgment = new Promise<void>((resolve) => { acknowledge = resolve; });
  const page = {
    async addStyleTag() {
      calls.push("install");
      return { async evaluate() {
        calls.push("removal pending");
        signalRemoval();
        await acknowledgment;
        calls.push("removal acknowledged");
      } };
    },
  } as unknown as Page;
  let resolved = false;
  const capture = withSnapshotPresentation(page, "deterministic", 1000, async () => {
    calls.push("snapshot");
    return 42;
  }).then((value) => { resolved = true; calls.push("capture resolved"); return value; });
  await removalStarted;
  expect(resolved).toBe(false);
  expect(calls).toEqual(["install", "snapshot", "removal pending"]);
  acknowledge();
  expect(await capture).toBe(42);
  calls.push("input");
  expect(calls).toEqual(["install", "snapshot", "removal pending", "removal acknowledged", "capture resolved", "input"]);
});

test("an ordinary responsive snapshot error still releases presentation and preserves the error", async () => {
  const calls: string[] = [];
  const failure = new Error("responsive snapshot observation miss");
  const page = { async addStyleTag() {
    calls.push("install");
    return { async evaluate() { calls.push("removal acknowledged"); } };
  } } as unknown as Page;
  await expect(withSnapshotPresentation(page, "deterministic", 100, async () => {
    calls.push("snapshot");
    throw failure;
  })).rejects.toBe(failure);
  expect(calls).toEqual(["install", "snapshot", "removal acknowledged"]);
});
