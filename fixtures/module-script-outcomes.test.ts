// proves ADR-0094:D12 (the module-script controls exist as real served pages) / ADR-0094:D14 (the fetched-bytes control)
//        ADR-0094:D22 (the modulepreload-only control: the genuine bytes preloaded, never evaluated)
//        ADR-0094:D21 (the on-click page: a transition action is what evaluates the module)
//        ADR-0094:PA-1 / ADR-0094:PA-2 / plan-0624 U1 / KTD12
// The module-script family is a project-agnostic surface with a REAL served ES module so every D10 / D13 guard
// has a faithful control and an intended-reason violating control. Each page must take exactly the load path
// its control names, or a CLI control later stays open (or closes) for the wrong reason.
// Plausible violators: a "fetched" page that also imports the module (it would close and hide the D14 gap); a
// stub served at the genuine path (its record would collide with the faithful one); a stub that still exports
// a working renderer (the stub-on-error-face control would draw); a module served as text/plain (every page
// lands on its error face for a MIME reason, not the one its control names).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../src/cli/browser-launch";
import { matchesPattern } from "../src/browser/assets";
import { MODULE_SCRIPT_FIXTURES as IDS, MODULE_URL_PATTERN } from "../src/core/test-support";
import { fixture, fixtureHash, fixtureIds, serveFixtures } from "./index";
import type { FixtureServer } from "./index";
import { FIGURE_MODULE_PATH, FIGURE_MODULE_SCRIPT, FIGURE_MODULE_SHA256, STUB_MODULE_PATH, STUB_MODULE_SCRIPT, STUB_MODULE_SHA256 } from "./module-script-outcomes";
import { bounded } from "../src/browser/test-deadlines";

const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** A quoted string literal naming exactly `path` (a quote directly before it, so `/stub/figure-module.js` never counts as `/figure-module.js`). */
const quoted = (path: string) => new RegExp(`(["'\`])${escape(path)}\\1`);
const DYNAMIC_IMPORT = /\bimport\s*\(/;
const FETCH = /\bfetch\s*\(/;

describe("module-script-outcomes — registration (KTD12)", () => {
  test("the seven control pages are registered, unique, and each yields distinct markup", () => {
    const ids = Object.values(IDS);
    expect(ids).toEqual(["module-script-faithful", "module-script-empty-figure", "module-script-stub-other-hash", "module-script-stub-error-face", "module-script-fetched-bytes", "module-script-preload-only", "module-script-on-click"]);
    expect(fixtureIds).toEqual(expect.arrayContaining(ids));
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);
    expect(new Set(ids.map((id) => fixtureHash(fixture(id)))).size).toBe(ids.length);
  });

  test("the genuine module and the stub have distinct paths, both matched by the binding's url_pattern, and distinct stable bytes", () => {
    expect(FIGURE_MODULE_PATH).toBe("/figure-module.js");
    expect(STUB_MODULE_PATH).toBe("/stub/figure-module.js");
    expect(matchesPattern(`http://127.0.0.1:1${FIGURE_MODULE_PATH}`, MODULE_URL_PATTERN)).toBe(true);
    expect(matchesPattern(`http://127.0.0.1:1${STUB_MODULE_PATH}`, MODULE_URL_PATTERN)).toBe(true);
    expect(FIGURE_MODULE_SHA256).toBe(sha256(FIGURE_MODULE_SCRIPT));
    expect(STUB_MODULE_SHA256).toBe(sha256(STUB_MODULE_SCRIPT));
    expect(FIGURE_MODULE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(STUB_MODULE_SHA256).not.toBe(FIGURE_MODULE_SHA256);
  });

  test("every page declares the same block host the worker family does (one contract shape binds both)", () => {
    for (const id of Object.values(IDS)) expect({ id, host: fixture(id).includes('data-component-block-id="component-fixture-0"') }).toEqual({ id, host: true });
  });
});

describe("module-script-outcomes — each page takes the load path its control names (ADR-0094:D12 / D14)", () => {
  test("faithful: a <script type=module> that dynamically import()s the genuine path; it never fetch()es it and never names the stub", () => {
    const html = fixture(IDS.faithful);
    expect(html).toMatch(/<script[^>]*type=(["'])module\1/);
    expect(html).toMatch(DYNAMIC_IMPORT);
    expect(html).toMatch(quoted(FIGURE_MODULE_PATH));
    expect(html).not.toMatch(FETCH);
    expect(html).not.toMatch(quoted(STUB_MODULE_PATH));
    expect(html).not.toMatch(/new Worker\(/);
  });

  test("empty-figure: imports the GENUINE module (so the record would pass D10 (a)) — the defect is the figure, not the delivery", () => {
    const html = fixture(IDS.emptyFigure);
    expect(html).toMatch(DYNAMIC_IMPORT);
    expect(html).toMatch(quoted(FIGURE_MODULE_PATH));
    expect(html).not.toMatch(FETCH);
    expect(html).not.toMatch(quoted(STUB_MODULE_PATH));
  });

  test("both stub pages import the STUB path and never the genuine one (no fetch either)", () => {
    for (const id of [IDS.stubOtherHash, IDS.stubErrorFace]) {
      const html = fixture(id);
      expect({ id, imports: DYNAMIC_IMPORT.test(html), stub: quoted(STUB_MODULE_PATH).test(html), genuine: quoted(FIGURE_MODULE_PATH).test(html), fetches: FETCH.test(html) }).toEqual({ id, imports: true, stub: true, genuine: false, fetches: false });
    }
  });

  test("fetched-bytes: fetch()es the genuine path and never imports it (no import(), no module script src, no modulepreload)", () => {
    const html = fixture(IDS.fetchedBytes);
    expect(html).toMatch(FETCH);
    expect(html).toMatch(quoted(FIGURE_MODULE_PATH));
    expect(html).not.toMatch(DYNAMIC_IMPORT);
    expect(html).not.toMatch(/<script[^>]*\bsrc=/);
    expect(html).not.toMatch(/modulepreload/);
    expect(html).not.toMatch(/\bimport\s+[\w{*]/);
  });

  test("ADR-0094:D22 preload-only: a <link rel=modulepreload> of the genuine path, and the module is never imported or fetched", () => {
    const html = fixture(IDS.preloadOnly);
    expect(html).toMatch(/<link[^>]*rel=(["'])modulepreload\1[^>]*href=(["'])\/figure-module\.js\2|<link[^>]*href=(["'])\/figure-module\.js\3[^>]*rel=(["'])modulepreload\4/);
    expect(html).not.toMatch(DYNAMIC_IMPORT);
    expect(html).not.toMatch(/\bimport\s+[\w{*"']/);
    expect(html).not.toMatch(FETCH);
    expect(html).not.toMatch(quoted(STUB_MODULE_PATH));
    expect(html).not.toMatch(/<script[^>]*\bsrc=/);
  });

  test("ADR-0094:D21 on-click: the host rests `pending` with one Draw button; the genuine module is import()ed only by the click — never preloaded or fetched", () => {
    const html = fixture(IDS.onClick);
    expect(html).toMatch(/data-component-block-id="component-fixture-0"[^>]*data-diagram-face="pending"|data-diagram-face="pending"[^>]*data-component-block-id="component-fixture-0"/);
    expect(html.match(/<button[^>]*data-action="draw"/g) ?? []).toHaveLength(1);
    expect(html).toMatch(DYNAMIC_IMPORT);
    expect(html).toMatch(quoted(FIGURE_MODULE_PATH));
    expect(html).not.toMatch(/modulepreload/);
    expect(html).not.toMatch(FETCH);
    expect(html).not.toMatch(/<script[^>]*\bsrc=/);
    expect(html).not.toMatch(/\bimport\s+[\w{*"']/);
  });

  test("negative control: the faithful and fetched-bytes load paths are mutually exclusive", () => {
    const faithful = fixture(IDS.faithful);
    const fetched = fixture(IDS.fetchedBytes);
    expect([DYNAMIC_IMPORT.test(faithful), FETCH.test(faithful)]).toEqual([true, false]);
    expect([DYNAMIC_IMPORT.test(fetched), FETCH.test(fetched)]).toEqual([false, true]);
  });
});

describe("module-script-outcomes — the served module bytes (KTD12)", () => {
  let server: FixtureServer;
  beforeAll(() => {
    server = serveFixtures();
  });
  afterAll(() => {
    server.stop();
  });
  const origin = () => new URL(server.url(IDS.faithful)).origin;

  test("GET /figure-module.js is 200 with a JavaScript MIME type and its bytes hash to FIGURE_MODULE_SHA256 on every call", async () => {
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${origin()}${FIGURE_MODULE_PATH}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toMatch(/^(text|application)\/javascript/);
      expect(sha256(new Uint8Array(await res.arrayBuffer()))).toBe(FIGURE_MODULE_SHA256);
    }
  });

  test("GET /stub/figure-module.js is 200 with a JavaScript MIME type and hashes to STUB_MODULE_SHA256, not the genuine hash", async () => {
    const res = await fetch(`${origin()}${STUB_MODULE_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/^(text|application)\/javascript/);
    const hash = sha256(new Uint8Array(await res.arrayBuffer()));
    expect(hash).toBe(STUB_MODULE_SHA256);
    expect(hash).not.toBe(FIGURE_MODULE_SHA256);
  });

  test("the pre-existing fixtures are served unchanged beside the new routes", async () => {
    const res = await fetch(server.url("faithful"));
    expect(await res.text()).toBe(fixture("faithful"));
  });
});

describe("module-script-outcomes — the genuine module exports a renderer, the stub exports none (real browser)", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let server: FixtureServer;
  beforeAll(bounded(async () => {
    browser = await launchVerifierBrowser();
    server = serveFixtures();
    context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 } });
    page = await createVerifierPage(context, browser);
    // Any page of the family gives the module URLs a same-origin document to import from.
    await page.goto(server.url("faithful"));
  }));
  afterAll(bounded(async () => {
    await closeVerifierContext(context, browser);
    server.stop();
    await closeVerifierBrowser(browser);
  }));

  const exportedFunctions = (path: string) =>
    page.evaluate(async (url: string) => {
      const m = (await import(url)) as Record<string, unknown>;
      return Object.values(m).filter((v) => typeof v === "function").length;
    }, new URL(path, server.url(IDS.faithful)).href);

  test("the genuine figure module exports at least one function (its renderer)", async () => {
    expect(await exportedFunctions(FIGURE_MODULE_PATH)).toBeGreaterThan(0);
  });

  test("the stub module exports no function — it has no working renderer (ADR-0094:D12)", async () => {
    expect(await exportedFunctions(STUB_MODULE_PATH)).toBe(0);
  });
});
