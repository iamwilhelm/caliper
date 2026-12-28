// proves SIS-1341:AC3 (R17: the served Worker asset's delivery is OBSERVED by the session — URL, status, body hash)
//        SIS-1341:AC6 (delivery observation) / ADR-0094:D7 (real browser, no mock) / ADR-0094:C-legacy-6 (separated ownership: a network witness, not a perceptual one; its SIS-1344 freshness share was retired by ADR-0092 on 2026-09-15)
//        R17 / R47 (snapshot identity changes with the environment) / S13 / F5 ("200 is not delivery") / KTD5
// Real browser against the worker-outcomes fixture family served over HTTP. The observer attaches
// `response` / `requestfailed` / `worker` listeners ONCE before navigation and records every URL matching a
// declared pattern with its body sha256. Only the body hash distinguishes a substituted Worker from the real
// one; a 404 and an abort are recorded, never dropped.
// Plausible violators: an observer that records status only (the substituted-Worker control has 200 and a
// different hash); one that records the document or undeclared assets; one attached after `goto` (misses
// the Worker request); a collector that ignores the records it is handed.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright";
import { fixture, fixtureHash, serveFixtures } from "../../fixtures/index";
import type { FixtureServer } from "../../fixtures/index";
import { LAYOUT_WORKER_SHA256, WORKER_PATH } from "../../fixtures/worker-outcomes";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { DeliveryEvent } from "../core/enums";
import { decodeSnapshot } from "../core/schema/snapshot-schema";
import { manifestRef, MODULE_ASSET_ID, MODULE_SCRIPT_FIXTURES, moduleObservedAsset, WORKER_ASSET_ID, WORKER_OUTCOMES_FIXTURES as FIXTURES, WORKER_OUTCOMES_STATES as STATES, WORKER_URL_PATTERN, workerOutcomesBinding } from "../core/test-support";
import { observeServedAssets } from "./assets";
import { collectSnapshot } from "./snapshot";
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
  context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, locale: "en-US" });
  page = await createVerifierPage(context, browser);
}));
afterEach(bounded(async () => {
  await closeVerifierContext(context, browser);
}));

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const BLOCK = 'section[data-component-block-id="component-fixture-0"]';
const declared = () => [{ asset_id: WORKER_ASSET_ID, url_pattern: WORKER_URL_PATTERN }];
const manifestFor = (id: string) => manifestRef({ fixture_id: id, fixture_hash: fixtureHash(fixture(id)), state: STATES.healthy });
// NOTE the fixture's binding states carry navigate/fault setup steps for the CLI; the collector here is
// handed a page that is already in place, so setup is stripped (collector.test.ts does the same).
const binding = () => {
  const b = workerOutcomesBinding();
  return { ...b, states: b.states.map((s) => ({ ...s, setup: [] })) };
};

describe("assets — the faithful fixture's Worker is delivered and constructed (R17 / AC6)", () => {
  test("one record for the declared asset: delivery response, status 200, sha256 = LAYOUT_WORKER_SHA256, url ends with WORKER_PATH, worker_started true", async () => {
    const observer = observeServedAssets(page, declared());
    expect(observer.records()).toEqual([]);
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    const records = observer.records();
    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r.asset_id).toBe(WORKER_ASSET_ID);
    expect(r.url.endsWith(WORKER_PATH)).toBe(true);
    expect(r.delivery).toBe(DeliveryEvent.Response);
    expect(r.status).toBe(200);
    expect(r.sha256).toBe(LAYOUT_WORKER_SHA256);
    expect(r.size).toBeGreaterThan(0);
    expect(r.worker_started).toBe(true);
  });

  test("only DECLARED assets are recorded: a pattern that matches nothing yields no records even though the document and the Worker loaded", async () => {
    const observer = observeServedAssets(page, [{ asset_id: "other", url_pattern: "**/nothing-here.js" }]);
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    expect(observer.records()).toEqual([]);
  });

  test("records() is a fresh copy each call and is stable after the page settled (three reads agree)", async () => {
    const observer = observeServedAssets(page, declared());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    const a = observer.records();
    const b = observer.records();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});

describe("assets — F5: a 200 alone is not delivery; the body hash is the witness", () => {
  test("a substituted Worker (route.fulfill with another script) is recorded with status 200 and the SUBSTITUTE's hash, never the real one", async () => {
    // NOTE a substitute that speaks the elk-shaped protocol so the page reaches a face instead of hanging.
    const substitute = 'self.onmessage = (e) => { const m = e.data; if (m && m.cmd === "register") { self.postMessage({ id: m.id, data: null }); return; } self.postMessage({ id: m.id, error: new Error("substituted worker") }); };';
    const observer = observeServedAssets(page, declared());
    await page.route(WORKER_URL_PATTERN, (route) => route.fulfill({ status: 200, contentType: "application/javascript", body: substitute }));
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    const r = observer.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect(r.status).toBe(200);
    expect(r.sha256).toBe(sha256(substitute));
    expect(r.sha256).not.toBe(LAYOUT_WORKER_SHA256);
  });

  test("the missing-asset fixture's Worker request is recorded as a 404 response with worker_started false (§8.5 packaging regression)", async () => {
    const observer = observeServedAssets(page, [{ asset_id: "layout-worker-missing", url_pattern: "**/layout-worker-missing.js" }]);
    await page.goto(server.url(FIXTURES.missingAsset));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    const r = observer.records().find((x) => x.asset_id === "layout-worker-missing")!;
    expect(r).toBeDefined();
    expect(r.delivery).toBe(DeliveryEvent.Response);
    expect(r.status).toBe(404);
    expect(r.sha256).not.toBe(LAYOUT_WORKER_SHA256);
    expect(r.worker_started).toBe(false);
  });

  test("an aborted request is recorded as requestfailed with null status/sha256 and a failure text — never dropped", async () => {
    const observer = observeServedAssets(page, declared());
    await page.route(WORKER_URL_PATTERN, (route) => route.abort());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    const r = observer.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect(r).toBeDefined();
    expect(r.delivery).toBe(DeliveryEvent.RequestFailed);
    expect(r.status).toBeNull();
    expect(r.sha256).toBeNull();
    expect(r.worker_started).toBe(false);
    expect(r.failure_text ?? "").toMatch(/abort|ERR_/i);
  });
});

describe("assets — settled() is bounded (adversarial review of PR #591 F-5)", () => {
  // A server that sends the Worker's headers and then streams forever: `response.body()` never resolves,
  // so an unbounded settle() left the CLI stuck before its capture with no rows and no exit code.
  let streaming: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    streaming = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === WORKER_PATH) {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("// streaming forever\n"));
              // never close, never error
            },
          });
          return new Response(body, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
        }
        return new Response(fixture(FIXTURES.faithful), { headers: { "Content-Type": "text/html; charset=utf-8" } });
      },
    });
  });
  afterAll(() => {
    streaming.stop(true);
  });

  test("F-5: a Worker response whose body never finishes → settled(deadline) resolves within the deadline, the record keeps a null hash and says the body did not complete", async () => {
    const observer = observeServedAssets(page, declared());
    await page.goto(`http://127.0.0.1:${streaming.port}/?case=${FIXTURES.faithful}`, { waitUntil: "domcontentloaded" });
    // The `response` event fires on headers, so the record exists while the body is still streaming.
    const deadline = Date.now() + 8000;
    while (!observer.records().some((x) => x.asset_id === WORKER_ASSET_ID) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    const started = Date.now();
    await observer.settled(500);
    expect(Date.now() - started).toBeLessThan(5000);
    const r = observer.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect(r).toBeDefined();
    expect(r.delivery).toBe(DeliveryEvent.Response);
    expect(r.status).toBe(200);
    expect(r.sha256).toBeNull();
    expect(r.failure_text ?? "").toMatch(/not complete within 500 ms/);
  });

  test("F-5 negative control: a body that DOES finish settles before the deadline with its hash and no failure text", async () => {
    const observer = observeServedAssets(page, declared());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    await observer.settled(8000);
    const r = observer.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect(r.sha256).toBe(LAYOUT_WORKER_SHA256);
    expect(r.failure_text).toBeUndefined();
  });
});

describe("assets — the records ride on the snapshot environment (R17 / R47 / KTD5)", () => {
  test("collectSnapshot with served_assets stamps them into environment.served_assets verbatim and the snapshot decodes", async () => {
    const observer = observeServedAssets(page, declared());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    const res = await collectSnapshot(page, { binding: binding(), state_id: STATES.healthy, manifest_ref: manifestFor(FIXTURES.faithful), readiness: { timeout_ms: 5000 }, served_assets: observer.records() });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.environment.served_assets).toEqual(observer.records());
    expect(res.value.environment.served_assets?.[0]?.sha256).toBe(LAYOUT_WORKER_SHA256);
    expect(decodeSnapshot(JSON.parse(JSON.stringify(res.value))).ok).toBe(true);
  });

  test("R47: the snapshot_id of a capture WITH served_assets differs from the same capture WITHOUT (identity covers the environment)", async () => {
    const observer = observeServedAssets(page, declared());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    const base = { binding: binding(), state_id: STATES.healthy, manifest_ref: manifestFor(FIXTURES.faithful), readiness: { timeout_ms: 5000 } };
    const without = await collectSnapshot(page, base);
    const withAssets = await collectSnapshot(page, { ...base, served_assets: observer.records() });
    if (!without.ok || !withAssets.ok) throw new Error("faithful must collect");
    expect(without.value.environment.served_assets).toBeUndefined();
    expect(withAssets.value.snapshot_id).not.toBe(without.value.snapshot_id);
    expect(withAssets.value.subjects).toEqual(without.value.subjects);
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D13 (each served-asset record holds its request's resource type, as Playwright's
//        request.resourceType() reports it — on response AND request-failure records; a dynamic import() is
//        `script`, a fetch() of the same bytes is `fetch`) / ADR-0094:D14 (the fetched-bytes control is observable
//        as such) / ADR-0094:D7 (real browser) / plan-0624 U2 / KTD5
// The expected hashes are computed from the bytes the fixture server actually serves (ground truth), never
// taken from the fixture module.
// Plausible violators: an observer that fills resource_type on responses only (an aborted module request is a
// request-failure record and still needs it); one that labels every request to a module URL `script` (the
// fetched-bytes page exposes it); one that reads the type from the URL's extension.
describe("assets — every served-asset record holds its resource type (ADR-0094:D13 / KTD5)", () => {
  const MODULE_BLOCK = 'section[data-component-block-id="component-fixture-0"]';
  const moduleDeclared = () => [moduleObservedAsset()];
  const servedHash = async (path: string) => sha256(await (await fetch(new URL(path, server.url(MODULE_SCRIPT_FIXTURES.faithful)).href)).text());
  const moduleRecords = async (fixtureId: string) => {
    const observer = observeServedAssets(page, moduleDeclared());
    await observer.ready;
    await page.goto(server.url(fixtureId));
    await page.waitForSelector(`${MODULE_BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    await observer.settled(8000);
    return observer.records().filter((r) => r.asset_id === MODULE_ASSET_ID);
  };

  test("faithful module page: one record — response 200, the served module's hash, worker_started false, resource_type `script` (a dynamic import())", async () => {
    const records = await moduleRecords(MODULE_SCRIPT_FIXTURES.faithful);
    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r.url.endsWith("/figure-module.js")).toBe(true);
    expect(r.delivery).toBe(DeliveryEvent.Response);
    expect(r.status).toBe(200);
    expect(r.sha256).toBe(await servedHash("/figure-module.js"));
    expect(r.worker_started).toBe(false);
    expect((r as { resource_type?: string }).resource_type).toBe("script");
  });

  test("D14 negative control: the fetched-bytes page's record of the SAME genuine bytes (200, same hash) reports `fetch`", async () => {
    const records = await moduleRecords(MODULE_SCRIPT_FIXTURES.fetchedBytes);
    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r.status).toBe(200);
    expect(r.sha256).toBe(await servedHash("/figure-module.js"));
    expect((r as { resource_type?: string }).resource_type).toBe("fetch");
  });

  test("the stub page's record is the stub path, a `script` load, at the stub's served hash — never the genuine hash", async () => {
    const records = await moduleRecords(MODULE_SCRIPT_FIXTURES.stubOtherHash);
    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r.url.endsWith("/stub/figure-module.js")).toBe(true);
    expect((r as { resource_type?: string }).resource_type).toBe("script");
    expect(r.sha256).toBe(await servedHash("/stub/figure-module.js"));
    expect(r.sha256).not.toBe(await servedHash("/figure-module.js"));
  });

  test("an aborted module request is a request-failure record that still carries resource_type `script`", async () => {
    const observer = observeServedAssets(page, moduleDeclared());
    await observer.ready;
    await page.route("**/figure-module.js", (route) => route.abort());
    await page.goto(server.url(MODULE_SCRIPT_FIXTURES.faithful));
    await page.waitForSelector(`${MODULE_BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    const r = observer.records().find((x) => x.asset_id === MODULE_ASSET_ID)!;
    expect(r).toBeDefined();
    expect(r.delivery).toBe(DeliveryEvent.RequestFailed);
    expect((r as { resource_type?: string }).resource_type).toBe("script");
  });

  test("Worker records carry a resource type too — the faithful Worker, a route-fulfilled substitute, and an aborted Worker request (the trigger-witness paths)", async () => {
    const observer = observeServedAssets(page, declared());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    const faithful = observer.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect((faithful as { resource_type?: string }).resource_type ?? "").toMatch(/\S/);

    await closeVerifierContext(context, browser);
    context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, locale: "en-US" });
    page = await createVerifierPage(context, browser);
    const fulfilled = observeServedAssets(page, declared());
    await page.route(WORKER_URL_PATTERN, (route) => route.fulfill({ status: 200, contentType: "application/javascript", body: "self.onmessage = (e) => self.postMessage({ id: e.data && e.data.id, error: new Error('substituted') });" }));
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    expect((fulfilled.records().find((x) => x.asset_id === WORKER_ASSET_ID) as { resource_type?: string } | undefined)?.resource_type ?? "").toMatch(/\S/);

    await closeVerifierContext(context, browser);
    context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, locale: "en-US" });
    page = await createVerifierPage(context, browser);
    const aborted = observeServedAssets(page, declared());
    await page.route(WORKER_URL_PATTERN, (route) => route.abort());
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    const failed = aborted.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect(failed.delivery).toBe(DeliveryEvent.RequestFailed);
    expect((failed as { resource_type?: string }).resource_type ?? "").toMatch(/\S/);
  });

  test("the records with their resource types ride verbatim on the snapshot environment and the snapshot decodes", async () => {
    const observer = observeServedAssets(page, moduleDeclared());
    await observer.ready;
    await page.goto(server.url(MODULE_SCRIPT_FIXTURES.faithful));
    await page.waitForSelector(`${MODULE_BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    await observer.settled(8000);
    const res = await collectSnapshot(page, { binding: binding(), state_id: STATES.healthy, manifest_ref: manifestFor(FIXTURES.faithful), readiness: { timeout_ms: 5000 }, served_assets: observer.records() });
    if (!res.ok) throw new Error(`collect failed: ${JSON.stringify(res.error)}`);
    expect(res.value.environment.served_assets).toEqual(observer.records());
    expect((res.value.environment.served_assets?.find((r) => r.asset_id === MODULE_ASSET_ID) as { resource_type?: string } | undefined)?.resource_type).toBe("script");
    expect(decodeSnapshot(JSON.parse(JSON.stringify(res.value))).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ SIS-1769 review cycle 1 (finding i-qc77)
// proves ADR-0094:D21 (a module-script asset's record carries `module_evaluated`, from the session's own JS coverage:
//        the record's URL ran; coverage starts before navigation only when a module-script asset is declared, so a
//        Worker binding's run is unchanged) / ADR-0094:D22 (the modulepreload-only control is observable as such)
//        ADR-0094:D7 (real browser) / plan-0624 PA-5 interface (`observer.ready`, `settled()` refreshes the field)
// Plausible violators: reading `script` as evaluated (the preload-only page's record is `script`, 200 and the genuine
// hash, and its module never runs); "some coverage entry ran" instead of "THIS URL ran" (the preload-only page's own
// inline script runs); recomputing from the latest harvest only (a second settle after the restart forgets the
// evaluation); starting coverage, or stamping the field, for a Worker-only binding.
describe("assets — module_evaluated from the session's JS coverage (ADR-0094:D21 / D22)", () => {
  const MODULE_BLOCK = 'section[data-component-block-id="component-fixture-0"]';
  const evaluatedOf = (r: unknown) => (r as { module_evaluated?: boolean }).module_evaluated;
  const moduleRun = async (fixtureId: string) => {
    const observer = observeServedAssets(page, [moduleObservedAsset()]);
    await observer.ready;
    await page.goto(server.url(fixtureId));
    await page.waitForSelector(`${MODULE_BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    await observer.settled(8000);
    return { observer, records: () => observer.records().filter((r) => r.asset_id === MODULE_ASSET_ID) };
  };

  test("faithful (dynamic import(), renderer called): the module's record is module_evaluated: true after settled", async () => {
    const { records } = await moduleRun(MODULE_SCRIPT_FIXTURES.faithful);
    expect(records()).toHaveLength(1);
    expect(evaluatedOf(records()[0])).toBe(true);
  });

  test("D22 preload-only: the genuine bytes arrive as a `script` request (200, the genuine hash) and are never evaluated → module_evaluated: false", async () => {
    const { records } = await moduleRun(MODULE_SCRIPT_FIXTURES.preloadOnly);
    const genuine = sha256(await (await fetch(new URL("/figure-module.js", server.url(MODULE_SCRIPT_FIXTURES.faithful)).href)).text());
    expect(records()).toHaveLength(1);
    const r = records()[0]!;
    expect(r.status).toBe(200);
    expect(r.sha256).toBe(genuine);
    expect((r as { resource_type?: string }).resource_type).toBe("script");
    expect(evaluatedOf(r)).toBe(false);
  });

  test("fetched-bytes: the genuine module fetch()ed is never evaluated → module_evaluated: false", async () => {
    const { records } = await moduleRun(MODULE_SCRIPT_FIXTURES.fetchedBytes);
    expect(records()).toHaveLength(1);
    expect(evaluatedOf(records()[0])).toBe(false);
  });

  test("evaluation accumulates across harvests in the session: a second settled() after coverage restarts keeps module_evaluated: true", async () => {
    const { observer, records } = await moduleRun(MODULE_SCRIPT_FIXTURES.faithful);
    expect(evaluatedOf(records()[0])).toBe(true);
    await observer.settled(8000);
    expect(evaluatedOf(records()[0])).toBe(true);
  });

  test("an aborted module request evaluated nothing: its record (a module-script asset's) says module_evaluated: false", async () => {
    const observer = observeServedAssets(page, [moduleObservedAsset()]);
    await observer.ready;
    await page.route("**/figure-module.js", (route) => route.abort());
    await page.goto(server.url(MODULE_SCRIPT_FIXTURES.faithful));
    await page.waitForSelector(`${MODULE_BLOCK}[data-diagram-face="error"]`, { timeout: 8000 });
    await observer.settled(8000);
    const r = observer.records().find((x) => x.asset_id === MODULE_ASSET_ID)!;
    expect(r).toBeDefined();
    expect(evaluatedOf(r)).toBe(false);
  });

  test("a module-script observer has started the page's JS coverage once `ready` resolves (a second start is refused)", async () => {
    const observer = observeServedAssets(page, [moduleObservedAsset()]);
    await observer.ready;
    let refused = false;
    try {
      await page.coverage.startJSCoverage();
      await page.coverage.stopJSCoverage();
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
  });

  test("negative control: a Worker-only observer starts NO coverage (`ready` resolves at once and the page's coverage is still free), and its records carry no module_evaluated", async () => {
    const observer = observeServedAssets(page, declared());
    await observer.ready;
    // Playwright refuses a second startJSCoverage; ours succeeding proves the observer never started one.
    await page.coverage.startJSCoverage();
    await page.coverage.stopJSCoverage();
    await page.goto(server.url(FIXTURES.faithful));
    await page.waitForSelector(`${BLOCK}[data-diagram-face="rendered"]`, { timeout: 8000 });
    await observer.settled(8000);
    const r = observer.records().find((x) => x.asset_id === WORKER_ASSET_ID)!;
    expect(r.worker_started).toBe(true);
    expect("module_evaluated" in r).toBe(false);
  });
});
