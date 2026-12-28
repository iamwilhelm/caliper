import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { withinDeadline } from "./deadline";
import { resetScrollForCapture } from "./page-script";
import { awaitReadiness } from "./readiness";
import { collectSnapshot } from "./snapshot";
import { controlsBinding, manifestRef } from "../core/test-support";
import { bounded } from "./test-deadlines";

// NOTE the first two cases share one browser and open their own contexts on it. The third case's subject is that a
// blocked context shutdown closes its browser, so it launches the browser it destroys.
let browser: Browser;
beforeAll(bounded(async () => { browser = await launchVerifierBrowser(); }));
afterAll(bounded(async () => { await closeVerifierBrowser(browser); }));

test("withheld animation frames terminate both samplers without leaving a pending page evaluation", async () => {
  const context = await createVerifierContext(browser);
  const page = await createVerifierPage(context, browser);
  await page.setContent("<body>healthy</body>");
  expect((await page.evaluate(resetScrollForCapture, 5)).window_y).toBe(0);
  await page.evaluate(() => { window.requestAnimationFrame = () => 1; });
  const evaluate = page.evaluate.bind(page);
  let inflight = 0;
  // Observe real protocol operations; do not synthesize the sampler's result.
  page.evaluate = ((...args: Parameters<typeof page.evaluate>) => {
    inflight++;
    return evaluate(...args).finally(() => { inflight--; });
  }) as typeof page.evaluate;
  await expect(withinDeadline("test scroll reset", 1500,
    () => page.evaluate(resetScrollForCapture, { maxAttempts: 5, timeoutMs: 100 }))).rejects.toThrow("scroll reset did not settle");
  const readiness = await withinDeadline("test readiness", 1500, () => awaitReadiness(page, [], 100));
  expect(readiness.ready).toBe(false);
  expect(inflight).toBe(0);
  await closeVerifierContext(context, browser);
  const healthyContext = await createVerifierContext(browser);
  const healthyPage = await createVerifierPage(healthyContext, browser);
  await healthyPage.setContent("<body>next healthy case</body>");
  expect((await awaitReadiness(healthyPage, [], 1500)).ready).toBe(true);
  await closeVerifierContext(healthyContext, browser);
}, 10000);

test("the collector bounds a wedged first locator without closing its caller-owned page", async () => {
  const context = await createVerifierContext(browser);
  const page = await createVerifierPage(context, browser);
  const locator = page.locator.bind(page);
  let attempted = false;
  page.locator = ((...args: Parameters<typeof page.locator>) => {
    const result = locator(...args);
    result.elementHandles = () => {
      attempted = true;
      return new Promise(() => {});
    };
    return result;
  }) as typeof page.locator;
  // Explicit locator engines still need Playwright. A plain CSS binding now bypasses locators.
  const base = controlsBinding();
  const binding = { ...base, subjects: base.subjects.map(s => ({ ...s, locator: "css=" + s.locator })) };
  const result = await withinDeadline("test collector", 2000, () => collectSnapshot(page, {
    binding, state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 25 },
  }));
  expect(attempted).toBe(true);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.diagnostics[0]?.code).toBe("collector-deadline");
  expect(page.isClosed()).toBe(false);
  await closeVerifierContext(context, browser);
}, 10000);

test("a blocked context shutdown closes its owned browser and rejects instead of stalling the hook", async () => {
  const browser = await launchVerifierBrowser();
  try {
    const context = await createVerifierContext(browser);
    await createVerifierPage(context, browser);
    context.close = () => new Promise(() => {});
    await expect(withinDeadline("test cleanup", 7000, () => closeVerifierContext(context, browser))).rejects.toThrow("context shutdown");
    expect(browser.isConnected()).toBe(false);
  } finally {
    await closeVerifierBrowser(browser);
  }
}, 10000);
