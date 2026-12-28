// proves SIS-1341 spec T7 ("no confirmation holds WITHIN TIMEOUT" — an accounting artifact must not read as unreachable)
//        ADR-0094:D4 step 5 (a confirmation is OBSERVED) / R23 (bounded) / KTD7 (the CLI awaits the requested state)
// `awaitConfirmation(page, binding, confirmation, timeout_ms)` polls an observation predicate until it holds
// or the bound elapses. It is exported from transition.ts so the CLI can await the requested state before
// `detectStates` (the live doc surface needs ~33 s; the timeout fault state ≥ 5.5 s by construction).
// Plausible violators: a single immediate observation (the delayed control fails); a wait that never gives
// up (the timeout control exceeds its bound); a wait that returns `holds: true` from the binding's label.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { serveFixtures } from "../../fixtures/index";
import type { FixtureServer } from "../../fixtures/index";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { confirmAdvanced, confirmDefault, confirmRendered, controlsBinding, WORKER_OUTCOMES_FIXTURES as FIXTURES, workerOutcomesBinding } from "../core/test-support";
import { awaitConfirmation } from "./transition";
import { bounded } from "./test-deadlines";

let browser: Browser;
let server: FixtureServer;
let context: BrowserContext;
let page: Page;

beforeAll(bounded(async () => {
  browser = await launchVerifierBrowser();
  server = serveFixtures();
}));
afterAll(bounded(async () => {
  server.stop();
  await closeVerifierBrowser(browser);
}));
beforeEach(bounded(async () => {
  context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 } });
  page = await createVerifierPage(context, browser);
}));
afterEach(bounded(async () => {
  await closeVerifierContext(context, browser);
}));

describe("awaitConfirmation — waits for a confirmation that becomes true later (KTD7)", () => {
  test("a confirmation that turns true after ~1200 ms holds, with the observed value, well inside a 5000 ms bound", async () => {
    await page.goto(server.url("faithful"));
    await page.evaluate(() => {
      setTimeout(() => document.body.classList.add("advanced"), 1200);
    });
    const started = Date.now();
    const res = await awaitConfirmation(page, controlsBinding(), confirmAdvanced, 5000);
    const elapsed = Date.now() - started;
    expect(res.holds).toBe(true);
    expect(res.observed).toContain("advanced");
    expect(elapsed).toBeGreaterThanOrEqual(1000);
    expect(elapsed).toBeLessThan(5000);
  }, 10000);

  test("a confirmation that already holds resolves immediately (no minimum wait)", async () => {
    await page.goto(server.url("faithful"));
    const started = Date.now();
    const res = await awaitConfirmation(page, controlsBinding(), confirmDefault, 5000);
    expect(res.holds).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("the worker-outcomes faithful page reaches `rendered` only after its Worker lays out — awaiting the binding's confirmation observes it", async () => {
    await page.goto(server.url(FIXTURES.faithful));
    const res = await awaitConfirmation(page, workerOutcomesBinding(), confirmRendered, 8000);
    expect(res.holds).toBe(true);
    expect(res.observed).toContain("rendered");
  }, 15000);
});

describe("awaitConfirmation — gives up honestly at the bound (T7)", () => {
  test("a confirmation that never holds returns holds: false after ≈ the timeout, never earlier and never much later", async () => {
    await page.goto(server.url("faithful"));
    const started = Date.now();
    const res = await awaitConfirmation(page, controlsBinding(), confirmAdvanced, 1500);
    const elapsed = Date.now() - started;
    expect(res.holds).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(1400);
    expect(elapsed).toBeLessThan(6000);
  }, 10000);

  test("the observed value on a miss is the actual attribute value, not the binding's expected label", async () => {
    await page.goto(server.url("faithful"));
    const res = await awaitConfirmation(page, controlsBinding(), confirmAdvanced, 300);
    expect(res.holds).toBe(false);
    expect(res.observed).not.toBe("advanced");
  });
});
