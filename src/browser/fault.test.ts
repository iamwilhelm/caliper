// proves SIS-1341:AC4 (R7: declared mechanism; R20: the induced-fault control keeps the source valid and shows a diagnostic)
//        SIS-1341:AC2 (R9: application is CONFIRMED from the session's own records, never a label) / ADR-0094:D7 / ADR-0094:C-legacy-7 (R22 / I9)
//        R9 / R20 / R22 / S3 / S4 / T4 / T5 / T7 / IT8 (run-time half) / IT14 / KTD2
// Real browser. `installFaultTrigger(page, trigger, documentUrl)` installs a `page.route` for the declared
// pattern BEFORE navigation and returns `{ invocations(), stubSha256? }`; `faultStubScript(message)` is the
// engine-generated Worker script (pure). Application is engine-defined per mechanism: route invoked AND the
// observer saw the stub-hash response (stub) / a requestfailed (abort). The historical `[object Object]` trap
// is pinned: the page's diagnostic must EQUAL the declared message.
// Plausible violators: `applied` derived from "the route was installed" (IT14: the never-matching pattern
// reports 0 invocations); a stub that posts a plain object (renders `[object Object]`); a trigger that
// intercepts the document (IT8: refused).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright";
import { serveFixtures } from "../../fixtures/index";
import type { FixtureServer } from "../../fixtures/index";
import { LAYOUT_WORKER_SHA256 } from "../../fixtures/worker-outcomes";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { DeliveryEvent } from "../core/enums";
import { faultTrigger, INDUCED_MESSAGE, LAYOUT_TIMEOUT_MESSAGE, stallTrigger, WORKER_ASSET_ID, WORKER_OUTCOMES_FIXTURES as FIXTURES, WORKER_URL_PATTERN } from "../core/test-support";
import { observeServedAssets } from "./assets";
import { faultStubScript, installFaultTrigger } from "./fault";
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

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const BLOCK = 'section[data-component-block-id="component-fixture-0"]';
const ERROR_P = `${BLOCK} div[data-diagram-face="error"] > p`;
const ERROR_PRE = `${BLOCK} div[data-diagram-face="error"] > pre`;
const declared = () => [{ asset_id: WORKER_ASSET_ID, url_pattern: WORKER_URL_PATTERN }];
const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

describe("faultStubScript — the engine-generated Worker (pure; KTD2)", () => {
  test("embeds the declared message, answers `register` with data and everything else with an Error instance", () => {
    const script = faultStubScript(INDUCED_MESSAGE);
    expect(script).toContain(INDUCED_MESSAGE);
    expect(script).toMatch(/register/);
    expect(script).toMatch(/new Error\(/);
    expect(script).toMatch(/postMessage/);
  });

  test("is deterministic for a message and differs between messages (its sha256 is the application witness)", () => {
    expect(faultStubScript("a")).toBe(faultStubScript("a"));
    expect(sha256(faultStubScript("a"))).not.toBe(sha256(faultStubScript("b")));
    expect(sha256(faultStubScript(INDUCED_MESSAGE))).not.toBe(LAYOUT_WORKER_SHA256);
  });

  test("a message containing a quote or newline is embedded safely (the script stays one statement sequence)", () => {
    const script = faultStubScript('rejected: "unterminated\nline');
    expect(script).toContain("unterminated");
    expect(() => new Function(script)).not.toThrow();
  });
});

describe("installFaultTrigger — route-fulfill-stub induces layout-rejection (T4 / R9 / R20 / AC2)", () => {
  test("the route is invoked, the observer records the STUB's hash with status 200, and the page's diagnostic equals the declared message with the source retained", async () => {
    const observer = observeServedAssets(page, declared());
    const installed = await installFaultTrigger(page, faultTrigger(), server.url(FIXTURES.faithful));
    expect(installed.ok).toBe(true);
    if (!installed.ok) return;
    expect(installed.value.invocations()).toBe(0);
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    expect(installed.value.invocations()).toBeGreaterThanOrEqual(1);
    expect(installed.value.stubSha256).toBe(sha256(faultStubScript(INDUCED_MESSAGE)));
    const record = observer.records().find((r) => r.asset_id === WORKER_ASSET_ID)!;
    expect(record.delivery).toBe(DeliveryEvent.Response);
    expect(record.status).toBe(200);
    expect(installed.value.stubSha256).toBeDefined();
    expect(record.sha256).toBe(installed.value.stubSha256 ?? null);
    expect(record.sha256).not.toBe(LAYOUT_WORKER_SHA256);
    // NOTE the `[object Object]` trap (F8 probe E): equality, not "non-empty".
    expect(normalize(await page.locator(ERROR_P).innerText())).toBe(INDUCED_MESSAGE);
    expect(normalize(await page.locator(ERROR_PRE).innerText())).toContain("sync -> backend: refresh");
    expect(await page.locator(`${BLOCK} figure[data-diagram-face="rendered"]`).count()).toBe(0);
  });

  test("the trigger acts on the session only: the document served by the fixture server is byte-identical before and after (I9 / R22)", async () => {
    const before = await (await fetch(server.url(FIXTURES.faithful))).text();
    const installed = await installFaultTrigger(page, faultTrigger(), server.url(FIXTURES.faithful));
    if (!installed.ok) throw new Error("install must succeed");
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    const after = await (await fetch(server.url(FIXTURES.faithful))).text();
    expect(after).toBe(before);
    expect(await (await fetch(server.url(FIXTURES.faithful).replace(/\/\?case=.*$/, "/layout-worker.js"))).text().then(sha256)).toBe(LAYOUT_WORKER_SHA256);
  });
});

describe("installFaultTrigger — route-abort induces layout-timeout (T5 / T7 / §8.6)", () => {
  test("the request fails, no Worker starts, and the page reaches its own `layout timeout` face after its deadline", async () => {
    const observer = observeServedAssets(page, declared());
    const installed = await installFaultTrigger(page, stallTrigger(), server.url(FIXTURES.faithful));
    expect(installed.ok).toBe(true);
    if (!installed.ok) return;
    expect(installed.value.stubSha256).toBeUndefined();
    const started = Date.now();
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    expect(installed.value.invocations()).toBeGreaterThanOrEqual(1);
    const record = observer.records().find((r) => r.asset_id === WORKER_ASSET_ID)!;
    expect(record.delivery).toBe(DeliveryEvent.RequestFailed);
    expect(record.worker_started).toBe(false);
    expect(record.sha256).toBeNull();
    expect(observer.records().some((r) => r.asset_id === WORKER_ASSET_ID && r.delivery === DeliveryEvent.Response)).toBe(false);
    expect(normalize(await page.locator(ERROR_P).innerText())).toBe(LAYOUT_TIMEOUT_MESSAGE);
    expect(normalize(await page.locator(ERROR_PRE).innerText())).toContain("sync -> backend: refresh");
  }, 15000);
});

describe("installFaultTrigger — application is confirmed, never labeled (IT14 / R9)", () => {
  test("a trigger whose pattern never matches reports invocations() = 0 and the real Worker is delivered with its real hash — the CLI must record applied: false", async () => {
    const observer = observeServedAssets(page, declared());
    const installed = await installFaultTrigger(page, faultTrigger({ url_pattern: "**/never-matches.js" }), server.url(FIXTURES.faithful));
    expect(installed.ok).toBe(true);
    if (!installed.ok) return;
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    expect(installed.value.invocations()).toBe(0);
    const record = observer.records().find((r) => r.asset_id === WORKER_ASSET_ID)!;
    expect(record.sha256).toBe(LAYOUT_WORKER_SHA256);
    expect(observer.records().some((r) => r.sha256 === installed.value.stubSha256)).toBe(false);
  });
});

describe("installFaultTrigger — R22 / IT8: a pattern that would intercept the document is refused", () => {
  test("a pattern matching the navigated URL returns Err naming the pattern, installs nothing, and the page still loads healthy", async () => {
    const url = server.url(FIXTURES.faithful);
    const refused = await installFaultTrigger(page, faultTrigger({ url_pattern: "**/?case=*" }), url);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(JSON.stringify(refused.error)).toContain("?case=");
    await page.goto(url);
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
  });

  test("the asset pattern does NOT match the document URL and is accepted (negative control)", async () => {
    const accepted = await installFaultTrigger(page, faultTrigger(), server.url(FIXTURES.faithful));
    expect(accepted.ok).toBe(true);
  });
});
