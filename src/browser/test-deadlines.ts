// NOTE SIS-1769 — deadlines for the waits a test file starts OUTSIDE a test body. bun 1.2.21's `--timeout`
// bounds a test body only: a beforeAll/afterAll/beforeEach/afterEach that never settles hangs the whole run
// with no failure line and no summary, and `Bun.spawnSync` blocks the event loop, so a test's own timeout
// cannot fire while a spawned CLI runs. This suite hung twice that way on 2026-11-15 (a 902 s stall and a
// 7 h hang), each time a page that stopped answering protocol calls while another session's Chromium loaded
// the machine. A bound never changes a passing test's outcome; it turns an endless wait into a named
// failure. src/hook-deadlines.test.ts keeps every async hook and CLI spawn in the package on these.
//
// knip: imported only by *.test.ts files, so it is listed in knip.json `ignore` like core/test-support.ts.
import { withinDeadline } from "./deadline";

/** Above every bounded browser step a hook chains (launch 15 s, context and page 5 s each, a 30 s navigation). */
export const HOOK_DEADLINE_MS = 90_000;

/**
 * The largest per-test budget a CLI test file gives a run, so the spawn's own bound never ends a run its
 * test would have allowed; pair it with `killSignal: "SIGKILL"`.
 */
export const CLI_SPAWN_DEADLINE_MS = 180_000;

/** A hook body bun will not time out, raced against a deadline: `beforeAll(bounded(async () => { … }))`. */
export function bounded(body: () => Promise<void>, deadline_ms: number = HOOK_DEADLINE_MS): () => Promise<void> {
  return () => withinDeadline("test hook", deadline_ms, body);
}
