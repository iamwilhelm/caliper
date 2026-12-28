// proves the SIS-1324 clipping-walk semantics: `clipped_by_ancestor` is axis-aware and
// scroll-compensating — an element below the fold of a scrollable ancestor (auto/scroll) is
// REACHABLE, not clipped (DSB-9200:C25 r9 / C30 r9: content scrolls inside its surface; the reader
// scrolls), while an element beyond a clipping axis (hidden/clip) with no scroll path below it is
// truly clipped. r9 retired only these claims' diagram-face clauses; their outcome-grid and sequence
// clauses stand, and the walk itself is the same for every view. Mirrors `occludedSample`, which
// already tolerates off-viewport centers: visibility means rendered-and-reachable, never
// on-screen-at-rest.
//
// Plausible violators: the old walk failed the element for exceeding ANY overflow ancestor's
// current rect — a doc reader's below-the-fold content was "clipped" (the SIS-1324 recapture
// caught this: the temporal block's third bucket title and caption note lead sat below the
// cm-scroller fold); a walk that ignores hidden/clip entirely would pass truly-hidden content.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { Browser, BrowserContext, ElementHandle, Page } from "playwright";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { launchWithProcessRetention } from "../cli/browser-process-retention";
import { UnverifiedReason } from "../core/enums";
import { evaluateComputedStyle } from "../core/operators/computed-style";
import { evaluateNumericRange } from "../core/operators/numeric-range";
import { OutcomeKind } from "../core/operators/outcome";
import type { Binding } from "../core/schema/binding-schema";
import type { ClaimSpec } from "../core/dvl/operands";
import { decodeSnapshot } from "../core/schema/snapshot-schema";
import type { Snapshot } from "../core/schema/snapshot-schema";
import { CONTRAST_FLOOR, controlHeightRule, controlStyleRule, element, manifestRef, one, resolved, snapshot, STYLE_RECORD, subject } from "../core/test-support";
import { observeInPage, resetScrollForCapture, type PageObservation } from "./page-script";
import * as pageScript from "./page-script";
import { collectSnapshot } from "./snapshot";
import { bounded } from "./test-deadlines";

let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(bounded(async () => {
  browser = await launchVerifierBrowser();
}));
afterAll(bounded(async () => {
  await closeVerifierBrowser(browser);
}));

/** One page with the SIS-1324 shapes; each case binds one subject and observes it. */
const setup = async (): Promise<void> => {
  await page.setContent(
    `<!DOCTYPE html><html><body style="margin:0">
      <div id="clipwrap" style="position:relative; height:300px; overflow:clip;">
        <div id="scroller" style="height:300px; overflow:auto;">
          <div style="height:600px; position:relative;">
            <p id="belowfold">below the fold</p>
          </div>
        </div>
      </div>
      <div id="hiddenbox" style="height:100px; overflow:hidden;">
        <p id="trulyhidden">clipped by hidden</p>
        <p id="hiddenbelow" style="margin-top:200px;">far below a hidden window</p>
      </div>
      <div id="scrollinner" style="height:60px; overflow:auto;">
        <div style="height:400px;">
          <div id="hiddeninside" style="height:60px; overflow:hidden;">
            <p id="hidden-inside-scroller">hidden box inside a scroller</p>
            <p id="inside-hidden" style="margin-top:100px;">beyond the inner hidden box</p>
          </div>
        </div>
      </div>
      <p id="plain">no overflow at all</p>
    </body></html>`,
  );
};

const observe = async (id: string): Promise<PageObservation> => {
  const el = await page.$(`#${id}`);
  if (el === null) throw new Error(`#${id} not found`);
  return page.evaluate(observeInPage as unknown as (a: unknown) => PageObservation, {
    subjects: [{ semantic_id: id, elements: [el] }],
    scope: null,
  });
};

const factsOf = (o: PageObservation, id: string) => {
  const s = o.subjects.find((x) => x.semantic_id === id);
  if (s === undefined || s.elements.length !== 1) throw new Error(`subject ${id} did not resolve to one element`);
  return s.elements[0]!.facts;
};

describe("clipped_by_ancestor — axis-aware, scroll-compensating (SIS-1324)", () => {
  beforeAll(bounded(async () => {
    context = await createVerifierContext(browser, { viewport: { width: 400, height: 400 }, deviceScaleFactor: 1, locale: "en-US" });
    page = await createVerifierPage(context, browser);
    await setup();
  }));
  afterAll(bounded(async () => {
    await closeVerifierContext(context, browser);
  }));

  test("below the fold of a scroller inside an overflow:clip wrapper is REACHABLE, not clipped (the temporal-block shape)", async () => {
    // #belowfold sits ~500px down inside #scroller (auto) whose window is 300px, wrapped in
    // #clipwrap (clip). The reader scrolls the scroller; the clip wrapper holds the scroller.
    expect(factsOf(await observe("belowfold"), "belowfold").clipped_by_ancestor).toBe(false);
  });

  test("an element beyond an overflow:hidden axis with no scroll path below it is truly clipped", async () => {
    expect(factsOf(await observe("hiddenbelow"), "hiddenbelow").clipped_by_ancestor).toBe(true);
  });

  test("an element inside a hidden box nested in a scroller is clipped by the inner hidden box (the scroller above cannot rescue it)", async () => {
    expect(factsOf(await observe("inside-hidden"), "inside-hidden").clipped_by_ancestor).toBe(true);
  });

  test("an element inside the hidden box's own window is not clipped (hidden clips only beyond its rect)", async () => {
    expect(factsOf(await observe("hidden-inside-scroller"), "hidden-inside-scroller").clipped_by_ancestor).toBe(false);
  });

  test("content with no overflow ancestors is never clipped (negative control)", async () => {
    expect(factsOf(await observe("plain"), "plain").clipped_by_ancestor).toBe(false);
  });

  test("content within the hidden box's own window is not clipped (hidden clips only beyond its rect)", async () => {
    expect(factsOf(await observe("trulyhidden"), "trulyhidden").clipped_by_ancestor).toBe(false);
  });

  test("a zero-height scrollable ancestor clips — nothing can scroll into a collapsed window (adversarial #1)", async () => {
    // #belowfold sits inside #scroller (auto, 300px window) — reachable. But if the scroller
    // had height: 0 (a collapsed flex child), it cannot show anything. Test the zero-window case.
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0">
      <div style="height:0; overflow:auto;"><div style="height:200px;"><p id="collapsed">inside a zero-height scroller</p></div></div>
    </body></html>`);
    const o = await observe("collapsed");
    expect(factsOf(o, "collapsed").clipped_by_ancestor).toBe(true);
  });

  test("horizontal scroll axis: content beyond the right edge of a horizontal scroller is reachable, not clipped (the diagram-surface shape)", async () => {
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0">
      <div style="width:200px; overflow-x:auto; overflow-y:hidden;">
        <div style="width:600px; height:50px;"><p id="hscroll" style="margin-left:400px;">far right</p></div>
      </div>
    </body></html>`);
    const o = await observe("hscroll");
    expect(factsOf(o, "hscroll").clipped_by_ancestor).toBe(false);
  });

  test("overflow-x: hidden; overflow-y: auto (the doc-reader shape) — content below the fold in the Y axis is reachable; content beyond the X clip is not", async () => {
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0">
      <div style="width:300px; height:200px; overflow-x:hidden; overflow-y:auto;">
        <div style="height:500px;">
          <p id="below-y" style="margin-top:400px;">below the y fold</p>
          <div style="width:600px; margin-top:10px;"><p id="beyond-x">beyond the x clip</p></div>
        </div>
      </div>
    </body></html>`);
    expect(factsOf(await observe("below-y"), "below-y").clipped_by_ancestor).toBe(false);
    expect(factsOf(await observe("beyond-x"), "beyond-x").clipped_by_ancestor).toBe(true);
  });
});

// SIS-1403 — fullPage captures must start from a deterministic origin. The app scrolls its
// inner scrollers legitimately (CodeMirror cursor scroll-into-view on a confirmation), and
// that position persists across states on one page load; the custody states' fullPage captures
// differed by a ~28px scroll offset between back-to-back runs at the same commit. The reset
// helper anchors every scrollable container and the window to the origin, then SETTLES —
// re-checking after the page's async scroll scheduling (a scrollIntoView queued before the
// reset still fires) — so a state's pixels never depend on the sequence's scroll history.
describe("resetScrollForCapture — deterministic fullPage capture origin (SIS-1403)", () => {
  let rp: Page;
  let rcontext: BrowserContext;
  beforeEach(bounded(async () => {
    rcontext = await createVerifierContext(browser, { viewport: { width: 400, height: 400 }, deviceScaleFactor: 1, locale: "en-US" });
    rp = await createVerifierPage(rcontext, browser);
  }));
  afterEach(bounded(async () => {
    await closeVerifierContext(rcontext, browser);
  }));

  /** The doc-reader shape: a tall page with a tall inner scroller (the cm-scroller stand-in). */
  const setupScrolled = async (): Promise<void> => {
    await rp.setContent(
      `<!DOCTYPE html><html><body style="margin:0; height:2000px;">
        <div id="cmscroller" style="height:300px; overflow:auto;">
          <div style="height:3000px;"><p id="deep" style="margin-top:2500px;">deep content</p></div>
        </div>
      </body></html>`,
    );
    await rp.evaluate(() => {
      window.scrollTo(0, 600);
      const el = document.querySelector<HTMLElement>("#cmscroller");
      if (el === null) throw new Error("#cmscroller missing");
      el.scrollTop = 400;
    });
  };

  const scrollOf = async (): Promise<{ window_y: number; container_y: number }> =>
    rp.evaluate(() => {
      const el = document.querySelector<HTMLElement>("#cmscroller");
      return { window_y: window.scrollY, container_y: el?.scrollTop ?? -1 };
    });

  test("a scrolled window and inner scroller return to the origin (the custody-capture shape)", async () => {
    await setupScrolled();
    const before = await scrollOf();
    expect(before.window_y).toBe(600);
    expect(before.container_y).toBe(400);
    await rp.evaluate(resetScrollForCapture as unknown as (a: unknown) => Promise<unknown>, 5);
    expect(await scrollOf()).toEqual({ window_y: 0, container_y: 0 });
  });

  test("an async re-scroll queued before the reset (the CodeMirror scroll-into-view shape) is caught by the SETTLE loop, not the first anchor", async () => {
    await setupScrolled();
    // CodeMirror scrolls the cursor into view ASYNCHRONOUSLY — the scroll lands after the
    // reset's first pass. A single-pass reset reads a clean origin here and returns, leaving
    // the scroller at 300 — exactly the non-determinism the ship's reproduction check hit.
    await rp.evaluate(() => {
      setTimeout(() => {
        const el = document.querySelector<HTMLElement>("#cmscroller");
        if (el !== null) el.scrollTop = 300;
      }, 30);
    });
    const result = (await rp.evaluate(resetScrollForCapture as unknown as (a: unknown) => Promise<{ attempts: number; window_y: number; dirty_containers: number }>, 5)) as { attempts: number; window_y: number; dirty_containers: number };
    // The first anchor reads 400 (dirty) and the queued 300 lands mid-settle — only the settle
    // loop's later passes can bring the origin clean. attempts >= 2 pins that the loop, not
    // the first pass, did the catching (a plain-anchor-only implementation fails here).
    expect(result.attempts).toBeGreaterThanOrEqual(2);
    expect(result.dirty_containers).toBe(0);
    expect(await scrollOf()).toEqual({ window_y: 0, container_y: 0 });
  });

  test("a scroll queued after a CLEAN first pass is still caught — the reset always settles before returning (adversarial #2)", async () => {
    await rp.setContent(
      `<!DOCTYPE html><html><body style="margin:0; height:2000px;">
        <div id="cmscroller" style="height:300px; overflow:auto;">
          <div style="height:3000px;"></div>
        </div>
      </body></html>`,
    );
    // The page is clean when the reset's first anchor runs; the queued scroll fires ~30ms in.
    // A reset that exits without settling (clean first pass → immediate return) misses it and
    // the scroller stays at 120 — the capture would be scroll-history-dependent.
    await rp.evaluate(() => {
      setTimeout(() => {
        const el = document.querySelector<HTMLElement>("#cmscroller");
        if (el !== null) el.scrollTop = 120;
      }, 30);
    });
    const result = (await rp.evaluate(resetScrollForCapture as unknown as (a: unknown) => Promise<{ attempts: number; dirty_containers: number }>, 5)) as { attempts: number; dirty_containers: number };
    expect(result.attempts).toBeGreaterThanOrEqual(2);
    expect(result.dirty_containers).toBe(0);
    const container = await rp.evaluate(() => document.querySelector<HTMLElement>("#cmscroller")?.scrollTop ?? -1);
    expect(container).toBe(0);
  });

  test("a horizontal scroll axis is reset too (the diagram-surface shape)", async () => {
    await rp.setContent(
      `<!DOCTYPE html><html><body style="margin:0">
        <div id="hscroll" style="width:200px; overflow-x:auto;"><div style="width:900px; height:40px;"></div></div>
      </body></html>`,
    );
    await rp.evaluate(() => {
      const el = document.querySelector<HTMLElement>("#hscroll");
      if (el === null) throw new Error("#hscroll missing");
      el.scrollLeft = 350;
    });
    await rp.evaluate(resetScrollForCapture as unknown as (a: unknown) => Promise<unknown>, 5);
    const left = await rp.evaluate(() => document.querySelector<HTMLElement>("#hscroll")?.scrollLeft ?? -1);
    expect(left).toBe(0);
  });

  test("a clean page settles without work: zero dirty containers and the origin clean (window included in the metric)", async () => {
    await rp.setContent(`<!DOCTYPE html><html><body style="margin:0"><p id="plain">still</p></body></html>`);
    const result = (await rp.evaluate(resetScrollForCapture as unknown as (a: unknown) => Promise<{ attempts: number; window_y: number; dirty_containers: number }>, 5)) as { attempts: number; window_y: number; dirty_containers: number };
    expect(result.dirty_containers).toBe(0);
    expect(result.window_y).toBe(0);
  });
});

// =============================================================================================
// SIS-1769 — drawn marks, raw SVG paint and custom-property reads, observed in real Chromium.
// proves ADR-0094:D11 (a drawn mark is an SVG geometry or text element, css-visible, with bounding-box extent on
//        at least one axis, counted in the observed element's subtree through OPEN shadow roots only)
//        ADR-0094:D15 / D16 (the normalizers fed the strings Chromium really serializes) / ADR-0094:D17 / D18
//        (getPropertyValue's computed value, var() substituted; "" recorded missing; only requested names read)
//        ADR-0094:D7 (mocks cannot stand in for the browser) / ADR-0092:D2 (one observation call) / plan-0624 U3 / U5 / U6 / KTD3 / KTD9 / KTD10
// Plausible violators: counting every descendant element (the empty-<g> shape counts > 0); skipping shadow roots
// (the open-shadow shape counts 0); reaching into a closed shadow root; counting hidden or zero-extent marks;
// rejecting a straight line (extent on one axis only); `querySelectorAll("textpath")` (HTML-lowercased: a
// textPath is missed); counting an HTML element named like a mark; a missing read stored as ""; reading every
// `--*` property instead of the requested names; reading names in a second page.evaluate.

describe("drawn marks — ADR-0094:D11's count over an observed element's subtree (real Chromium)", () => {
  let mp: Page;
  let mcontext: BrowserContext;
  beforeAll(bounded(async () => {
    mcontext = await createVerifierContext(browser, { viewport: { width: 800, height: 900 }, deviceScaleFactor: 1, locale: "en-US" });
    mp = await createVerifierPage(mcontext, browser);
    await mp.setContent(
      `<!DOCTYPE html><html><body style="margin:0">
        <div id="basic"><svg width="200" height="60"><rect width="10" height="10"/><circle cx="30" cy="10" r="5"/><path d="M40 0 L60 20"/><ellipse cx="80" cy="10" rx="5" ry="3"/><polyline points="0,30 10,40 20,30"/><polygon points="30,30 40,40 50,30"/><line x1="60" y1="30" x2="80" y2="40" stroke="black"/></svg></div>
        <div id="empty"><svg width="200" height="60"><g></g><g><g></g></g><defs><linearGradient id="lg"><stop offset="0" stop-color="red"/></linearGradient></defs></svg></div>
        <div id="defs-only"><svg width="200" height="60"><defs><rect width="10" height="10"/><path d="M0 0 L50 0"/></defs></svg></div>
        <div id="openshadow"></div>
        <div id="nestedshadow"></div>
        <div id="closedshadow"></div>
        <div id="canvas"><canvas width="50" height="50"></canvas></div>
        <div id="img"><img width="50" height="50" alt="" src="data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='50' height='50'%3E%3Crect width='40' height='40'/%3E%3C/svg%3E"></div>
        <div id="hidden"><svg width="200" height="60"><rect width="10" height="10" style="display:none"/><rect x="20" width="10" height="10" style="visibility:hidden"/><rect x="40" width="10" height="10" style="opacity:0"/><rect x="60" width="10" height="10"/></svg></div>
        <div id="extent"><svg width="200" height="60"><rect width="0" height="0"/><circle cx="5" cy="5" r="0"/><line x1="0" y1="10" x2="50" y2="10" stroke="black"/><line x1="70" y1="0" x2="70" y2="40" stroke="black"/></svg></div>
        <div id="text"><svg width="200" height="80"><text x="10" y="20">A</text><text x="10" y="40"><tspan>B</tspan></text><defs><path id="tpp" d="M10 60 L190 60"/></defs><text><textPath href="#tpp">C</textPath></text></svg></div>
        <div id="htmlnamed"><rect style="display:block;width:10px;height:10px">r</rect><path style="display:block;width:10px;height:10px">p</path><circle style="display:block;width:10px;height:10px">c</circle><text style="display:block">t</text></div>
        <svg width="40" height="40"><rect id="selfmark" width="10" height="10"/></svg>
        <p id="plainp">no svg here</p>
      </body></html>`,
    );
    await mp.evaluate(() => {
      const svg = '<svg width="60" height="30"><rect width="10" height="10"/><rect x="20" width="10" height="10"/></svg>';
      document.getElementById("openshadow")!.attachShadow({ mode: "open" }).innerHTML = svg;
      document.getElementById("closedshadow")!.attachShadow({ mode: "closed" }).innerHTML = svg;
      const outer = document.getElementById("nestedshadow")!.attachShadow({ mode: "open" });
      outer.innerHTML = '<svg width="20" height="20"><circle cx="5" cy="5" r="4"/></svg><div id="inner-host"></div>';
      (outer.getElementById("inner-host") as HTMLElement).attachShadow({ mode: "open" }).innerHTML = '<svg width="20" height="20"><rect width="5" height="5"/></svg>';
      const ctx = (document.querySelector("#canvas canvas") as HTMLCanvasElement).getContext("2d")!;
      ctx.fillRect(0, 0, 40, 40);
    });
  }));
  afterAll(bounded(async () => {
    await closeVerifierContext(mcontext, browser);
  }));

  const marksOf = async (id: string): Promise<number | undefined> => {
    const el = await mp.$(`#${id}`);
    if (el === null) throw new Error(`#${id} not found`);
    const o = await mp.evaluate(observeInPage as unknown as (a: unknown) => PageObservation, { subjects: [{ semantic_id: id, elements: [el] }], scope: null });
    return (o.subjects[0]?.elements[0] as { drawn_marks?: number } | undefined)?.drawn_marks;
  };

  test("the seven geometry elements each count once", async () => {
    expect(await marksOf("basic")).toBe(7);
  });

  test("an svg holding only <g> and <defs> counts 0 (containers and paint servers are not marks)", async () => {
    expect(await marksOf("empty")).toBe(0);
  });

  test("geometry inside <defs> is not rendered and counts 0", async () => {
    expect(await marksOf("defs-only")).toBe(0);
  });

  test("marks inside an OPEN shadow root count, nested open roots included", async () => {
    expect(await marksOf("openshadow")).toBe(2);
    expect(await marksOf("nestedshadow")).toBe(2);
  });

  test("negative control: the same marks inside a CLOSED shadow root, painted into a canvas, or inside an <img>'s SVG count 0", async () => {
    expect(await marksOf("closedshadow")).toBe(0);
    expect(await marksOf("canvas")).toBe(0);
    expect(await marksOf("img")).toBe(0);
  });

  test("a hidden mark (display: none, visibility: hidden, opacity: 0) does not count; its visible sibling does", async () => {
    expect(await marksOf("hidden")).toBe(1);
  });

  test("a zero-extent mark does not count, while a straight horizontal or vertical line (extent on one axis) does", async () => {
    expect(await marksOf("extent")).toBe(2);
  });

  test("SVG text elements count — text, tspan, and the camel-cased textPath (the referenced path in <defs> does not)", async () => {
    // text(A) + text(B) + tspan(B) + text(C) + textPath(C)
    expect(await marksOf("text")).toBe(5);
  });

  test("an HTML element named like a mark (rect, path, circle, text in the HTML namespace) does not count", async () => {
    expect(await marksOf("htmlnamed")).toBe(0);
  });

  test("the observed element counts itself when it is a mark", async () => {
    expect(await marksOf("selfmark")).toBe(1);
  });

  test("an element with no SVG in its subtree records 0 — a count, never an absent fact", async () => {
    expect(await marksOf("plainp")).toBe(0);
  });
});

describe("raw SVG paint — the normalizers read what Chromium serializes (ADR-0094:D15 / D16 / D19)", () => {
  let pp: Page;
  let pcontext: BrowserContext;
  beforeAll(bounded(async () => {
    pcontext = await createVerifierContext(browser, { viewport: { width: 400, height: 400 }, deviceScaleFactor: 1, locale: "en-US" });
    pp = await createVerifierPage(pcontext, browser);
    await pp.setContent(
      `<!DOCTYPE html><html><body style="margin:0; --dv-accent: #356233; --dv-ink: #402900">
        <svg width="300" height="200">
          <defs><linearGradient id="dv-gradient"><stop offset="0" stop-color="#356233"/><stop offset="1" stop-color="#fff8dd"/></linearGradient></defs>
          <rect id="accent" width="20" height="20" style="fill: var(--dv-accent)"/>
          <rect id="gradient" x="30" width="20" height="20" style="fill: url(#dv-gradient) var(--dv-accent)"/>
          <line id="dashed" x1="0" y1="50" x2="200" y2="50" style="stroke: var(--dv-ink); stroke-width: 2px; stroke-dasharray: 4 2"/>
          <line id="zero-dash" x1="0" y1="70" x2="200" y2="70" style="stroke: var(--dv-ink); stroke-dasharray: 0 0"/>
          <line id="percent" x1="0" y1="90" x2="200" y2="90" style="stroke: var(--dv-ink); stroke-width: 10%; stroke-dasharray: 10% 5%"/>
          <path id="solid" d="M0 120 L200 120" style="fill: none; stroke: var(--dv-ink); stroke-width: 1px"/>
        </svg>
      </body></html>`,
    );
  }));
  afterAll(bounded(async () => {
    await closeVerifierContext(pcontext, browser);
  }));

  /** One observed SVG mark as a snapshot the operator can read: the computed strings are exactly the page's. */
  const observedMark = async (id: string) => {
    const el = await pp.$(`#${id}`);
    if (el === null) throw new Error(`#${id} not found`);
    const o = await pp.evaluate(observeInPage as unknown as (a: unknown) => PageObservation, { subjects: [{ semantic_id: id, elements: [el] }], scope: null });
    const facts = o.subjects[0]!.elements[0]!;
    return { raw: facts.computed_style as unknown as Record<string, string | undefined>, snap: snapshot({ subjects: [subject("control", [element({ computed_style: facts.computed_style as never })])] }) };
  };
  const rule = (value: Record<string, unknown>) => resolved(controlStyleRule({ subjects: [{ semantic_id: "control", cardinality: one }], expected: { value, tolerance: 0 } as never }));

  test("the collector records raw fill, stroke, stroke_width and stroke_dasharray on SVG marks", async () => {
    const { raw } = await observedMark("dashed");
    expect(raw["stroke"]).toBe("rgb(64, 41, 0)");
    expect(raw["stroke_width"]).toBe("2px");
    expect(raw["stroke_dasharray"]).toBe("4px, 2px");
    expect(typeof raw["fill"]).toBe("string");
  });

  test("a fill painted through a custom property normalizes to its hex; the paint server with that fallback is capability-unsupported", async () => {
    expect(evaluateComputedStyle(rule({ fill_srgb: "#356233" }), (await observedMark("accent")).snap).kind).toBe(OutcomeKind.Satisfied);
    const gradient = await observedMark("gradient");
    expect(gradient.raw["fill"] ?? "").toMatch(/^url\(/);
    expect(evaluateComputedStyle(rule({ fill_srgb: "#356233" }), gradient.snap)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
  });

  test("dashed stroke: stroke_srgb, stroke_width_px 2 and dashed; an all-zero dash list is none; a solid path is none at 1 px", async () => {
    expect(evaluateComputedStyle(rule({ stroke_srgb: "#402900", stroke_width_px: 2, stroke_dasharray_kind: "dashed" }), (await observedMark("dashed")).snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ stroke_dasharray_kind: "none" }), (await observedMark("zero-dash")).snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(rule({ stroke_srgb: "#402900", stroke_width_px: 1, stroke_dasharray_kind: "none" }), (await observedMark("solid")).snap).kind).toBe(OutcomeKind.Satisfied);
  });

  test("a percentage stroke width is capability-unsupported (never 10 px) while its percentage dash list is dashed", async () => {
    const pct = await observedMark("percent");
    expect(pct.raw["stroke_width"]).toBe("10%");
    expect(evaluateComputedStyle(rule({ stroke_width_px: 10 }), pct.snap)).toMatchObject({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported });
    expect(evaluateComputedStyle(rule({ stroke_dasharray_kind: "dashed" }), pct.snap).kind).toBe(OutcomeKind.Satisfied);
  });
});

describe("custom-property reads — the requested names, read in the one observation call (ADR-0094:D17 / D18 / KTD9 / KTD10)", () => {
  let cp: Page;
  let ccontext: BrowserContext;
  const HOST_STYLE = "--dv-accent: #356233; --dv-var: var(--dv-accent); --dv-spaced:   Foo    Bar  ; --dv-literal: missing; --dv-other: #000000";
  const binding = (): Binding => ({
    schema_version: "1",
    binding_id: "custom-property-reads",
    contract_id: "custom-property-reads",
    consumer_id: "calibration",
    subjects: [
      { semantic_id: "host", locator: '[data-subject="host"]', expected_cardinality: one },
      { semantic_id: "other", locator: '[data-subject="other"]', expected_cardinality: one },
    ],
    states: [{ state_id: "default", setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: "host", count: 1 } }],
    actions: [],
    native_control_inventory: { scope_locator: "body" },
  });
  const REQUESTED = ["--dv-accent", "--dv-var", "--dv-spaced", "--dv-literal", "--dv-unset"];
  const collect = (custom_property_reads?: Readonly<Record<string, readonly string[]>>) =>
    collectSnapshot(cp, { binding: binding(), state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 5000 }, ...(custom_property_reads === undefined ? {} : { custom_property_reads }) });
  const readsOf = (snap: { subjects: readonly { semantic_id: string; elements: readonly unknown[] }[] }, id: string) =>
    (snap.subjects.find((x) => x.semantic_id === id)?.elements[0] as { custom_properties?: Record<string, unknown> } | undefined)?.custom_properties;

  beforeAll(bounded(async () => {
    ccontext = await createVerifierContext(browser, { viewport: { width: 400, height: 400 }, deviceScaleFactor: 1, locale: "en-US" });
    cp = await createVerifierPage(ccontext, browser);
    await cp.setContent(`<!DOCTYPE html><html><body style="margin:0"><main><section data-subject="host" style="${HOST_STYLE}">host</section><p data-subject="other">other</p></main></body></html>`);
  }));
  afterAll(bounded(async () => {
    await closeVerifierContext(ccontext, browser);
  }));

  test("each requested name is recorded as exactly the browser's getPropertyValue (var() substituted), and the empty answer as missing", async () => {
    const res = await collect({ host: REQUESTED });
    if (!res.ok) throw new Error(`collect failed: ${JSON.stringify(res.error)}`);
    const truth = await cp.evaluate((names: string[]) => {
      const cs = getComputedStyle(document.querySelector('[data-subject="host"]')!);
      return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n)]));
    }, REQUESTED);
    expect(truth["--dv-var"]?.trim()).toBe("#356233");
    expect(truth["--dv-unset"]).toBe("");
    expect(readsOf(res.value, "host")).toEqual({
      "--dv-accent": { kind: "value", value: truth["--dv-accent"] },
      "--dv-var": { kind: "value", value: truth["--dv-var"] },
      "--dv-spaced": { kind: "value", value: truth["--dv-spaced"] },
      "--dv-literal": { kind: "value", value: "missing" },
      "--dv-unset": { kind: "missing" },
    });
    expect(decodeSnapshot(JSON.parse(JSON.stringify(res.value))).ok).toBe(true);
  });

  test("negative control: an unrequested custom property the host sets (--dv-other) is absent, and a subject with no requested names carries no reads", async () => {
    const res = await collect({ host: ["--dv-accent"] });
    if (!res.ok) throw new Error("must collect");
    expect(Object.keys(readsOf(res.value, "host") ?? {})).toEqual(["--dv-accent"]);
    expect(Object.keys(readsOf(res.value, "other") ?? {})).toEqual([]);
  });

  test("a name not starting with -- is never read (it would read an ordinary property)", async () => {
    const res = await collect({ host: ["--dv-accent", "color"] });
    if (!res.ok) throw new Error("must collect");
    expect(Object.keys(readsOf(res.value, "host") ?? {})).toEqual(["--dv-accent"]);
  });

  test("ADR-0092:D2: the reads ride in the ONE observeInPage call — no other evaluated function reads custom properties", async () => {
    const calls: string[] = [];
    let observeCalls = 0;
    const original = cp.evaluate.bind(cp);
    (cp as unknown as { evaluate: (...a: unknown[]) => unknown }).evaluate = (...args: unknown[]) => {
      if (args[0] === observeInPage) observeCalls++;
      else calls.push(String(args[0]));
      return (original as unknown as (...a: unknown[]) => unknown)(...args);
    };
    let hostReads: Record<string, unknown> | undefined;
    try {
      const res = await collect({ host: REQUESTED });
      if (!res.ok) throw new Error(`collect failed: ${JSON.stringify(res.error)}`);
      hostReads = readsOf(res.value, "host");
    } finally {
      (cp as unknown as { evaluate: unknown }).evaluate = original;
    }
    expect(Object.keys(hostReads ?? {}).sort()).toEqual([...REQUESTED].sort());
    expect(observeCalls).toBe(1);
    expect(calls.filter((src) => /getPropertyValue/.test(src))).toEqual([]);
  });
});

// =============================================================================================
// SIS-1815 — collector 4: style values, the vertical excess, the boxes and the backdrop walk, in real Chromium.
// proves ADR-0094:D45 (each raw string is the browser's own getComputedStyle value; the user-select record; every new
//        fact rides in the one observation call) / ADR-0094:D46 (user-select's `auto` resolved as CSS UI 4 resolves it)
//        ADR-0094:D48 (the vertical excess; the document's on the root) / ADR-0094:D49 (both boxes as the border box
//        inset by the computed borders, and by the padding for the content box; a reason in their place)
//        ADR-0094:D50 (the walk: own background first, then ancestors, crossing an open shadow root to its host;
//        skips, passes, keeps, stops) / ADR-0094:D51 (each page-side refusal for its own shape; the sample in the
//        element's own tree) / ADR-0094:D4 (separate facts; the existing ones unchanged) / ADR-0094:D1 / ADR-0094:D7
//        (mocks cannot stand in for the browser) / ADR-0094:D41 / ADR-0092:D2 (one observation call; the walk's cost
//        bounded per node) / plan-0648 U3 / U4 / KTD1 / KTD4 / KTD8 / KTD10 / KTD11
// Records are read with the snapshot's field names (plan-0648 KTD2), on `observeInPage`'s per-element output and on
// `collectSnapshot`'s snapshot; kinds and reasons are STYLE_RECORD's (test-support.ts). The serializations were
// probed in this repo's Chromium 145.0.7632.6 (Playwright 1.58.2) on 2026-11-26.
// Plausible violators: the child's computed keyword taken as the resolved user-select (the auto-under-none child reads
// auto); getBoundingClientRect taken as the content box; `isTransformed` reused for D49 (the translate-only element
// refuses); a zoom checked on the element only (Chromium computes an ancestor's zoom 2 as the child's zoom 1); an
// uncached ancestor walk (pseudo-element reads grow with elements × depth); walking ancestors only (the filled
// button's own label backdrop is the page); stopping at the first non-transparent layer; treating the root's
// transparency as white; checking opacity only up to the opaque layer; sampling with document.elementsFromPoint (the
// shadow-root text sees only its host); computing a ratio in the page.
type Box = { x: number; y: number; width: number; height: number };
type Recorded = {
  readonly computed_style: Record<string, string | undefined>;
  readonly facts: Record<string, boolean>;
  readonly rect: Box;
  readonly overflow_x_excess_px?: number;
  readonly overflow_y_excess_px?: number;
  readonly user_select?: { computed: string; resolved: string };
  readonly boxes?: { kind: string; reason?: string; content_box?: Box; padding_box?: Box };
  readonly contrast?: { kind: string; reason?: string; foreground?: string; layers?: string[]; sample?: string };
};
const SR = STYLE_RECORD;
const RAW_FIELDS: Readonly<Record<string, string>> = { text_overflow: "text-overflow", overflow_y: "overflow-y", max_height: "max-height", transform: "transform", rotate: "rotate", scale: "scale", animation_name: "animation-name", white_space: "white-space" };
const hookOf = (id: string) => `[data-subject="${id}"]`;

/** Registers a context and a page holding `html` for the enclosing describe; returns a getter for the page. */
// NOTE the page opens in a beforeEach that runs once, not in a beforeAll: bun 1.2.21 runs every describe's
// beforeAll before the file's first test, so beforeAll pages all stayed open together (about 25 here, in one
// browser), and in a multi-file run collect deadlines and hook timeouts then fired at random describes. A
// beforeEach runs just before its describe's tests, and the afterAll closes the page after them, so one
// shapes page is open at a time. Fixture setup only; no assertion changes.
function shapesPage(html: string, viewport = { width: 800, height: 900 }): () => Page {
  let ctx: BrowserContext | undefined;
  let p: Page | undefined;
  beforeEach(bounded(async () => {
    if (ctx !== undefined) return;
    ctx = await createVerifierContext(browser, { viewport, deviceScaleFactor: 1, locale: "en-US" });
    p = await createVerifierPage(ctx, browser);
    await p.setContent(html);
  }));
  afterAll(bounded(async () => {
    if (ctx !== undefined) await closeVerifierContext(ctx, browser);
  }));
  return () => {
    if (p === undefined) throw new Error("page not ready");
    return p;
  };
}

/** Observe the hooked elements (and any extra handles, e.g. inside a shadow root) in ONE observeInPage call. */
async function observeHooks(p: Page, ids: readonly string[], extra: Readonly<Record<string, ElementHandle>> = {}): Promise<Record<string, Recorded>> {
  const subjects: { semantic_id: string; elements: ElementHandle[] }[] = [];
  for (const id of ids) {
    const el = await p.$(hookOf(id));
    if (el === null) throw new Error(`${hookOf(id)} not found`);
    subjects.push({ semantic_id: id, elements: [el] });
  }
  for (const [id, el] of Object.entries(extra)) subjects.push({ semantic_id: id, elements: [el] });
  const o = await p.evaluate(observeInPage as unknown as (a: unknown) => PageObservation, { subjects, scope: null });
  return Object.fromEntries(o.subjects.map((s) => [s.semantic_id, s.elements[0] as unknown as Recorded]));
}

/** The browser's own computed values for one hooked element, read in a separate evaluate. */
const truthOf = (p: Page, id: string, props: readonly string[]) =>
  p.evaluate(([sel, names]) => {
    const cs = getComputedStyle(document.querySelector(sel)!);
    return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n)]));
  }, [hookOf(id), [...props]] as [string, string[]]);

const shapesBinding = (ids: readonly string[]): Binding => ({
  schema_version: "1",
  binding_id: "sis-1815-shapes",
  contract_id: "sis-1815-shapes",
  consumer_id: "calibration",
  subjects: ids.map((id) => ({ semantic_id: id, locator: hookOf(id), expected_cardinality: one })),
  states: [{ state_id: "default", setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: ids[0] ?? "", count: 1 } }],
  actions: [],
  native_control_inventory: { scope_locator: "body" },
});
async function collectHooks(p: Page, ids: readonly string[]): Promise<Snapshot> {
  const res = await collectSnapshot(p, { binding: shapesBinding(ids), state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 5000 } });
  if (!res.ok) throw new Error(`collect failed: ${JSON.stringify(res.error)}`);
  return res.value;
}
const styleOn = (id: string, value: Record<string, unknown>, tolerance = 0) =>
  resolved(controlStyleRule({ subjects: [{ semantic_id: id, cardinality: one }], expected: { value, tolerance } as ClaimSpec["expected"] }));
const floorOn = (id: string) => resolved(controlHeightRule({ subjects: [{ semantic_id: id, cardinality: one }], expected: { ...CONTRAST_FLOOR } as ClaimSpec["expected"] }));
const detailOf = (out: { kind: OutcomeKind; detail?: string }) => (out.kind === OutcomeKind.Unavailable ? out.detail ?? "" : "");
const unsupported = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported };

describe("collector 4 raw strings — each is the browser's own computed value (ADR-0094:D45 / ADR-0094:D4)", () => {
  const RAW_IDS = ["to-ellipsis", "to-clip", "ws-pre", "ws-pre-wrap", "ws-pair", "oy-auto", "oy-hidden", "mh-percent", "mh-infinite", "rot-90", "tf-matrix", "sc-pair", "anim", "anim-case"];
  // NOTE no @keyframes rule matches pulse or Spin: D46 reads the name, and a running animation would hold readiness.
  const page = shapesPage(`<!DOCTYPE html><html><body style="margin:0">
    <div data-subject="to-ellipsis" style="width:80px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">a long line of text that is cut</div>
    <div data-subject="to-clip" style="text-overflow:clip">clip</div>
    <div data-subject="ws-pre" style="white-space:pre">pre</div>
    <div data-subject="ws-pre-wrap" style="white-space:pre-wrap">pre-wrap</div>
    <div data-subject="ws-pair" style="white-space-collapse:preserve-breaks; text-wrap-mode:nowrap">pair</div>
    <div data-subject="oy-auto" style="overflow-y:auto; max-height:288px">auto</div>
    <div data-subject="oy-hidden" style="overflow-y:hidden; max-height:none">hidden</div>
    <div data-subject="mh-percent" style="max-height:50%">percent</div>
    <div data-subject="mh-infinite" style="max-height:calc(infinity * 1px)">infinite</div>
    <div data-subject="rot-90" style="rotate:90deg; width:40px; height:20px">rot</div>
    <div data-subject="tf-matrix" style="transform:rotate(30deg); width:40px">matrix</div>
    <div data-subject="sc-pair" style="scale:2 3; width:40px">scale</div>
    <div data-subject="anim" style="animation-name:pulse">anim</div>
    <div data-subject="anim-case" style="animation-name:pulse, none, Spin">anim case</div>
  </body></html>`);

  test("each of the eight raw strings equals Chromium's getComputedStyle value for the authored CSS, on every element", async () => {
    const recorded = await observeHooks(page(), RAW_IDS);
    for (const id of RAW_IDS) {
      const truth = await truthOf(page(), id, Object.values(RAW_FIELDS));
      for (const [field, prop] of Object.entries(RAW_FIELDS)) expect({ id, field, value: recorded[id]?.computed_style[field] }).toEqual({ id, field, value: truth[prop] });
    }
  });

  test("the consumers' forms are recorded as Chromium serializes them: rotate in deg with transform none, a transform matrix, a two-value white-space, the clamped infinite max-height, animation names with case kept", async () => {
    const r = await observeHooks(page(), RAW_IDS);
    expect(r["to-ellipsis"]?.computed_style["text_overflow"]).toBe("ellipsis");
    expect(r["to-clip"]?.computed_style["text_overflow"]).toBe("clip");
    expect([r["rot-90"]?.computed_style["rotate"], r["rot-90"]?.computed_style["transform"]]).toEqual(["90deg", "none"]);
    expect(r["tf-matrix"]?.computed_style["transform"] ?? "").toMatch(/^matrix\(0\.866025, 0\.5, -0\.5, 0\.866025, 0, 0\)$/);
    expect(r["ws-pair"]?.computed_style["white_space"]).toBe("preserve-breaks nowrap");
    expect(r["mh-infinite"]?.computed_style["max_height"]).toBe("3.35544e+07px");
    expect(r["oy-hidden"]?.computed_style["max_height"]).toBe("none");
    expect(r["anim-case"]?.computed_style["animation_name"]).toBe("pulse, none, Spin");
  });

  test("ADR-0094:D4: beside them, facts keeps exactly its six booleans and the existing raw strings still read the browser's values", async () => {
    const r = await observeHooks(page(), ["to-ellipsis", "oy-auto"]);
    for (const id of ["to-ellipsis", "oy-auto"]) {
      expect(Object.keys(r[id]?.facts ?? {}).sort()).toEqual(["clipped_by_ancestor", "css_visible", "has_layout_box", "occluded_sample", "present", "transformed"]);
      const truth = await truthOf(page(), id, ["font-size", "display", "overflow-x"]);
      expect({ id, font_size: r[id]?.computed_style["font_size"], display: r[id]?.computed_style["display"], overflow_x: r[id]?.computed_style["overflow_x"] }).toEqual({ id, font_size: truth["font-size"], display: truth["display"], overflow_x: truth["overflow-x"] });
      expect(typeof r[id]?.computed_style["text_overflow"]).toBe("string");
    }
  });

  test("ADR-0094:D46 / D47 on the strings real Chromium recorded: each key judges its faithful element and refuses what it cannot read", async () => {
    const snap = await collectHooks(page(), RAW_IDS);
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snap))).ok).toBe(true);
    expect(evaluateComputedStyle(styleOn("to-ellipsis", { text_overflow: "ellipsis" }), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("oy-auto", { overflow_y: "auto", max_height_px: { max: 288 } }), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("oy-hidden", { max_height_px: { max: 288 } }), snap)).toMatchObject({ kind: OutcomeKind.Violated, observed: { max_height_px: "none" } });
    const infinite = evaluateComputedStyle(styleOn("mh-infinite", { max_height_px: { max: 288 } }), snap);
    expect(infinite).toMatchObject(unsupported);
    expect(detailOf(infinite)).toContain("3.35544e+07px");
    expect(evaluateComputedStyle(styleOn("mh-percent", { max_height_px: { max: 288 } }), snap)).toMatchObject(unsupported);
    expect(evaluateComputedStyle(styleOn("ws-pre", { white_space: "pre" }), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("ws-pair", { white_space: "nowrap" }), snap)).toMatchObject(unsupported);
    expect(evaluateComputedStyle(styleOn("anim-case", { animation_name: "pulse, Spin" }), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("anim-case", { animation_name: "pulse, spin" }), snap).kind).toBe(OutcomeKind.Violated);
    expect(evaluateComputedStyle(styleOn("rot-90", { rotation_deg: 90 }), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("tf-matrix", { rotation_deg: 30 }, 0.01), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("sc-pair", { rotation_deg: 0 }), snap).kind).toBe(OutcomeKind.Satisfied);
  });
});

describe("user-select — the value in use, resolved in the page (ADR-0094:D46 / ADR-0094:G9 / plan-0648 KTD11)", () => {
  const US_IDS = ["us-root", "us-inherit", "us-auto", "us-text", "us-all-inherit", "us-all-auto", "us-editable", "us-textarea", "us-input", "us-plain"];
  const page = shapesPage(`<!DOCTYPE html><html data-subject="us-root"><body style="margin:0">
    <div style="user-select:none">
      <span data-subject="us-inherit">a</span>
      <span data-subject="us-auto" style="user-select:auto">b</span>
      <span data-subject="us-text" style="user-select:text">c</span>
    </div>
    <div style="user-select:all"><span data-subject="us-all-inherit">d</span><span data-subject="us-all-auto" style="user-select:auto">e</span></div>
    <div data-subject="us-editable" contenteditable="true">f</div>
    <textarea data-subject="us-textarea">g</textarea>
    <input data-subject="us-input" value="h">
    <span data-subject="us-plain">i</span>
    <div id="us-host" style="user-select:none"></div>
  </body></html>`);
  const EXPECTED: Readonly<Record<string, string>> = {
    "us-root": "text",
    "us-inherit": "none",
    "us-auto": "none",
    "us-text": "text",
    "us-all-inherit": "all",
    "us-all-auto": "all",
    "us-editable": "contain",
    "us-textarea": "contain",
    "us-input": "contain",
    "us-plain": "text",
    "us-shadow": "none",
  };
  const observeAll = async () => {
    const p = page();
    const inner = await p.evaluateHandle(() => {
      const host = document.getElementById("us-host")!;
      const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
      if (root.childElementCount === 0) root.innerHTML = '<span class="inner" style="user-select:auto">j</span>';
      return root.querySelector(".inner")!;
    });
    return observeHooks(p, US_IDS, { "us-shadow": inner.asElement() as ElementHandle });
  };

  test("the record pairs the browser's computed keyword with its resolved value: none and all pass down, a child's own auto resolves to its parent's none or all, text stays text, an editable element is contain, the root and an unconstrained element are text", async () => {
    const r = await observeAll();
    for (const id of US_IDS) {
      const truth = await truthOf(page(), id, ["user-select"]);
      expect({ id, record: r[id]?.user_select as unknown }).toEqual({ id, record: { computed: truth["user-select"], resolved: EXPECTED[id] } });
    }
  });

  test("ADR-0094:G9 static half: the auto child under a none parent computes auto but resolves none (the computed keyword is not the value in use)", async () => {
    const r = await observeAll();
    expect(r["us-auto"]?.user_select).toEqual({ computed: "auto", resolved: "none" });
  });

  test("an element in an open shadow root resolves from its host (the flat-tree parent CSS inheritance follows)", async () => {
    const r = await observeAll();
    expect(r["us-shadow"]?.user_select?.resolved).toBe("none");
  });

  test("through the core: a `none` gutter rule passes on the resolved value", async () => {
    const snap = await collectHooks(page(), ["us-auto", "us-plain"]);
    expect(evaluateComputedStyle(styleOn("us-auto", { user_select: "none" }), snap).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateComputedStyle(styleOn("us-plain", { user_select: "none" }), snap)).toMatchObject({ kind: OutcomeKind.Violated, observed: { user_select: "text" } });
  });
});

describe("vertical overflow excess (ADR-0094:D48)", () => {
  const EX_IDS = ["ex-root", "ex-scroller", "ex-fits", "ex-zero", "ex-wide"];
  const page = shapesPage(`<!DOCTYPE html><html data-subject="ex-root"><body style="margin:0; height:2000px">
    <div data-subject="ex-scroller" style="height:100px; overflow-y:auto"><div style="height:300px"></div></div>
    <div data-subject="ex-fits" style="height:100px; overflow-y:auto"><div style="height:60px"></div></div>
    <div data-subject="ex-zero" style="height:0"><div style="height:50px"></div></div>
    <div data-subject="ex-wide" style="width:100px; overflow-x:auto"><div style="width:250px; height:10px"></div></div>
  </body></html>`, { width: 400, height: 400 });

  test("each element records max(0, scrollHeight − clientHeight) — the document's on the root — beside its horizontal excess", async () => {
    const r = await observeHooks(page(), EX_IDS);
    const truth = await page().evaluate((ids: string[]) => Object.fromEntries(ids.map((id) => {
      const el = document.querySelector(`[data-subject="${id}"]`)!;
      return [id, { y: Math.max(0, el.scrollHeight - el.clientHeight), x: Math.max(0, el.scrollWidth - el.clientWidth) }];
    })), EX_IDS);
    for (const id of EX_IDS) expect({ id, y: r[id]?.overflow_y_excess_px }).toEqual({ id, y: truth[id]?.y });
    expect(EX_IDS.map((id) => r[id]?.overflow_y_excess_px)).toEqual([1600, 200, 0, 50, 0]);
  });

  test("negative control: the horizontal excess is unchanged — the horizontal scroller reads 150 on x and 0 on y, the vertical one 0 on x", async () => {
    const r = await observeHooks(page(), EX_IDS);
    expect([r["ex-wide"]?.overflow_x_excess_px, r["ex-wide"]?.overflow_y_excess_px]).toEqual([150, 0]);
    expect(r["ex-scroller"]?.overflow_x_excess_px).toBe(0);
  });
});

describe("content and padding boxes (ADR-0094:D49 / plan-0648 KTD10)", () => {
  const BX_IDS = ["bx-padded", "bx-plain", "bx-zero", "bx-split", "bx-contents", "bx-none", "bx-rotate", "bx-ancestor-scale", "bx-ancestor-skew", "bx-ancestor-zoom", "bx-zoom", "bx-translate", "bx-identity"];
  const page = shapesPage(`<!DOCTYPE html><html><body style="margin:0">
    <div data-subject="bx-padded" style="position:absolute; left:10px; top:20px; box-sizing:content-box; width:100.5px; height:40px; border-style:solid; border-width:1px 2px 3px 4px; padding:5px 6.25px 7px 8px">x</div>
    <div data-subject="bx-plain" style="position:absolute; left:200px; top:20px; width:50px; height:20px">x</div>
    <div data-subject="bx-zero" style="position:absolute; left:300px; top:20px; width:0; height:0; overflow:hidden">x</div>
    <div style="position:absolute; left:10px; top:100px; width:60px"><span data-subject="bx-split">words that wrap across several lines here</span></div>
    <div data-subject="bx-contents" style="display:contents"><span>x</span></div>
    <div data-subject="bx-none" style="display:none">x</div>
    <div data-subject="bx-rotate" style="position:absolute; left:10px; top:300px; width:40px; height:20px; rotate:10deg">x</div>
    <div style="position:absolute; left:100px; top:300px; scale:2"><div data-subject="bx-ancestor-scale" style="width:20px; height:10px">x</div></div>
    <div style="position:absolute; left:200px; top:300px; transform:skewX(10deg)"><div data-subject="bx-ancestor-skew" style="width:20px; height:10px">x</div></div>
    <div style="position:absolute; left:300px; top:300px; zoom:2"><div data-subject="bx-ancestor-zoom" style="width:20px; height:10px">x</div></div>
    <div data-subject="bx-zoom" style="position:absolute; left:400px; top:300px; zoom:2; width:20px; height:10px">x</div>
    <div style="position:absolute; left:10px; top:400px; transform:translate(10px, 5px)"><div data-subject="bx-translate" style="width:20px; height:10px">x</div></div>
    <div data-subject="bx-identity" style="position:absolute; left:100px; top:400px; width:20px; height:10px; rotate:0deg; scale:1">x</div>
  </body></html>`);
  const closeTo = (got: Box | undefined, want: Box) => {
    expect(got).toBeDefined();
    for (const k of ["x", "y", "width", "height"] as const) expect({ k, v: got?.[k] }).toEqual({ k, v: expect.closeTo(want[k], 3) });
  };

  test("a box with known borders and fractional padding records the border box inset by the borders (padding box) and by the padding too (content box), in the viewport frame", async () => {
    const r = await observeHooks(page(), BX_IDS);
    closeTo(r["bx-padded"]?.rect, { x: 10, y: 20, width: 120.75, height: 56 });
    expect(r["bx-padded"]?.boxes?.kind).toBe(SR.boxKind.measured);
    closeTo(r["bx-padded"]?.boxes?.padding_box, { x: 14, y: 21, width: 114.75, height: 52 });
    closeTo(r["bx-padded"]?.boxes?.content_box, { x: 22, y: 26, width: 100.5, height: 40 });
  });

  test("negative control: the same kind of element without border and padding records all three boxes equal, while the padded one's differ", async () => {
    const r = await observeHooks(page(), BX_IDS);
    const plain = r["bx-plain"];
    expect(plain?.boxes?.kind).toBe(SR.boxKind.measured);
    closeTo(plain?.boxes?.content_box, plain!.rect);
    closeTo(plain?.boxes?.padding_box, plain!.rect);
    expect(r["bx-padded"]?.boxes?.content_box?.width).not.toBeCloseTo(r["bx-padded"]!.rect.width, 1);
  });

  test("a zero-size box records zero-size boxes (zero is a measurement, not a refusal)", async () => {
    const r = await observeHooks(page(), BX_IDS);
    expect(r["bx-zero"]?.boxes?.kind).toBe(SR.boxKind.measured);
    expect([r["bx-zero"]?.boxes?.content_box?.width, r["bx-zero"]?.boxes?.content_box?.height, r["bx-zero"]?.boxes?.padding_box?.width, r["bx-zero"]?.boxes?.padding_box?.height]).toEqual([0, 0, 0, 0]);
  });

  test("each ADR-0094:D49 condition refuses with its own reason: not one fragment (an inline split across lines, display: contents, display: none); a non-identity rotate, scale or transform on the element or an ancestor, or a zoom other than 1 on either", async () => {
    const fragments = await page().evaluate(() => document.querySelector('[data-subject="bx-split"]')!.getClientRects().length);
    expect(fragments).toBeGreaterThan(1);
    const r = await observeHooks(page(), BX_IDS);
    const expected: [string, string][] = [
      ["bx-split", SR.boxRefusal.notOneFragment],
      ["bx-contents", SR.boxRefusal.notOneFragment],
      ["bx-none", SR.boxRefusal.notOneFragment],
      ["bx-rotate", SR.boxRefusal.nonIdentityTransform],
      ["bx-ancestor-scale", SR.boxRefusal.nonIdentityTransform],
      ["bx-ancestor-skew", SR.boxRefusal.nonIdentityTransform],
      ["bx-ancestor-zoom", SR.boxRefusal.nonIdentityTransform],
      ["bx-zoom", SR.boxRefusal.nonIdentityTransform],
    ];
    for (const [id, reason] of expected) {
      expect({ id, kind: r[id]?.boxes?.kind, reason: r[id]?.boxes?.reason, has_boxes: r[id]?.boxes?.content_box !== undefined }).toEqual({ id, kind: SR.boxKind.refused, reason, has_boxes: false });
    }
  });

  test("negative control: a translate-only ancestor and an identity rotate 0deg / scale 1 record measured boxes (the linear part is the identity)", async () => {
    const r = await observeHooks(page(), BX_IDS);
    for (const id of ["bx-translate", "bx-identity"]) {
      expect({ id, kind: r[id]?.boxes?.kind, width: r[id]?.boxes?.content_box?.width }).toEqual({ id, kind: SR.boxKind.measured, width: expect.closeTo(20, 3) });
    }
  });
});

describe("content and padding boxes — a reserved scrollbar refuses them, in a browser that shows scrollbars (ADR-0094:D49)", () => {
  // NOTE the verifier's own browser hides scrollbars, so this describe launches one Chromium with Playwright's
  // `--hide-scrollbars` default removed. A custom ::-webkit-scrollbar reserves its width there on every platform
  // (macOS overlay scrollbars reserve nothing); the guard below proves the environment really reserves space.
  let sbBrowser: Browser | undefined;
  let sbPage: Page | undefined;
  // NOTE opened in a once-only beforeEach for the reason shapesPage gives: a beforeAll here would launch this
  // second browser before the file's first test and keep it running beside the shared one for the whole file.
  beforeEach(bounded(async () => {
    if (sbBrowser !== undefined) return;
    // NOTE launched through the verifier's process retention, as every browser in this suite is: under Bun, a
    // finalized browser child that is not retained can close a later browser's reused pipe fds, which hangs or
    // kills the shared browser of the describes that run after this one in a multi-file run.
    sbBrowser = (await launchWithProcessRetention(() => chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] }))).value;
    sbPage = await sbBrowser.newPage({ viewport: { width: 400, height: 400 }, deviceScaleFactor: 1 });
    await sbPage.setContent(`<!DOCTYPE html><html><body style="margin:0">
      <style>.sb::-webkit-scrollbar { width: 12px; height: 12px; background: #cccccc; }</style>
      <div data-subject="sb-scroll" class="sb" style="width:100px; height:60px; overflow:scroll; border:2px solid #000000"><div style="width:200px; height:200px"></div></div>
      <div data-subject="sb-hidden" class="sb" style="width:100px; height:60px; overflow:hidden; border:2px solid #000000"><div style="width:200px; height:200px"></div></div>
    </body></html>`);
  }));
  afterAll(bounded(async () => {
    if (sbBrowser !== undefined) await sbBrowser.close();
  }));

  test("an element whose offsetWidth − clientWidth exceeds its border widths refuses its boxes as scrollbar-reserved, while its overflow-hidden twin records them", async () => {
    const p = sbPage!;
    const reserved = await p.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-subject="sb-scroll"]')!;
      return el.offsetWidth - el.clientWidth;
    });
    expect(reserved).toBeGreaterThan(4);
    const r = await observeHooks(p, ["sb-scroll", "sb-hidden"]);
    expect({ kind: r["sb-scroll"]?.boxes?.kind, reason: r["sb-scroll"]?.boxes?.reason }).toEqual({ kind: SR.boxKind.refused, reason: SR.boxRefusal.scrollbarReserved });
    expect(r["sb-hidden"]?.boxes?.kind).toBe(SR.boxKind.measured);
  });
});

describe("the walk's per-node record bounds its cost (ADR-0092:D2 / plan-0648 KTD4)", () => {
  const DEPTH = 30;
  const LEAVES = 100;
  const open = Array.from({ length: DEPTH }, (_, i) => `<div data-n="${i}">`).join("");
  const close = "</div>".repeat(DEPTH);
  const leaves = Array.from({ length: LEAVES }, (_, i) => `<span data-leaf="${i}">${i} </span>`).join("");
  const page = shapesPage(`<!DOCTYPE html><html><body style="margin:0; background:#ffffff">${open}${leaves}${close}</body></html>`);

  test("with 100 observed elements under one 30-deep transparent chain, each chain node's ::before / ::after is read at least once and at most twice per observation call — never once per element", async () => {
    // NOTE the count is of pseudo-element reads on the SHARED ancestors only. The existing clipping and transform
    // walks read every ancestor's own style once per element (uncached, by design), so a total getComputedStyle
    // count would grow with elements × depth on master already; the new walk's ::before/::after reads are what
    // plan-0648 KTD4's per-node record must bound. Every chain node is transparent, so every walk passes all 30.
    const p = page();
    await p.evaluate(() => {
      const original = window.getComputedStyle.bind(window);
      const reads: Record<string, number> = {};
      (window as unknown as { __pseudoReads: Record<string, number> }).__pseudoReads = reads;
      (window as unknown as { __restore: () => void }).__restore = () => { window.getComputedStyle = original; };
      window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
        const n = el instanceof Element ? el.getAttribute("data-n") : null;
        if (n !== null && typeof pseudo === "string" && pseudo !== "") {
          const key = `${n}|${pseudo.replace(/^:+/, "")}`;
          reads[key] = (reads[key] ?? 0) + 1;
        }
        return original(el, pseudo);
      }) as typeof window.getComputedStyle;
    });
    let reads: Record<string, number> = {};
    try {
      const handles = await p.$$("[data-leaf]");
      expect(handles).toHaveLength(LEAVES);
      await p.evaluate(observeInPage as unknown as (a: unknown) => PageObservation, { subjects: [{ semantic_id: "leaves", elements: handles }], scope: null });
      reads = await p.evaluate(() => (window as unknown as { __pseudoReads: Record<string, number> }).__pseudoReads);
    } finally {
      await p.evaluate(() => (window as unknown as { __restore: () => void }).__restore());
    }
    const perNode = Array.from({ length: DEPTH }, (_, n) => ["before", "after"].map((ps) => reads[`${n}|${ps}`] ?? 0)).flat();
    expect(Math.min(...perNode)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...perNode)).toBeLessThanOrEqual(2);
  });
});

describe("the new facts ride in the one observation call of a capture (ADR-0092:D2 / ADR-0094:D45)", () => {
  const page = shapesPage(`<!DOCTYPE html><html><body style="margin:0">
    <div style="background:#ffffff"><div data-subject="one-call" style="width:120px; height:24px; padding:4px; overflow-y:auto; user-select:none; color:#1a1a1a">one call</div></div>
  </body></html>`);

  test("collectSnapshot evaluates observeInPage once, no other evaluated function reads the new facts, and the snapshot carries every new record", async () => {
    const p = page();
    const others: string[] = [];
    let observeCalls = 0;
    const original = p.evaluate.bind(p);
    (p as unknown as { evaluate: (...a: unknown[]) => unknown }).evaluate = (...args: unknown[]) => {
      if (args[0] === observeInPage) observeCalls++;
      else others.push(String(args[0]));
      return (original as unknown as (...a: unknown[]) => unknown)(...args);
    };
    let snap: Snapshot;
    try {
      snap = await collectHooks(p, ["one-call"]);
    } finally {
      (p as unknown as { evaluate: unknown }).evaluate = original;
    }
    expect(observeCalls).toBe(1);
    expect(others.filter((src) => /elementsFromPoint|userSelect|user-select|textOverflow|text-overflow|animationName|animation-name|whiteSpace|white-space/.test(src))).toEqual([]);
    const el = snap.subjects[0]?.elements[0] as unknown as Recorded;
    expect({ user_select: el.user_select !== undefined, y: typeof el.overflow_y_excess_px, boxes: el.boxes?.kind, contrast: el.contrast?.kind, raw: typeof el.computed_style["text_overflow"] }).toEqual({
      user_select: true,
      y: "number",
      boxes: SR.boxKind.measured,
      contrast: SR.contrastKind.walked,
      raw: "string",
    });
  });
});

// ------------------------------------------------------------------ the backdrop walk (ADR-0094:D50 / ADR-0094:D51)
// NOTE html and body paint nothing (the default canvas is not one known color, D51), so each shape's backdrop is its
// own wrapper. The shapes the sample must see come first, so their centers lie inside the 800×900 viewport; the two
// off-screen shapes come last, 3000px down.
const WALK_PAGE = `<!DOCTYPE html><html><body style="margin:0">
  <style>
    .pb::before { content: ""; position: absolute; inset: 0; background: #000000; }
    .pn::before { content: none; background: #000000; }
    .pa::after { content: ""; background: #000000; }
  </style>
  <div style="position:relative; background:#ffffff; height:24px"><div style="position:absolute; inset:0; background:#000000"></div><span data-subject="ct-foreign" style="position:relative; color:#ffffff">foreign</span></div>
  <div style="position:relative; background:#ffffff; height:24px"><div style="position:absolute; inset:0"></div><span data-subject="ct-foreign-clear" style="position:relative; color:#111111">clear</span></div>
  <div style="position:relative; background:#ffffff; height:24px"><div style="position:absolute; top:0; left:0"><span data-subject="ct-pos-onscreen" style="color:#111111">onscreen</span></div></div>
  <div style="background:#ffffff"><div id="ct-host"></div></div>
  <button data-subject="ct-button-self" style="background:#1d4ed8; color:#ffffff; border:0">Go</button>
  <button style="background:#1d4ed8; border:0"><span data-subject="ct-button-label" style="color:#ffffff">Go</span></button>
  <div style="background:#000000"><div style="background:#ffffff"><div style="background:rgba(255, 0, 0, 0.5)"><div style="background:transparent"><div style="background:rgba(0, 0, 255, 0.25)"><span data-subject="ct-stack">stack</span></div></div></div></div></div>
  <div style="background:#ffffff"><div style="display:contents; background:#ff0000"><span data-subject="ct-contents">contents</span></div></div>
  <div style="background:#ffffff"><div style="visibility:hidden; background:#ff0000"><span data-subject="ct-vis" style="visibility:visible">vis</span></div></div>
  <div style="background:#ffffff"><span data-subject="ct-solid" style="color:#1a1a1a">solid</span></div>
  <div style="background-color:#ffffff; background-image:linear-gradient(#ffffff, #eeeeee)"><span data-subject="ct-gradient" style="color:#1a1a1a">gradient</span></div>
  <div style="background:#ffffff"><div style="background-image:linear-gradient(#ffffff, #eeeeee)"><span data-subject="ct-gradient-passed">gradient passed</span></div></div>
  <div style="background-color:#ffffff; background-image:url(data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==)"><span data-subject="ct-image">image</span></div>
  <div style="background:#ffffff; position:relative"><div class="pb"><span data-subject="ct-pseudo-layer" style="position:relative">pseudo layer</span></div></div>
  <div style="background:#ffffff"><span data-subject="ct-pseudo-self" class="pa">pseudo self</span></div>
  <div style="background:#ffffff"><div class="pn"><span data-subject="ct-pseudo-none">pseudo none</span></div></div>
  <div style="background:rgba(255, 255, 255, 0.5)"><span data-subject="ct-no-opaque">no opaque</span></div>
  <div style="background:#ffffff"><div data-subject="ct-opacity-self" style="opacity:0.5">opacity self</div></div>
  <div style="opacity:0.5"><div style="background:#ffffff"><span data-subject="ct-opacity-above">opacity above</span></div></div>
  <div style="opacity:1"><div style="background:#ffffff"><span data-subject="ct-opacity-one">opacity one</span></div></div>
  <div style="filter:grayscale(1)"><div style="background:#ffffff"><span data-subject="ct-filter">filter</span></div></div>
  <div style="background:#ffffff"><div data-subject="ct-backdrop-filter" style="backdrop-filter:blur(2px)">backdrop filter</div></div>
  <div style="background:#ffffff"><div style="mix-blend-mode:multiply"><span data-subject="ct-blend">blend</span></div></div>
  <div style="background:#ffffff"><div style="background-color:#000000; background-clip:text; -webkit-background-clip:text"><span data-subject="ct-bgclip">bg clip</span></div></div>
  <div style="background:#ffffff"><span data-subject="ct-textfill" style="color:#000000; -webkit-text-fill-color:#ff0000">text fill</span></div>
  <div style="background:#ffffff"><span data-subject="ct-textfill-same" style="color:#000000; -webkit-text-fill-color:#000000">text fill same</span></div>
  <div style="background:#ffffff"><svg width="100" height="24"><text data-subject="ct-svg-text" x="0" y="16">svg</text></svg></div>
  <div style="background:#ffffff"><span data-subject="ct-display-none" style="display:none">none</span></div>
  <div style="background:#ffffff"><span data-subject="ct-hidden" style="visibility:hidden">hidden</span></div>
  <div style="background:#ffffff"><div data-subject="ct-zero" style="width:0; height:0; overflow:hidden">zero</div></div>
  <div style="background:#ffffff"><div style="background-color:color-mix(in srgb, #ffffff 50%, #eeeeee)"><span data-subject="ct-colormix-bg">color-mix bg</span></div></div>
  <div style="background:#ffffff"><span data-subject="ct-colormix-fg" style="color:color-mix(in srgb, #000000 50%, #333333)">color-mix fg</span></div>
  <div style="background:#ffffff; position:relative; height:24px"><div style="position:absolute; top:3000px"><span data-subject="ct-off-positioned">off positioned</span></div></div>
  <div style="height:3000px"></div>
  <div style="background:#ffffff"><span data-subject="ct-off-plain">off plain</span></div>
</body></html>`;
const WALK_IDS = [...WALK_PAGE.matchAll(/data-subject="([^"]+)"/g)].map((m) => m[1] ?? "");
const WHITE = "rgb(255, 255, 255)";

describe("the backdrop walk — layers, skips, stop (ADR-0094:D50)", () => {
  const page = shapesPage(WALK_PAGE);
  const observeWalk = async () => {
    const inner = await page().evaluateHandle(() => {
      const host = document.getElementById("ct-host")!;
      const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
      if (root.childElementCount === 0) root.innerHTML = '<div><span class="inner" style="color:#111111">shadow</span></div>';
      return root.querySelector(".inner")!;
    });
    return observeHooks(page(), WALK_IDS, { "ct-shadow": inner.asElement() as ElementHandle });
  };

  test("an element's own background is the first layer: the filled button records its own fill, and its label records the button's fill", async () => {
    const r = await observeWalk();
    expect(r["ct-button-self"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: WHITE, layers: ["rgb(29, 78, 216)"], sample: SR.contrastSample.ran });
    expect(r["ct-button-label"]?.contrast?.layers).toEqual(["rgb(29, 78, 216)"]);
  });

  test("transparent layers are passed, translucent ones kept in order, the first opaque one is recorded last and nothing above it", async () => {
    const r = await observeWalk();
    expect(r["ct-stack"]?.contrast).toMatchObject({ kind: SR.contrastKind.walked, layers: ["rgba(0, 0, 255, 0.25)", "rgba(255, 0, 0, 0.5)", WHITE] });
  });

  test("a layer that paints no box — display: contents, visibility other than visible — is skipped", async () => {
    const r = await observeWalk();
    expect(r["ct-contents"]?.contrast).toMatchObject({ kind: SR.contrastKind.walked, layers: [WHITE] });
    expect(r["ct-vis"]?.contrast).toMatchObject({ kind: SR.contrastKind.walked, layers: [WHITE] });
  });

  test("text inside an open shadow root walks to its host and beyond, and the sample runs in that root (document.elementsFromPoint would see only the host)", async () => {
    const r = await observeWalk();
    expect(r["ct-shadow"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: "rgb(17, 17, 17)", layers: [WHITE], sample: SR.contrastSample.ran });
  });

  test("the record holds the browser's raw strings only, never a ratio: foreground is the computed color, the layers are background-color strings", async () => {
    const r = await observeWalk();
    for (const id of ["ct-solid", "ct-stack", "ct-button-self", "ct-colormix-fg"]) {
      const rec = r[id]?.contrast;
      expect({ id, keys: Object.keys(rec ?? {}).sort() }).toEqual({ id, keys: ["foreground", "kind", "layers", "sample"] });
      const truth = await truthOf(page(), id, ["color"]);
      expect({ id, foreground: rec?.foreground }).toEqual({ id, foreground: truth["color"] });
      expect({ id, strings: (rec?.layers ?? []).every((l) => typeof l === "string" && l.length > 0) }).toEqual({ id, strings: true });
    }
  });

  test("a color the normalizer will refuse is recorded raw and stops the walk: a color-mix() layer is the last layer, a color-mix() foreground is kept as written", async () => {
    const r = await observeWalk();
    expect(r["ct-colormix-bg"]?.contrast?.kind).toBe(SR.contrastKind.walked);
    expect((r["ct-colormix-bg"]?.contrast?.layers ?? []).at(-1) ?? "").toMatch(/^color\(srgb /);
    expect(r["ct-colormix-fg"]?.contrast?.foreground ?? "").toMatch(/^color\(srgb /);
  });
});

describe("the backdrop walk — each refusal fires for its own shape and only for it (ADR-0094:D51)", () => {
  const page = shapesPage(WALK_PAGE);
  const C = SR.contrastRefusal;
  const REFUSED: [string, string][] = [
    ["ct-gradient", C.backgroundImage],
    ["ct-gradient-passed", C.backgroundImage],
    ["ct-image", C.backgroundImage],
    ["ct-pseudo-layer", C.paintingPseudoElement],
    ["ct-pseudo-self", C.paintingPseudoElement],
    ["ct-no-opaque", C.noOpaqueLayer],
    ["ct-opacity-self", C.compositing],
    ["ct-opacity-above", C.compositing],
    ["ct-filter", C.compositing],
    ["ct-backdrop-filter", C.compositing],
    ["ct-blend", C.compositing],
    ["ct-bgclip", C.textClipOrFill],
    ["ct-textfill", C.textClipOrFill],
    ["ct-svg-text", C.svgElement],
    ["ct-display-none", C.notPainted],
    ["ct-hidden", C.notPainted],
    ["ct-zero", C.notPainted],
    ["ct-foreign", C.foreignPainter],
    ["ct-off-positioned", C.positionedUnsampled],
  ];

  for (const [id, reason] of REFUSED) {
    test(`${id} refuses as ${reason}, never a walked record`, async () => {
      const r = await observeHooks(page(), [id]);
      expect({ id, kind: r[id]?.contrast?.kind, reason: r[id]?.contrast?.reason, layers: r[id]?.contrast?.layers }).toEqual({ id, kind: SR.contrastKind.refused, reason, layers: undefined });
    });
  }

  test("negative controls: each refusal's twin without its trigger is walked — a solid wrapper, a pseudo-element with content: none, opacity 1, a text fill equal to the color", async () => {
    const ids = ["ct-solid", "ct-pseudo-none", "ct-opacity-one", "ct-textfill-same"];
    const r = await observeHooks(page(), ids);
    for (const id of ids) expect({ id, kind: r[id]?.contrast?.kind, layers: r[id]?.contrast?.layers }).toEqual({ id, kind: SR.contrastKind.walked, layers: [WHITE] });
  });

  test("the same shapes observed twice record the same reasons (the order the conditions are checked in is fixed)", async () => {
    const ids = REFUSED.map(([id]) => id);
    const first = await observeHooks(page(), ids);
    const second = await observeHooks(page(), ids);
    expect(ids.map((id) => first[id]?.contrast?.reason)).toEqual(REFUSED.map(([, reason]) => reason));
    expect(ids.map((id) => second[id]?.contrast)).toEqual(ids.map((id) => first[id]?.contrast));
  });
});

describe("the backdrop sample (ADR-0094:D51)", () => {
  const page = shapesPage(WALK_PAGE);

  test("a positioned sibling that paints a background behind the element's center refuses as a foreign painter; the same sibling painting nothing leaves the record walked, with the sample run", async () => {
    const r = await observeHooks(page(), ["ct-foreign", "ct-foreign-clear"]);
    expect(r["ct-foreign"]?.contrast).toMatchObject({ kind: SR.contrastKind.refused, reason: SR.contrastRefusal.foreignPainter });
    expect(r["ct-foreign-clear"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: "rgb(17, 17, 17)", layers: [WHITE], sample: SR.contrastSample.ran });
  });

  test("a passed absolutely positioned layer needs the sample: off-screen it refuses as positioned-unsampled, on screen it is walked with the sample run", async () => {
    const r = await observeHooks(page(), ["ct-off-positioned", "ct-pos-onscreen"]);
    expect(r["ct-off-positioned"]?.contrast).toMatchObject({ kind: SR.contrastKind.refused, reason: SR.contrastRefusal.positionedUnsampled });
    expect(r["ct-pos-onscreen"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: "rgb(17, 17, 17)", layers: [WHITE], sample: SR.contrastSample.ran });
  });

  test("negative control: an off-screen element with no positioned layer is walked, the record saying the sample did not run", async () => {
    const r = await observeHooks(page(), ["ct-off-plain"]);
    expect(r["ct-off-plain"]?.contrast).toMatchObject({ kind: SR.contrastKind.walked, layers: [WHITE], sample: SR.contrastSample.notRun });
  });
});

describe("the backdrop through the core — a number only behind one known solid color (ADR-0094:D50 / ADR-0094:D51 / ADR-0094:D20)", () => {
  const page = shapesPage(WALK_PAGE);
  const IDS = ["ct-solid", "ct-stack", "ct-gradient", "ct-zero", "ct-colormix-bg", "ct-colormix-fg", "ct-opacity-above", "ct-no-opaque"];

  test("the faithful pair passes its floor with the WCAG ratio of #1a1a1a on white (17.40); the snapshot decodes", async () => {
    const snap = await collectHooks(page(), IDS);
    expect(decodeSnapshot(JSON.parse(JSON.stringify(snap))).ok).toBe(true);
    const out = evaluateNumericRange(floorOn("ct-solid"), snap);
    expect(out.kind).toBe(OutcomeKind.Satisfied);
    const ratio = out.kind === OutcomeKind.Satisfied ? (out.observed as Record<string, unknown>)["contrast_ratio"] : undefined;
    expect(ratio as number).toBeCloseTo(17.404, 2);
  });

  test("over a gradient, a zero-size box, a color-mix() backdrop or foreground, an opacity ancestor, or a translucent stack that reaches no opaque layer, the row is capability-unsupported — never a number", async () => {
    const snap = await collectHooks(page(), IDS);
    const named: [string, string][] = [
      ["ct-gradient", SR.contrastRefusal.backgroundImage],
      ["ct-zero", SR.contrastRefusal.notPainted],
      ["ct-colormix-bg", "color(srgb"],
      ["ct-colormix-fg", "color(srgb"],
      ["ct-opacity-above", SR.contrastRefusal.compositing],
      ["ct-no-opaque", SR.contrastRefusal.noOpaqueLayer],
    ];
    for (const [id, name] of named) {
      const out = evaluateNumericRange(floorOn(id), snap);
      expect({ id, kind: out.kind, reason: out.kind === OutcomeKind.Unavailable ? out.reason : undefined, names: detailOf(out).includes(name) }).toEqual({ id, kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, names: true });
    }
    expect(evaluateNumericRange(floorOn("ct-stack"), snap).kind).not.toBe(OutcomeKind.Unavailable);
  });
});

// ---------------------------------------- the backdrop sample, PR #1124 review findings i-giwu and i-gvvo (SIS-1815)
// proves ADR-0094:D41 (behind anything other than one solid color a contrast row is unverified, never a number) /
//        ADR-0094:D50 (the walk starts at the element's own background and stops at the first opaque one) /
//        ADR-0094:D51 (an element listed below the subject and above the opaque layer that is not a layer of the walk,
//        and whose own background paints, makes the row unverified; that list is sufficient, ADR-0094:D41 is the rule)
// i-giwu: the sample passed a foreign element unless its background color, its background image or a ::before/::after
// painted, so an <img>, a canvas, an inline svg, a native control, a border, an inset shadow or a box's own text behind
// transparent black text in a white wrapper left the record walked with the white layer, and the row read 21.
// i-gvvo: a subject that is its own stop (a filled button) had everything below it in the stack scanned, so a
// positioned sibling its own fill covers refused a valid contrast.
// Plausible violators: a sample that reads only background-color, background-image and the pseudo-elements (i-giwu);
// refusing every non-walk entry in the stack (the clear twin refuses); refusing replaced elements only (the border,
// shadow and text shapes stay walked); scanning below the subject when the subject is its own stop (i-gvvo); skipping
// the sample whenever the subject paints any background (the translucent twin is walked); recording the self-stop as
// `not-run` (the sample ran and found nothing above the stop).
// NOTE every shape is one 400×40 wrapper whose subject (an 80×20 inline-block, 10px down, positioned so it paints above
// its earlier sibling) sits over an absolutely positioned element that covers the subject's border-box center, all
// inside the 800×900 viewport so the sample runs. html and body paint nothing (the default canvas is not one known
// color). The sample (elementsFromPoint) lists only elements whose box holds the point, so an outer box-shadow cast from
// a box elsewhere is outside what it can see; the shadow shape is an inset shadow, painted inside its caster's own box.
const COVER = "position:absolute; left:0; top:0; width:400px; height:40px";
const OVER = "position:relative; display:inline-block; width:80px; height:20px; margin-top:10px";
const BLACK_IMAGE = "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='40'%3E%3Crect width='400' height='40'/%3E%3C/svg%3E";
/** A white wrapper: the foreign element first (painted below), then a transparent subject with black ink above it. */
const overWhite = (id: string, foreign: string) =>
  `<div style="position:relative; background:#ffffff; width:400px; height:40px">${foreign}<span data-subject="${id}" style="${OVER}; color:#000000">${id}</span></div>`;
// NOTE each foreign element paints over the subject's box through something other than its own background, so none of
// them is caught by a check of background-color, background-image or the pseudo-elements (the guard test pins that).
// The checkbox sits centered under the subject's center because Chromium draws a stretched checkbox as a square in the
// middle of its box; at 40×40 its blue fill and white check lie behind the subject's text.
const FOREIGN_PAINTERS: [id: string, what: string, markup: string][] = [
  ["ct-fp-img", "an <img> from a data: URL", `<img data-foreign="ct-fp-img" alt="" style="${COVER}" src="${BLACK_IMAGE}">`],
  ["ct-fp-canvas", "a painted <canvas>", `<canvas data-foreign="ct-fp-canvas" width="400" height="40" style="${COVER}"></canvas>`],
  ["ct-fp-svg", "an inline <svg> drawing a rect", `<svg data-foreign="ct-fp-svg" width="400" height="40" style="${COVER}"><rect width="400" height="40" fill="#000000"/></svg>`],
  ["ct-fp-control", "a native checkbox (appearance auto, transparent background-color)", `<input data-foreign="ct-fp-control" type="checkbox" checked style="position:absolute; left:20px; top:0; width:40px; height:40px; margin:0">`],
  ["ct-fp-border", "a box painting only a border whose area covers the center", `<div data-foreign="ct-fp-border" style="${COVER}; box-sizing:border-box; border-left:400px solid #000000"></div>`],
  ["ct-fp-shadow", "a box painting only an inset box-shadow over the center", `<div data-foreign="ct-fp-shadow" style="${COVER}; box-shadow:inset 0 0 0 40px #000000"></div>`],
  ["ct-fp-text", "a box whose own text sits under the center", `<div data-foreign="ct-fp-text" style="${COVER}; overflow:hidden; color:#ff0000; font-size:40px; line-height:40px; white-space:nowrap">MMMMMMMMMMMMMMMMMMMM</div>`],
];
const FOREIGN_IDS = FOREIGN_PAINTERS.map(([id]) => id);
/** The i-gvvo shapes: a red sibling covering the subject's center, beneath a subject whose own fill varies. */
const redSibling = (id: string) => `<div data-foreign="${id}" style="${COVER}; background:#ff0000"></div>`;
const filledOver = (id: string, fill: string, ink: string) =>
  `<div style="position:relative; background:#ffffff; width:400px; height:40px">${redSibling(id)}<button data-subject="${id}" style="${OVER}; padding:0; border:0; background:${fill}; color:${ink}">Go</button></div>`;
const SAMPLE_PAGE = `<!DOCTYPE html><html><body style="margin:0">
  ${FOREIGN_PAINTERS.map(([id, , markup]) => overWhite(id, markup)).join("\n  ")}
  ${overWhite("ct-fp-clear", `<div data-foreign="ct-fp-clear" style="${COVER}"></div>`)}
  ${overWhite("ct-fp-background", `<div data-foreign="ct-fp-background" style="${COVER}; background:#000000"></div>`)}
  ${filledOver("ct-self-fill", "#1d4ed8", "#ffffff")}
  ${filledOver("ct-self-clear", "transparent", "#000000")}
  ${filledOver("ct-self-translucent", "rgba(29, 78, 216, 0.5)", "#ffffff")}
  <div style="position:relative; background:#000000; width:400px; height:40px">${redSibling("ct-stop-ancestor")}<div style="${OVER}; background:#ffffff"><span data-subject="ct-stop-ancestor" style="color:#000000">Go</span></div></div>
  <script>document.querySelector('[data-foreign="ct-fp-canvas"]').getContext("2d").fillRect(0, 0, 400, 40);</script>
</body></html>`;

/** Each subject's and its foreign element's places in the paint stack at the subject's border-box center, and the
 *  foreign element's own background paint, read from the browser in a separate evaluate (fixture guards only). */
const stackAt = (p: Page, ids: readonly string[]) =>
  p.evaluate((list: string[]) => Object.fromEntries(list.map((id) => {
    const subject = document.querySelector(`[data-subject="${id}"]`)!;
    const foreign = document.querySelector(`[data-foreign="${id}"]`)!;
    const r = subject.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const stack = document.elementsFromPoint(cx, cy);
    const own = getComputedStyle(foreign);
    return [id, {
      in_viewport: cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight,
      subject_index: stack.indexOf(subject),
      foreign_index: stack.findIndex((e) => foreign.contains(e)),
      own_background: [own.backgroundColor, own.backgroundImage, getComputedStyle(foreign, "::before").content, getComputedStyle(foreign, "::after").content],
    }];
  })), [...ids]);
const NO_OWN_BACKGROUND = ["rgba(0, 0, 0, 0)", "none", "none", "none"];
const ratioOf = (out: { kind: OutcomeKind }) => (out.kind === OutcomeKind.Satisfied ? ((out as { observed?: Record<string, unknown> }).observed ?? {})["contrast_ratio"] : undefined);

describe("the backdrop sample — every painter above the opaque layer, and only there (ADR-0094:D41 / ADR-0094:D50 / ADR-0094:D51)", () => {
  const page = shapesPage(SAMPLE_PAGE);

  describe("a foreign element that paints through anything but its background (ADR-0094:D41, ADR-0094:D51; review i-giwu)", () => {
    test("fixture guard: each foreign element is listed directly below its on-screen subject at the subject's center, and paints nothing through its own background-color, background-image, ::before or ::after; the canvas is painted", async () => {
      const at = await stackAt(page(), [...FOREIGN_IDS, "ct-fp-clear"]);
      for (const id of [...FOREIGN_IDS, "ct-fp-clear"]) {
        expect({ id, ...at[id] }).toEqual({ id, in_viewport: true, subject_index: 0, foreign_index: 1, own_background: NO_OWN_BACKGROUND });
      }
      const pixel = await page().evaluate(() => Array.from((document.querySelector('[data-foreign="ct-fp-canvas"]') as HTMLCanvasElement).getContext("2d")!.getImageData(40, 20, 1, 1).data));
      expect(pixel).toEqual([0, 0, 0, 255]);
    });

    for (const [id, what] of FOREIGN_PAINTERS) {
      test(`${id}: ${what} behind transparent black text in a white wrapper refuses as foreign-painter, never walked with the white layer (ADR-0094:D41, ADR-0094:D51)`, async () => {
        const r = await observeHooks(page(), [id]);
        expect({ id, kind: r[id]?.contrast?.kind, reason: r[id]?.contrast?.reason, layers: r[id]?.contrast?.layers }).toEqual({ id, kind: SR.contrastKind.refused, reason: SR.contrastRefusal.foreignPainter, layers: undefined });
      });
    }

    test("preservation: the same geometry with an empty, borderless, transparent positioned element is walked with the white layer and the sample run, and a background-painting one is still foreign-painter (ADR-0094:D50, ADR-0094:D51)", async () => {
      const r = await observeHooks(page(), ["ct-fp-clear", "ct-fp-background"]);
      expect(r["ct-fp-clear"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: "rgb(0, 0, 0)", layers: [WHITE], sample: SR.contrastSample.ran });
      expect(r["ct-fp-background"]?.contrast).toMatchObject({ kind: SR.contrastKind.refused, reason: SR.contrastRefusal.foreignPainter });
    });

    test("through the core: each foreign painter's row is capability-unsupported naming foreign-painter, so black text over it never reads 21, while the clear twin passes its floor at 21 (ADR-0094:D41)", async () => {
      const snap = await collectHooks(page(), [...FOREIGN_IDS, "ct-fp-clear"]);
      for (const id of FOREIGN_IDS) {
        const out = evaluateNumericRange(floorOn(id), snap);
        expect({ id, kind: out.kind, reason: out.kind === OutcomeKind.Unavailable ? out.reason : undefined, names: detailOf(out).includes(SR.contrastRefusal.foreignPainter), ratio: ratioOf(out) }).toEqual({ id, kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, names: true, ratio: undefined });
      }
      const clear = evaluateNumericRange(floorOn("ct-fp-clear"), snap);
      expect(clear.kind).toBe(OutcomeKind.Satisfied);
      expect(ratioOf(clear) as number).toBeCloseTo(21, 5);
    });
  });

  describe("a subject that is its own stop (ADR-0094:D50, ADR-0094:D51; review i-gvvo)", () => {
    test("fixture guard: the positioned red sibling is listed directly below each button at its center, and two below the stop-ancestor's text (the white ancestor between them)", async () => {
      const at = await stackAt(page(), ["ct-self-fill", "ct-self-clear", "ct-self-translucent", "ct-stop-ancestor"]);
      for (const id of ["ct-self-fill", "ct-self-clear", "ct-self-translucent"]) {
        expect({ id, in_viewport: at[id]?.in_viewport, subject_index: at[id]?.subject_index, foreign_index: at[id]?.foreign_index }).toEqual({ id, in_viewport: true, subject_index: 0, foreign_index: 1 });
      }
      expect({ in_viewport: at["ct-stop-ancestor"]?.in_viewport, subject_index: at["ct-stop-ancestor"]?.subject_index, foreign_index: at["ct-stop-ancestor"]?.foreign_index }).toEqual({ in_viewport: true, subject_index: 0, foreign_index: 2 });
    });

    test("a filled button over a positioned red sibling its own fill covers is walked, its layers exactly its own fill, the sample run (ADR-0094:D50, ADR-0094:D51)", async () => {
      const r = await observeHooks(page(), ["ct-self-fill"]);
      expect(r["ct-self-fill"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: WHITE, layers: ["rgb(29, 78, 216)"], sample: SR.contrastSample.ran });
    });

    test("preservation: the same button with a transparent or a translucent fill over the same sibling is foreign-painter (the sibling lies above the white wrapper, the stop) (ADR-0094:D51)", async () => {
      const r = await observeHooks(page(), ["ct-self-clear", "ct-self-translucent"]);
      for (const id of ["ct-self-clear", "ct-self-translucent"]) {
        expect({ id, kind: r[id]?.contrast?.kind, reason: r[id]?.contrast?.reason }).toEqual({ id, kind: SR.contrastKind.refused, reason: SR.contrastRefusal.foreignPainter });
      }
    });

    test("preservation: an opaque walked ancestor is the stop, so a red sibling beneath it is no foreign painter — walked, the ancestor's white the one layer, the sample run (ADR-0094:D50, ADR-0094:D51)", async () => {
      const r = await observeHooks(page(), ["ct-stop-ancestor"]);
      expect(r["ct-stop-ancestor"]?.contrast).toEqual({ kind: SR.contrastKind.walked, foreground: "rgb(0, 0, 0)", layers: [WHITE], sample: SR.contrastSample.ran });
    });

    test("through the core: the filled button's row passes its floor at the WCAG ratio of white on #1d4ed8 (6.70), while its transparent twin is capability-unsupported naming foreign-painter (ADR-0094:D50)", async () => {
      const snap = await collectHooks(page(), ["ct-self-fill", "ct-self-clear"]);
      const filled = evaluateNumericRange(floorOn("ct-self-fill"), snap);
      expect(filled.kind).toBe(OutcomeKind.Satisfied);
      expect(ratioOf(filled) as number).toBeCloseTo(6.702, 2);
      const clear = evaluateNumericRange(floorOn("ct-self-clear"), snap);
      expect({ kind: clear.kind, reason: clear.kind === OutcomeKind.Unavailable ? clear.reason : undefined, names: detailOf(clear).includes(SR.contrastRefusal.foreignPainter) }).toEqual({ kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, names: true });
    });
  });
});

// ------------------------------------------- the backdrop sample, PR #1124 review finding i-lfl2 (SIS-1815, recurrence)
// proves ADR-0094:D41 (behind anything other than one solid color a contrast row is unverified, never a number) /
//        ADR-0094:D50 (the walk starts at the element's own background and stops at the first opaque one) /
//        ADR-0094:D51 (a foreign entry whose own background paints, or the element or a walk layer with a ::before or
//        ::after that renders and paints a background, makes the row unverified; that list is sufficient, ADR-0094:D41
//        is the rule)
// The ruling (polecat-issue-1 › Resolution, option (a), a recorded default): one paint predicate — a background color, a
// background image, a border, a box shadow, an outline, text, image content — applied to a foreign element and to each
// of its rendering ::before/::after; the recurrence brief's addition applies the same predicate to each walk layer's
// rendering ::before/::after (the subject, a transparent ancestor, the opaque stop). A pseudo-element renders when its
// computed content is not none or normal and its display is not none.
// i-lfl2: a foreign sibling's `::before { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 40px black }`
// left the record walked with the white wrapper, and black text over it read 21.
// Plausible violators: the cycle-1 predicates (a foreign element's own channels, any pseudo-element's background only);
// the predicate applied to ::before only; a pseudo-element predicate with no render gate, or one gated on content only or
// on display only (the non-rendering controls refuse); refusing every rendering pseudo-element (the empty controls
// refuse); the predicate applied to foreign entries but not to the walk's own layers.
// NOTE every row is a 400×40 white wrapper (the opaque stop) holding an 80×20 subject, 10px down, with black ink and the
// text "Go", so a subject's own text never overflows into another row's center. Every row lies inside the 800×900
// viewport, so the sample runs. Pseudo-elements are styled by class (a style attribute cannot reach them), and each class
// paints through one channel, which the channel guards pin. The paint guards switch a painter off on a second page
// holding the same shapes, so the observed page is never mutated.
type Channel = "background_color" | "background_image" | "border" | "box_shadow" | "outline" | "text" | "image";
type Pseudo = "before" | "after";
type PaintReading = { renders: boolean; channels: string[] };
type PaintCase = { id: string; pseudo: Pseudo; channel: Channel; cls: string };
const PSEUDOS: readonly Pseudo[] = ["before", "after"];
// NOTE each declaration paints through its one channel over a 400×40 containing block (a foreign sibling or a walk
// layer), across the subject's 80×20 box at (0, 10). The outline is drawn inward (a negative offset) from a box whose left
// edge is 30px in, so its 15px left band holds the subject's center (40, 20) and its inner rect stays non-empty. The
// content image is BLACK_IMAGE's 400×40 rect at its intrinsic size; the content text is a run of red M's 40px tall.
const PSEUDO_PAINT: readonly [Channel, string][] = [
  ["background_color", `content:""; position:absolute; inset:0; background-color:#000000`],
  ["background_image", `content:""; position:absolute; inset:0; background-image:linear-gradient(#000000, #000000)`],
  ["border", `content:""; position:absolute; inset:0; border-left:400px solid #000000`],
  ["box_shadow", `content:""; position:absolute; inset:0; box-shadow:inset 0 0 0 40px #000000`],
  ["outline", `content:""; position:absolute; left:30px; top:0; right:0; bottom:0; outline:15px solid #000000; outline-offset:-15px`],
  ["text", `content:"MMMMMMMMMM"; position:absolute; inset:0; overflow:hidden; color:#ff0000; font-size:40px; line-height:40px; white-space:nowrap`],
  ["image", `content:url("${BLACK_IMAGE}"); position:absolute; inset:0`],
];
// NOTE on the subject itself the containing block is the subject's own 80×20 box, so these shapes are sized to it, and
// each sits at z-index -1 inside the subject's stacking context (the subject has z-index 1): above the white wrapper,
// beneath the subject's text.
const SELF_PAINT: readonly [Channel, string][] = [
  ["border", `content:""; position:absolute; inset:0; z-index:-1; border-left:80px solid #000000`],
  ["box_shadow", `content:""; position:absolute; inset:0; z-index:-1; box-shadow:inset 0 0 0 20px #000000`],
  ["outline", `content:""; position:absolute; inset:0; z-index:-1; outline:6px solid #000000; outline-offset:-6px`],
  ["text", `content:"MMMMMMMMMM"; position:absolute; inset:0; z-index:-1; overflow:hidden; color:#ff0000; font-size:20px; line-height:20px; white-space:nowrap`],
  ["image", `content:url("${BLACK_IMAGE}"); position:absolute; inset:0; z-index:-1; overflow:hidden`],
];
/** The channels the cycle-1 code never read on a pseudo-element; ct-pseudo-layer and ct-pseudo-self hold a walk layer's background ones. */
const isNewChannel = ([channel]: readonly [Channel, string]) => channel !== "background_color" && channel !== "background_image";
// NOTE the non-rendering controls would paint through the old channel (a background) and the trigger's (a box shadow),
// so a gate missing from either predicate refuses them.
const WOULD_PAINT_DECL = "background-color:#000000; box-shadow:inset 0 0 0 40px #000000";
const PSEUDO_STYLE = `<style>
    ${PSEUDOS.flatMap((ps) => PSEUDO_PAINT.map(([c, d]) => `.pp-${ps}-${c}::${ps} { ${d}; }`)).join("\n    ")}
    ${PSEUDOS.flatMap((ps) => SELF_PAINT.map(([c, d]) => `.pp-self-${ps}-${c}::${ps} { ${d}; }`)).join("\n    ")}
    .pp-content-none::before, .pp-content-none::after { content: none; position: absolute; inset: 0; ${WOULD_PAINT_DECL}; }
    .pp-display-none::before, .pp-display-none::after { content: ""; display: none; position: absolute; inset: 0; ${WOULD_PAINT_DECL}; }
    .pp-empty::before, .pp-empty::after { content: ""; position: absolute; inset: 0; }
    .pp-off::before, .pp-off::after { content: none !important; }
  </style>`;

/** The paint channels an element and each of its pseudo-elements carry, and whether each pseudo-element renders, read from
 *  the browser's computed style in a separate evaluate (fixture guards only: the oracle is the ruling's channel list). */
const paintOf = (p: Page, sel: string) =>
  p.evaluate((s: string) => {
    const el = document.querySelector(s)!;
    const clear = (c: string) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
    const read = (pseudo: "::before" | "::after" | null) => {
      const cs = getComputedStyle(el, pseudo);
      const content = cs.content;
      const channels: string[] = [];
      if (!clear(cs.backgroundColor)) channels.push("background_color");
      if (cs.backgroundImage !== "none") channels.push("background_image");
      const sides = ["top", "right", "bottom", "left"];
      if (sides.some((side) => parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0 && !["none", "hidden"].includes(cs.getPropertyValue(`border-${side}-style`)) && !clear(cs.getPropertyValue(`border-${side}-color`)))) channels.push("border");
      if (cs.boxShadow !== "none") channels.push("box_shadow");
      if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) channels.push("outline");
      const text = pseudo === null ? [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "") : /^".+"$/.test(content);
      if (text) channels.push("text");
      const image = pseudo === null ? el instanceof HTMLImageElement || el instanceof HTMLCanvasElement || el instanceof SVGSVGElement || el instanceof HTMLInputElement : content.startsWith("url(");
      if (image) channels.push("image");
      return { renders: pseudo === null || (content !== "none" && content !== "normal" && cs.display !== "none"), channels };
    };
    return { element: read(null), before: read("::before"), after: read("::after") };
  }, sel);
const PAINTS_NOTHING: PaintReading = { renders: true, channels: [] };
const NOT_RENDERED: PaintReading = { renders: false, channels: [] };
const WOULD_PAINT: PaintReading = { renders: false, channels: ["background_color", "box_shadow"] };
/** The guard's expected reading: the pseudo-element under test renders and paints through its one channel; the other does not render. */
const caseReading = (c: PaintCase, element: PaintReading) => ({
  element,
  before: c.pseudo === "before" ? { renders: true, channels: [c.channel] } : NOT_RENDERED,
  after: c.pseudo === "after" ? { renders: true, channels: [c.channel] } : NOT_RENDERED,
});
const controlReading = (cls: string, element: PaintReading) => {
  const pseudo = cls === "pp-empty" ? PAINTS_NOTHING : WOULD_PAINT;
  return { element, before: pseudo, after: pseudo };
};

/** Whether switching the painter off changes the subject's own screenshot, i.e. whether its paint lies inside the
 *  subject's border box. Guard page only: it leaves the painter switched off. */
async function paintsInBox(p: Page, id: string, painter: string, off: "pseudos" | "element"): Promise<boolean> {
  const subjectEl = await p.$(hookOf(id));
  if (subjectEl === null) throw new Error(`${hookOf(id)} not found`);
  const on = await subjectEl.screenshot();
  await p.evaluate(([sel, how]) => {
    const el = document.querySelector(sel) as HTMLElement;
    if (how === "pseudos") el.classList.add("pp-off");
    else el.style.visibility = "hidden";
  }, [painter, off] as [string, string]);
  const offShot = await subjectEl.screenshot();
  return !on.equals(offShot);
}

const goOverWhite = (id: string, foreign: string) =>
  `<div style="position:relative; background:#ffffff; width:400px; height:40px">${foreign}<span data-subject="${id}" style="${OVER}; color:#000000">Go</span></div>`;
const classedForeign = (id: string, cls: string) => `<div data-foreign="${id}" class="${cls}" style="${COVER}"></div>`;
// NOTE the two element channels the cycle-1 controls (FOREIGN_PAINTERS) do not hold: an outline (drawn inward, as the
// pseudo-element's is) and a background image.
const FOREIGN_OWN: [id: string, channel: Channel, markup: string][] = [
  ["ct-fe-outline", "outline", `<div data-foreign="ct-fe-outline" style="position:absolute; left:30px; top:0; width:370px; height:40px; outline:15px solid #000000; outline-offset:-15px"></div>`],
  ["ct-fe-background_image", "background_image", `<div data-foreign="ct-fe-background_image" style="${COVER}; background-image:linear-gradient(#000000, #000000)"></div>`],
];
const FOREIGN_PSEUDO: PaintCase[] = PSEUDOS.flatMap((ps) => PSEUDO_PAINT.map(([channel]) => ({ id: `ct-fpp-${ps}-${channel}`, pseudo: ps, channel, cls: `pp-${ps}-${channel}` })));
const FOREIGN_CONTROLS: [id: string, cls: string, what: string][] = [
  ["ct-fpp-content-none", "pp-content-none", "would paint a background and a box shadow but has content: none"],
  ["ct-fpp-display-none", "pp-display-none", "would paint a background and a box shadow but has display: none"],
  ["ct-fpp-empty", "pp-empty", "renders (content: \"\") and paints nothing"],
];
const FOREIGN_PSEUDO_PAGE = `<!DOCTYPE html><html><body style="margin:0">
  ${PSEUDO_STYLE}
  ${FOREIGN_OWN.map(([id, , markup]) => goOverWhite(id, markup)).join("\n  ")}
  ${FOREIGN_PSEUDO.map(({ id, cls }) => goOverWhite(id, classedForeign(id, cls))).join("\n  ")}
  ${FOREIGN_CONTROLS.map(([id, cls]) => goOverWhite(id, classedForeign(id, cls))).join("\n  ")}
</body></html>`;
const WALKED_ON_WHITE = { kind: SR.contrastKind.walked, foreground: "rgb(0, 0, 0)", layers: [WHITE], sample: SR.contrastSample.ran };
const ratioToThousandths = (out: { kind: OutcomeKind }) => {
  const ratio = ratioOf(out);
  return typeof ratio === "number" ? Math.round(ratio * 1000) / 1000 : undefined;
};

describe("the backdrop sample — a foreign element's every paint channel, on itself and on each rendering ::before/::after (ADR-0094:D41 / ADR-0094:D50 / ADR-0094:D51; review i-lfl2)", () => {
  const page = shapesPage(FOREIGN_PSEUDO_PAGE);
  const guardPage = shapesPage(FOREIGN_PSEUDO_PAGE);
  const PAINTING_IDS = [...FOREIGN_OWN.map(([id]) => id), ...FOREIGN_PSEUDO.map(({ id }) => id)];
  const CONTROL_IDS = FOREIGN_CONTROLS.map(([id]) => id);
  const foreignOf = (id: string) => `[data-foreign="${id}"]`;

  test("fixture guard: each foreign element is listed directly below its on-screen subject at the subject's center", async () => {
    const at = await stackAt(page(), [...PAINTING_IDS, ...CONTROL_IDS]);
    for (const id of [...PAINTING_IDS, ...CONTROL_IDS]) {
      expect({ id, in_viewport: at[id]?.in_viewport, subject_index: at[id]?.subject_index, foreign_index: at[id]?.foreign_index }).toEqual({ id, in_viewport: true, subject_index: 0, foreign_index: 1 });
    }
  });

  test("fixture guard: each painter paints through its one channel only — the foreign element's background-color is transparent and its background-image none unless that is the channel, the pseudo-element under test renders (content not none or normal, display not none), the other does not; the non-rendering controls would paint, the empty one renders and paints nothing", async () => {
    for (const [id, channel] of FOREIGN_OWN) {
      expect({ id, ...(await paintOf(page(), foreignOf(id))) }).toEqual({ id, element: { renders: true, channels: [channel] }, before: NOT_RENDERED, after: NOT_RENDERED });
    }
    for (const c of FOREIGN_PSEUDO) expect({ id: c.id, ...(await paintOf(page(), foreignOf(c.id))) }).toEqual({ id: c.id, ...caseReading(c, PAINTS_NOTHING) });
    for (const [id, cls] of FOREIGN_CONTROLS) expect({ id, ...(await paintOf(page(), foreignOf(id))) }).toEqual({ id, ...controlReading(cls, PAINTS_NOTHING) });
  });

  test("fixture guard: each painter's paint lies inside its subject's box (the subject's screenshot changes when it is switched off), and the controls paint nothing there", async () => {
    for (const [id] of FOREIGN_OWN) expect({ id, paints: await paintsInBox(guardPage(), id, foreignOf(id), "element") }).toEqual({ id, paints: true });
    for (const { id } of FOREIGN_PSEUDO) expect({ id, paints: await paintsInBox(guardPage(), id, foreignOf(id), "pseudos") }).toEqual({ id, paints: true });
    for (const id of CONTROL_IDS) expect({ id, paints: await paintsInBox(guardPage(), id, foreignOf(id), "pseudos") }).toEqual({ id, paints: false });
  });

  for (const [id, channel] of FOREIGN_OWN) {
    test(`${id}: a foreign element painting only its ${channel} behind transparent black text in a white wrapper refuses as foreign-painter, never walked with the white layer (ADR-0094:D41, ADR-0094:D51)`, async () => {
      const r = await observeHooks(page(), [id]);
      expect({ id, kind: r[id]?.contrast?.kind, reason: r[id]?.contrast?.reason, layers: r[id]?.contrast?.layers }).toEqual({ id, kind: SR.contrastKind.refused, reason: SR.contrastRefusal.foreignPainter, layers: undefined });
    });
  }

  for (const { id, pseudo, channel } of FOREIGN_PSEUDO) {
    test(`${id}: an empty, transparent, borderless foreign sibling whose rendering ::${pseudo} paints only its ${channel} refuses as foreign-painter, never walked with the white layer (ADR-0094:D41, ADR-0094:D51)`, async () => {
      const r = await observeHooks(page(), [id]);
      expect({ id, kind: r[id]?.contrast?.kind, reason: r[id]?.contrast?.reason, layers: r[id]?.contrast?.layers }).toEqual({ id, kind: SR.contrastKind.refused, reason: SR.contrastRefusal.foreignPainter, layers: undefined });
    });
  }

  for (const [id, , what] of FOREIGN_CONTROLS) {
    test(`control ${id}: the same sibling whose ::before and ::after ${what} is walked with the white layer and the sample run (ADR-0094:D50, ADR-0094:D51)`, async () => {
      const r = await observeHooks(page(), [id]);
      expect({ id, contrast: r[id]?.contrast }).toEqual({ id, contrast: WALKED_ON_WHITE });
    });
  }

  test("through the core: each painter's row is capability-unsupported naming foreign-painter, so black text over it never reads 21, while each control passes its floor at 21 (ADR-0094:D41)", async () => {
    const snap = await collectHooks(page(), [...PAINTING_IDS, ...CONTROL_IDS]);
    for (const id of PAINTING_IDS) {
      const out = evaluateNumericRange(floorOn(id), snap);
      expect({ id, kind: out.kind, reason: out.kind === OutcomeKind.Unavailable ? out.reason : undefined, names: detailOf(out).includes(SR.contrastRefusal.foreignPainter), ratio: ratioOf(out) }).toEqual({ id, kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, names: true, ratio: undefined });
    }
    for (const id of CONTROL_IDS) {
      const out = evaluateNumericRange(floorOn(id), snap);
      expect({ id, kind: out.kind, ratio: ratioToThousandths(out) }).toEqual({ id, kind: OutcomeKind.Satisfied, ratio: 21 });
    }
  });
});

// ------------------------------------- a walk layer's rendering ::before/::after (review i-lfl2, the brief's addition)
// The same predicate where the walk meets a pseudo-element on its own layers: ADR-0094:D51 refuses "the element or a
// layer of the walk" whose ::before or ::after renders and paints. ct-pseudo-layer and ct-pseudo-self (WALK_PAGE) hold
// the background channels; these rows hold the other five, each on ::before and on ::after, on three placements. A
// walk layer is no foreign entry, so the sample cannot see these: only the walk's own pseudo-element check can.
// NOTE each subject has z-index 1, so a layer's ::after (later in tree order than the subject) still paints beneath the
// subject's text, as its ::before does.
type WalkPlacement = { key: string; what: string; prefix: string; paint: readonly [Channel, string][]; layer: PaintReading; row: (id: string, cls: string) => string };
const OVER_TOP = `${OVER}; z-index:1; color:#000000`;
const WALK_PLACEMENTS: WalkPlacement[] = [
  {
    key: "wpi",
    what: "a transparent ancestor between the subject and its opaque white wrapper",
    prefix: "pp",
    paint: PSEUDO_PAINT.filter(isNewChannel),
    layer: PAINTS_NOTHING,
    row: (id, cls) => `<div style="position:relative; background:#ffffff; width:400px; height:40px"><div data-layer="${id}" class="${cls}" style="position:relative; width:400px; height:40px"><span data-subject="${id}" style="${OVER_TOP}">Go</span></div></div>`,
  },
  {
    key: "wpw",
    what: "the opaque white wrapper itself (the walk's stop)",
    prefix: "pp",
    paint: PSEUDO_PAINT.filter(isNewChannel),
    layer: { renders: true, channels: ["background_color"] },
    row: (id, cls) => `<div data-layer="${id}" class="${cls}" style="position:relative; background:#ffffff; width:400px; height:40px"><span data-subject="${id}" style="${OVER_TOP}">Go</span></div>`,
  },
  {
    key: "wps",
    what: "the subject itself (the walk's first layer)",
    prefix: "pp-self",
    paint: SELF_PAINT,
    layer: { renders: true, channels: ["text"] },
    row: (id, cls) => `<div style="position:relative; background:#ffffff; width:400px; height:40px"><span data-subject="${id}" data-layer="${id}" class="${cls}" style="${OVER_TOP}">Go</span></div>`,
  },
];
const WALK_CONTROLS: [key: string, cls: string, what: string][] = [
  ["content-none", "pp-content-none", "would paint a background and a box shadow but has content: none"],
  ["empty", "pp-empty", "renders (content: \"\") and paints nothing"],
];

/** Each subject's on-screen center, its place in the paint stack there, and whether the hooked layer is on its walk. */
const layerAt = (p: Page, ids: readonly string[]) =>
  p.evaluate((list: string[]) => Object.fromEntries(list.map((id) => {
    const subject = document.querySelector(`[data-subject="${id}"]`)!;
    const layer = document.querySelector(`[data-layer="${id}"]`)!;
    const r = subject.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return [id, { in_viewport: cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight, subject_index: document.elementsFromPoint(cx, cy).indexOf(subject), walk_layer: layer.contains(subject) }];
  })), [...ids]);

for (const placement of WALK_PLACEMENTS) {
  const cases: PaintCase[] = PSEUDOS.flatMap((ps) => placement.paint.map(([channel]) => ({ id: `ct-${placement.key}-${ps}-${channel}`, pseudo: ps, channel, cls: `${placement.prefix}-${ps}-${channel}` })));
  const controls = WALK_CONTROLS.map(([key, cls, what]) => ({ id: `ct-${placement.key}-${key}`, cls, what }));
  const html = `<!DOCTYPE html><html><body style="margin:0">
  ${PSEUDO_STYLE}
  ${[...cases, ...controls].map(({ id, cls }) => placement.row(id, cls)).join("\n  ")}
</body></html>`;
  const caseIds = cases.map(({ id }) => id);
  const controlIds = controls.map(({ id }) => id);
  const layerOf = (id: string) => `[data-layer="${id}"]`;

  describe(`the backdrop walk — ${placement.what}: a rendering ::before/::after painting through any channel refuses (ADR-0094:D41 / ADR-0094:D51; review i-lfl2)`, () => {
    const page = shapesPage(html);
    const guardPage = shapesPage(html);

    test("fixture guard: each subject is on screen and topmost at its center, and the hooked layer is on its walk", async () => {
      const at = await layerAt(page(), [...caseIds, ...controlIds]);
      for (const id of [...caseIds, ...controlIds]) expect({ id, ...at[id] }).toEqual({ id, in_viewport: true, subject_index: 0, walk_layer: true });
    });

    test("fixture guard: the pseudo-element under test renders (content not none or normal, display not none) and paints through its one channel, the other does not render, and the layer itself paints only what the placement names; the non-rendering control would paint, the empty one renders and paints nothing", async () => {
      for (const c of cases) expect({ id: c.id, ...(await paintOf(page(), layerOf(c.id))) }).toEqual({ id: c.id, ...caseReading(c, placement.layer) });
      for (const { id, cls } of controls) expect({ id, ...(await paintOf(page(), layerOf(id))) }).toEqual({ id, ...controlReading(cls, placement.layer) });
    });

    test("fixture guard: each pseudo-element's paint lies inside its subject's box (the subject's screenshot changes when the layer's pseudo-elements are switched off), and the controls paint nothing there", async () => {
      for (const id of caseIds) expect({ id, paints: await paintsInBox(guardPage(), id, layerOf(id), "pseudos") }).toEqual({ id, paints: true });
      for (const id of controlIds) expect({ id, paints: await paintsInBox(guardPage(), id, layerOf(id), "pseudos") }).toEqual({ id, paints: false });
    });

    for (const { id, pseudo, channel } of cases) {
      test(`${id}: a rendering ::${pseudo} on ${placement.what} painting only its ${channel} refuses as painting-pseudo-element, never walked with the white layer (ADR-0094:D41, ADR-0094:D51)`, async () => {
        const r = await observeHooks(page(), [id]);
        expect({ id, kind: r[id]?.contrast?.kind, reason: r[id]?.contrast?.reason, layers: r[id]?.contrast?.layers }).toEqual({ id, kind: SR.contrastKind.refused, reason: SR.contrastRefusal.paintingPseudoElement, layers: undefined });
      });
    }

    for (const { id, what } of controls) {
      test(`control ${id}: ${placement.what} whose ::before and ::after ${what} is walked with the white layer and the sample run (ADR-0094:D50, ADR-0094:D51)`, async () => {
        const r = await observeHooks(page(), [id]);
        expect({ id, contrast: r[id]?.contrast }).toEqual({ id, contrast: WALKED_ON_WHITE });
      });
    }

    test("through the core: each row is capability-unsupported naming painting-pseudo-element, never a number, while each control passes its floor at 21 (ADR-0094:D41)", async () => {
      const snap = await collectHooks(page(), [...caseIds, ...controlIds]);
      for (const id of caseIds) {
        const out = evaluateNumericRange(floorOn(id), snap);
        expect({ id, kind: out.kind, reason: out.kind === OutcomeKind.Unavailable ? out.reason : undefined, names: detailOf(out).includes(SR.contrastRefusal.paintingPseudoElement), ratio: ratioOf(out) }).toEqual({ id, kind: OutcomeKind.Unavailable, reason: UnverifiedReason.CapabilityUnsupported, names: true, ratio: undefined });
      }
      for (const id of controlIds) {
        const out = evaluateNumericRange(floorOn(id), snap);
        expect({ id, kind: out.kind, ratio: ratioToThousandths(out) }).toEqual({ id, kind: OutcomeKind.Satisfied, ratio: 21 });
      }
    });
  });
}

// ======================================================= SIS-1819 mask, scroll offset and document order in the page
// proves ADR-0094:D97 (as amended by ADR-0094:PA-30: `mask-image` and the seven geometry properties are read by
//        getComputedStyle on each observed element, inside the one observation call) / ADR-0094:D100 (`scroll_left_px`
//        is `scrollLeft` as the browser reports it, a right-to-left scroller's negative offset included, beside
//        `overflow_x_excess_px`) / ADR-0094:D84 (document order is one composed-tree pre-order walk: an element in an
//        open shadow root sits at its host's place, before the host's following siblings) / ADR-0094:D4 / ADR-0094:D1
//        (the page records facts; the core sees no DOM) · plan-0652 U4 / KTD4 / KTD7
// Plausible violators: `scroll_left_px` clamped to 0 or taken as an absolute value (the RTL scroller reads 120 or 0);
// the offset derived from the overflow excess (the unscrolled scroller would read its range); document order by
// `compareDocumentPosition` over the light DOM only (the shadow part, whose host follows the first part, sorts last or
// throws); document order recorded for every element (the unread subject gains a key); the mask read only on elements
// whose `mask-image` is not none.
//
// NOTE test_writer (SIS-1819): `observeInPage` receives the text-form subject ids as `text_reads` (beside SIS-1817's
// `scope_reads`), the cast adding it until `PageScriptArg` declares it. Field names are the shared wire shapes.
type PageTextFormFacts = {
  readonly computed_style: Readonly<Record<string, string | undefined>>;
  readonly mask_geometry?: Readonly<Record<string, string>>;
  readonly scroll_left_px?: number;
  readonly overflow_x_excess_px?: number;
  readonly document_order?: number;
};
const SIS1819_SCROLLER = "width:200px;height:40px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;white-space:nowrap";
const MASK_PROPS = ["mask-image", "mask-size", "mask-repeat", "mask-position", "mask-origin", "mask-clip", "mask-composite", "mask-mode"] as const;

describe("observeInPage — the mask strings and the scroll offset ride in the one observation call (ADR-0094:D97 / ADR-0094:D100 / plan-0652 KTD7)", () => {
  const page = shapesPage(`<!DOCTYPE html><html><body style="margin:0">
    <div data-subject="sp-ltr" style="${SIS1819_SCROLLER}"><div style="width:600px;height:40px"></div></div>
    <div data-subject="sp-rtl" dir="rtl" style="${SIS1819_SCROLLER}"><div style="width:600px;height:40px"></div></div>
    <div data-subject="sp-end" style="${SIS1819_SCROLLER}"><div style="width:600px;height:40px"></div></div>
    <div data-subject="sp-rest" style="${SIS1819_SCROLLER};mask-image:linear-gradient(to right, transparent, black 28px);mask-composite:intersect;mask-mode:luminance;mask-origin:content-box;mask-clip:padding-box"><div style="width:600px;height:40px"></div></div>
    <div data-subject="sp-fits" style="${SIS1819_SCROLLER}">fits</div>
    <script>
      document.querySelector('[data-subject="sp-ltr"]').scrollLeft = 120;
      document.querySelector('[data-subject="sp-rtl"]').scrollLeft = -120;
      document.querySelector('[data-subject="sp-end"]').scrollLeft = 9999;
    </script>
  </body></html>`);
  const IDS = ["sp-ltr", "sp-rtl", "sp-end", "sp-rest", "sp-fits"];
  const facts = async () => (await observeHooks(page(), IDS)) as unknown as Record<string, PageTextFormFacts>;

  test("scroll_left_px is scrollLeft as the browser reports it: 120, the RTL scroller's negative -120, the end's 400 beside its excess of 400, and 0 where nothing scrolled or nothing overflows", async () => {
    const r = await facts();
    const truth = await page().evaluate((ids) => Object.fromEntries(ids.map((id) => [id, document.querySelector(`[data-subject="${id}"]`)!.scrollLeft])), IDS);
    for (const id of IDS) expect({ id, v: r[id]?.scroll_left_px }).toEqual({ id, v: truth[id] });
    expect([r["sp-ltr"]?.scroll_left_px, r["sp-rtl"]?.scroll_left_px, r["sp-end"]?.scroll_left_px, r["sp-rest"]?.scroll_left_px, r["sp-fits"]?.scroll_left_px]).toEqual([120, -120, 400, 0, 0]);
    expect([r["sp-end"]?.overflow_x_excess_px, r["sp-fits"]?.overflow_x_excess_px]).toEqual([400, 0]);
  });

  test("the eight mask strings equal getComputedStyle on every element, the non-initial geometry values included", async () => {
    const r = await facts();
    for (const id of IDS) {
      const truth = await truthOf(page(), id, MASK_PROPS);
      expect({ id, v: r[id]?.computed_style["mask_image"] }).toEqual({ id, v: truth["mask-image"] });
      for (const p of MASK_PROPS.slice(1)) expect({ id, p, v: r[id]?.mask_geometry?.[p.replaceAll("-", "_")] }).toEqual({ id, p, v: truth[p] });
    }
    expect(r["sp-rest"]?.mask_geometry).toMatchObject({ mask_composite: "intersect", mask_mode: "luminance", mask_origin: "content-box", mask_clip: "padding-box" });
  });
});

describe("observeInPage — document order is one composed-tree walk, recorded only for the text-form subjects (ADR-0094:D84 / plan-0652 KTD4)", () => {
  const page = shapesPage(`<!DOCTYPE html><html><body style="margin:0">
    <div data-subject="do-region"><span data-subject="do-part" id="do-a">first</span><span id="do-host"></span><span data-subject="do-part" id="do-b">after the host</span></div>
    <span data-subject="do-other">not read</span>
    <script>document.getElementById("do-host").attachShadow({ mode: "open" }).innerHTML = '<span data-subject="do-part" id="do-s">in shadow</span>';</script>
  </body></html>`);
  async function observeOrder(text_reads: readonly string[] | undefined) {
    const p = page();
    const region = (await p.$('[data-subject="do-region"]'))!;
    const a = (await p.$("#do-a"))!;
    const b = (await p.$("#do-b"))!;
    const shadow = (await p.$("#do-s"))!;
    const other = (await p.$('[data-subject="do-other"]'))!;
    // NOTE the part's elements are handed over out of document order (b before the shadow one), so a walk that reads
    // the input order is caught.
    const arg = { subjects: [{ semantic_id: "do-region", elements: [region] }, { semantic_id: "do-part", elements: [a, b, shadow] }, { semantic_id: "do-other", elements: [other] }], scope: null, ...(text_reads === undefined ? {} : { text_reads: [...text_reads] }) };
    const o = await p.evaluate(observeInPage as unknown as (a: unknown) => PageObservation, arg);
    const of = (id: string) => (o.subjects.find((s) => s.semantic_id === id)?.elements ?? []) as unknown as PageTextFormFacts[];
    return { region: of("do-region"), part: of("do-part"), other: of("do-other") };
  }

  test("region < first part < the shadow part (at its host's place) < the part after the host, each an integer", async () => {
    const o = await observeOrder(["do-region", "do-part"]);
    const [a, b, s] = o.part.map((e) => e.document_order);
    const r = o.region[0]?.document_order;
    for (const v of [r, a, b, s]) expect(Number.isInteger(v)).toBe(true);
    expect([r! < a!, a! < s!, s! < b!]).toEqual([true, true, true]);
  });

  test("ADR-0094:D4: a subject the text reads do not list records no document_order", async () => {
    const o = await observeOrder(["do-region", "do-part"]);
    // NOTE the listed region must carry the key, or this would pass vacuously on a page script that records none.
    expect(Number.isInteger(o.region[0]?.document_order)).toBe(true);
    expect("document_order" in (o.other[0] as object)).toBe(false);
  });

  test("negative control (ADR-0094:D4): with no text reads, no element records document_order", async () => {
    for (const reads of [undefined, []]) {
      const o = await observeOrder(reads);
      expect([...o.region, ...o.part, ...o.other].some((e) => "document_order" in (e as object))).toBe(false);
    }
  });
});

// =============================================================================================
// SIS-1818 — the scroll step and its hold, in real Chromium.
// proves ADR-0094:D71 (the step moves the subject's scroll offset by (dx, dy) css px from its offset when the step
//        runs; the subject must be a scroll container or the document's scrolling element; the step fails when the
//        subject is not one element, when it cannot scroll on the named axis, or when its offset ends more than
//        0.5 css px from the target, a clamp at its end for example) / ADR-0094:D72 (before each capture the run sets
//        the subject back to the offset the step reached and confirms it; an offset that cannot be held fails) /
//        ADR-0094:D5 (a clamped scroll is never a silent no-op) · plan-0651 U4 / KTD14
// Plausible violators: accepting the clamped offset (the move past the end); `element.scrollBy` under the page's own
// `scroll-behavior: smooth` (the read happens mid-animation); treating the amount as an absolute position (the
// second step from 300 lands at 100, not 400); picking the first of several matches; scrolling a non-container's
// nearest scrollable ancestor; a hold that reports success without confirming the offset.
//
// NOTE test_writer (SIS-1818): the in-page contract these tests fix (the plan names the functions, not their shapes):
//   scrollSubjectBy(arg: { locator: string; dx: number; dy: number }): Promise<Result<{ x: number; y: number }, string>>
//     — `locator` is the subject's binding locator (a CSS selector); the value is the offset reached.
//   holdScrollAt(holds: readonly { locator: string; x: number; y: number }[]): Promise<Result<void, string>>
// Both run through `page.evaluate`, like `resetScrollForCapture`. They are read off the module namespace so this
// file's earlier tests still load before the exports exist.
type ScrollResult = { readonly ok: true; readonly value: { readonly x: number; readonly y: number } } | { readonly ok: false; readonly error: string };
type HoldResult = { readonly ok: true } | { readonly ok: false; readonly error: string };
const pageFn = (name: string) => {
  const fn = (pageScript as unknown as Record<string, unknown>)[name];
  if (typeof fn !== "function") throw new Error(`page-script does not export ${name}`);
  return fn as (arg: unknown) => Promise<unknown>;
};

describe("scrollSubjectBy / holdScrollAt — ADR-0094:D71, ADR-0094:D72 (real Chromium)", () => {
  let sp: Page;
  let scontext: BrowserContext;
  beforeAll(bounded(async () => {
    scontext = await createVerifierContext(browser, { viewport: { width: 400, height: 400 }, deviceScaleFactor: 1, locale: "en-US" });
    sp = await createVerifierPage(scontext, browser);
  }));
  afterAll(bounded(async () => {
    await closeVerifierContext(scontext, browser);
  }));
  // NOTE One context for the describe; each test resets the page with setContent (per-test cost: no new browser).
  beforeEach(bounded(async () => {
    await sp.setViewportSize({ width: 400, height: 400 });
    await sp.setContent(
      `<!DOCTYPE html><html><body style="margin:0; height:3000px;">
        <div id="box" style="height:200px; overflow-y:auto; overflow-x:hidden;"><div style="height:1000px;"></div></div>
        <div id="both" style="height:200px; width:200px; overflow:auto;"><div style="height:1000px; width:900px;"></div></div>
        <div id="smooth" style="height:200px; overflow:auto; scroll-behavior:smooth;"><div style="height:1000px;"></div></div>
        <div id="plain" style="height:200px;"><div style="height:1000px;"></div></div>
        <div id="fits" style="max-height:600px; overflow:auto;"><div style="height:500px;"></div></div>
        <p class="twin">a</p><p class="twin">b</p>
      </body></html>`,
    );
    // SIS-1818 (implementer): setContent keeps the window's scroll offset, so the window is anchored too; otherwise the
    // document-subject test leaves the window at 500 for the tests after it.
    await sp.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
  }));
  const scroll = async (locator: string, dy: number, dx = 0) => (await sp.evaluate(pageFn("scrollSubjectBy"), { locator, dx, dy })) as ScrollResult;
  const hold = async (holds: readonly { locator: string; x: number; y: number }[]) => (await sp.evaluate(pageFn("holdScrollAt"), holds)) as HoldResult;
  const topOf = (id: string) => sp.evaluate((sel) => document.querySelector<HTMLElement>(sel)?.scrollTop ?? -1, id);

  test("ADR-0094:D71: a scroll container moves by dy and the step reports the offset reached", async () => {
    expect(await scroll("#box", 240)).toEqual({ ok: true, value: { x: 0, y: 240 } });
    expect(await topOf("#box")).toBe(240);
  });

  test("ADR-0094:D71: the amount is a distance from where the subject is when the step runs, not a position", async () => {
    await sp.evaluate(() => document.querySelector("#box")?.scrollTo({ top: 300, behavior: "instant" }));
    expect(await scroll("#box", 100)).toEqual({ ok: true, value: { x: 0, y: 400 } });
    expect(await scroll("#box", -150)).toEqual({ ok: true, value: { x: 0, y: 250 } });
  });

  test("ADR-0094:D71: dx and dy move both axes of a container that scrolls on both", async () => {
    expect(await scroll("#both", 120, 80)).toEqual({ ok: true, value: { x: 80, y: 120 } });
  });

  test("ADR-0094:D71: the document's scrolling element is a valid subject — the window moves", async () => {
    const r = await scroll("html", 500);
    expect(r).toEqual({ ok: true, value: { x: 0, y: 500 } });
    expect(await sp.evaluate(() => window.scrollY)).toBe(500);
  });

  test("ADR-0094:D71: a container with `scroll-behavior: smooth` still ends at the target when the step returns (no mid-animation read)", async () => {
    expect(await scroll("#smooth", 300)).toEqual({ ok: true, value: { x: 0, y: 300 } });
    expect(await topOf("#smooth")).toBe(300);
  });

  test("ADR-0094:D71: a move past the end fails — the clamped offset is never accepted (ADR-0094:D5)", async () => {
    const r = await scroll("#box", 5000);
    expect(r.ok).toBe(false);
  });

  test("ADR-0094:D71: an element that is not a scroll container fails, and no ancestor is scrolled in its place", async () => {
    const r = await scroll("#plain", 100);
    expect(r.ok).toBe(false);
    expect(await sp.evaluate(() => window.scrollY)).toBe(0);
  });

  test("ADR-0094:D71: a container that cannot scroll on the named axis fails (dx on a y-only container)", async () => {
    const r = await scroll("#box", 0, 50);
    expect(r.ok).toBe(false);
  });

  test("ADR-0094:D71: a container whose content fits (no room to scroll) fails", async () => {
    expect((await scroll("#fits", 40)).ok).toBe(false);
  });

  test("ADR-0094:D71: zero matching elements fail, and several matching elements fail — never the first match", async () => {
    expect((await scroll("#ghost", 100)).ok).toBe(false);
    expect((await scroll(".twin", 100)).ok).toBe(false);
  });

  test("ADR-0094:D71: each failure names the condition that failed (distinct errors)", async () => {
    const errs = await Promise.all([scroll("#ghost", 10), scroll(".twin", 10), scroll("#plain", 10), scroll("#box", 5000)]);
    const texts = errs.map((r) => (r.ok ? "" : r.error));
    expect(texts.every((t) => t.length > 0)).toBe(true);
    expect(new Set(texts).size).toBe(4);
  });

  test("ADR-0094:D72: holdScrollAt sets a subject back to its recorded offset and confirms it", async () => {
    await scroll("#box", 240);
    await sp.evaluate(() => document.querySelector("#box")?.scrollTo({ top: 0, behavior: "instant" }));
    expect(await hold([{ locator: "#box", x: 0, y: 240 }])).toEqual({ ok: true });
    expect(await topOf("#box")).toBe(240);
  });

  test("ADR-0094:D72: holdScrollAt holds several subjects in one call", async () => {
    expect(await hold([{ locator: "#box", x: 0, y: 100 }, { locator: "#both", x: 60, y: 40 }])).toEqual({ ok: true });
    expect(await sp.evaluate(() => [document.querySelector("#box")!.scrollTop, document.querySelector("#both")!.scrollLeft, document.querySelector("#both")!.scrollTop])).toEqual([100, 60, 40]);
  });

  test("ADR-0094:D72: after a viewport change clamps the offset, the hold reports failure (a narrower capture that cannot hold)", async () => {
    // `#tall` scrolls at 400 high (the viewport caps it) but its content fits once the viewport is 1200 high.
    await sp.setContent(`<!DOCTYPE html><html><body style="margin:0"><div id="tall" style="height:100vh; overflow:auto;"><div style="height:900px;"></div></div></body></html>`);
    expect((await scroll("#tall", 400)).ok).toBe(true);
    await sp.setViewportSize({ width: 400, height: 1200 });
    const r = await hold([{ locator: "#tall", x: 0, y: 400 }]);
    expect(r.ok).toBe(false);
  });
});
