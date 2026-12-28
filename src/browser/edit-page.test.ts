// proves ADR-0094:D105 (a CSS edit is one style sheet marked `data-design-edit`; a script edit runs as the body of an
//        async function and is awaited) / ADR-0094:D107 (a script that throws, rejects or does not settle within the
//        budget, and CSS holding a rule the parser drops or a style rule with no declaration, is an error carrying the
//        problem, never a throw into the caller) / ADR-0094:D108 (the fingerprint holds every element's tag,
//        attributes, own text, border box and computed style across open shadow roots, and skips the edit's own
//        sheet) / ADR-0094:D116 + ADR-0094:D108's named limits (closed shadow roots and pseudo-elements are not in the
//        fingerprint) / ADR-0094:D109 (an edit is its text: no helper the page or the engine reads) · plan-0654 U2
// Real Chromium, one browser per file (`beforeAll`), one page reset per test with `setContent`.
// Plausible violators rejected here: a fingerprint over bound subjects only (an attribute on an unbound element would
// read as no change); one that skips every `<style>` (a script that rewrites a page sheet would read as no change);
// one that reads the edit's own sheet (every CSS edit would "change" the page, so a no-op edit would never be
// broken); a CSS check that trusts `replaceSync` not throwing (a dropped rule would read as applied); a script runner
// that does not await the body (a late write is missed), or that lets the page's error escape as a throw.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { applyMechanical } from "./mechanical";
import { applyChange, checkAndApplyCss, pageFingerprint, runScriptEdit } from "./edit-page";
import { applicationReadiness, createCaptureGuard } from "./application-readiness";
import { bounded } from "./test-deadlines";
import { parseChange } from "../core/dvl/change";
import { controlsBinding } from "../core/test-support";

let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(bounded(async () => {
  browser = await launchVerifierBrowser();
  context = await createVerifierContext(browser, { viewport: { width: 400, height: 400 }, deviceScaleFactor: 1, locale: "en-US" });
  page = await createVerifierPage(context, browser);
}));
afterAll(bounded(async () => {
  await closeVerifierContext(context, browser);
  await closeVerifierBrowser(browser);
}));

// The script body is a block: `setContent` rewrites the document with document.write, which keeps the window's
// global lexical scope, so a top-level `const` would be a redeclaration on every page after the first and no shadow
// root would attach.
// #bound stands for a subject a contract binds; everything else on the page is unbound. #open hosts an open shadow
// root, #closed a closed one. #pa's ::before is absolutely positioned, so styling it moves no element's box.
const PAGE = `<!doctype html><html><head><style id="page-sheet">
body{margin:0;font:14px/20px sans-serif}
#bound{width:100px;height:20px}
#unbound{width:100px;height:20px}
#pa{position:relative;width:100px;height:20px}
#pa::before{content:"";position:absolute;left:0;top:0;width:10px;height:10px}
</style></head><body>
<div id="bound">bound</div>
<div id="unbound" data-x="1">unbound</div>
<div id="pa">pseudo</div>
<div id="open"></div>
<div id="closed"></div>
<script>
{
const o = document.getElementById("open").attachShadow({ mode: "open" });
o.innerHTML = '<span id="inner-open" style="display:inline-block;width:30px">open</span>';
const c = document.getElementById("closed").attachShadow({ mode: "closed" });
c.innerHTML = '<span id="inner-closed" style="display:inline-block;width:30px">closed</span>';
window.__closedRoot = c;
}
</script>
</body></html>`;

beforeEach(bounded(async () => {
  await page.setContent(PAGE);
}));

const run = (fn: string) => page.evaluate(fn);
const editSheets = () => page.evaluate(() => [...document.querySelectorAll("style[data-design-edit]")].map((s) => s.textContent));
const widthOf = (sel: string) => page.evaluate((s) => document.querySelector(s)!.getBoundingClientRect().width, sel);
const colorOf = (sel: string) => page.evaluate((s) => getComputedStyle(document.querySelector(s)!).color, sel);
const unwrap = <T,>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`expected Ok, got Err: ${r.error}`);
  return r.value;
};
const errorOf = (r: { ok: true; value: unknown } | { ok: false; error: string }): string => {
  if (r.ok) throw new Error("expected Err, got Ok");
  return r.error;
};

test("one grouped style affects both targets only at the matching width", async () => {
  await page.setContent('<button data-subject="control"></button><div data-subject="answer"></div><button></button>');
  const change = unwrap(parseChange("through 399px change control,answer opacity: 0.5", controlsBinding()));
  unwrap(await applyChange(page, change));
  expect(await editSheets()).toHaveLength(1);
  const opacity = () => page.locator("body > button, body > div").evaluateAll(nodes => nodes.map(node => getComputedStyle(node).opacity));
  expect(await opacity()).toEqual(["1", "1", "1"]);
  try {
    await page.setViewportSize({ width: 399, height: 400 });
    expect(await opacity()).toEqual(["0.5", "0.5", "1"]);
  } finally {
    await page.setViewportSize({ width: 400, height: 400 });
  }
});

describe("typed DOM changes on hover re-arrival", () => {
  const target = { subject: "row", selector: 'div[id$="bound"]' };
  for (const change of [
    { ...target, op: "remove" },
    { ...target, op: "text", value: "wrong" },
    { ...target, op: "attributes", values: { role: "button" } },
  ] as const) {
    test(change.op + " refuses ambiguous targets before mutating any match", async () => {
      const before = await pageFingerprint(page);
      const first = await applyChange(page, change);
      const second = await applyChange(page, change);
      expect(await pageFingerprint(page)).toBe(before);
      for (const result of [first, second]) expect(errorOf(result)).toContain("row matched 2 elements");
    });
  }

  for (const change of [
    { op: "remove", selector: "p:first-child" },
    { op: "text", selector: ":is(p:has(span), p:first-child:not(:has(span)) + p)", value: "wrong" },
    { op: "attributes", selector: ":is(p:first-child:not([role]), p[role] + p)", values: { role: "button" } },
  ] as const) {
    test(change.op + " rejects a unique selector that the edit redirects to a surviving sibling", async () => {
      await page.setContent('<main><p id="first"><span>first</span></p><p id="sibling">second</p></main>');
      expect(await page.locator(change.selector).evaluateAll(nodes => nodes.map(n => n.id))).toEqual(["first"]);
      const result = await applyChange(page, { ...change, subject: "row" });
      expect(errorOf(result)).toContain("row");
      expect(await page.locator("#sibling").evaluateAll(nodes => nodes.map(n => n.outerHTML)))
        .toEqual(['<p id="sibling">second</p>']);
    });
  }

  test("a missing typed target leaves the page unchanged", async () => {
    const before = await pageFingerprint(page);
    unwrap(await applyChange(page, { subject: "row", selector: "#absent", op: "remove" }));
    expect(await pageFingerprint(page)).toBe(before);
  });

  test("a unique removal can be repeated even if the node stays gone or remounts", async () => {
    const change = { ...target, selector: "#bound", op: "remove" } as const;
    unwrap(await applyChange(page, change));
    unwrap(await applyChange(page, change));
    expect(await page.locator("#bound").count()).toBe(0);
    await page.setContent(PAGE);
    unwrap(await applyChange(page, change));
    expect(await page.locator("#bound").count()).toBe(0);
    expect(await page.locator("#unbound").count()).toBe(1);
  });
});

describe("pageFingerprint — what moves it and what does not (ADR-0094:D108)", () => {
  test("a remount between readiness and a before-edit fingerprint rejects the stale sample", async () => {
    const isolated = await createVerifierPage(context, browser);
    try {
      await isolated.setContent(PAGE);
      await isolated.evaluate(() => { window.__caliperReady = request => request.generation; });
      const guard = await isolated.evaluateHandle(createCaptureGuard);
      const ready = await applicationReadiness(isolated, "capture", 1000, true, guard);
      expect(ready.ok).toBe(true);
      expect(await pageFingerprint(isolated, guard)).toEqual(await pageFingerprint(isolated));
      await isolated.evaluate(() => { window.__caliperReady = request => request.generation; });
      await expect(pageFingerprint(isolated, guard)).rejects.toThrow("readiness changed");
    } finally {
      await isolated.close();
    }
  });
  test("ADR-0094:D108: the same page fingerprinted twice gives the same value", async () => {
    const a = await pageFingerprint(page);
    expect(a).toMatch(/\S/);
    expect(await pageFingerprint(page)).toBe(a);
  });

  test("enumeration reads the property count once per element and includes fresh custom values", async () => {
    const isolated = await createVerifierPage(context, browser);
    try {
      await isolated.setContent("<main>🌲</main>");
      const probe = await isolated.evaluateHandle(() => {
        let reads = 0;
        const style = CSSStyleDeclaration.prototype;
        const length = Object.getOwnPropertyDescriptor(style, "length")!.get!;
        Object.defineProperty(style, "length", { get() { reads++; return length.call(this); } });
        return () => ({ reads, nodes: document.querySelectorAll("*").length });
      });
      const before = await pageFingerprint(isolated);
      const { reads, nodes } = await probe.evaluate(count => count());
      expect(reads).toBe(nodes);
      // The marked sheet is excluded. Only the computed custom property changes.
      unwrap(await checkAndApplyCss(isolated, "main{--note:'🌲'}"));
      const first = await pageFingerprint(isolated);
      expect(first).not.toBe(before);
      unwrap(await checkAndApplyCss(isolated, "main{--note:'🌳'}"));
      expect(await pageFingerprint(isolated)).not.toBe(first);
    } finally {
      await isolated.close();
    }
  });

  const MOVES: readonly [string, string][] = [
    ["an attribute changed on an unbound element (negative control for a subject-only fingerprint)", "document.getElementById('unbound').setAttribute('data-x', '2')"],
    ["an attribute added", "document.getElementById('unbound').setAttribute('aria-label', 'x')"],
    ["an element's own text", "document.getElementById('unbound').firstChild.textContent = 'changed'"],
    ["a border box only", "document.getElementById('unbound').style.width = '101px'"],
    ["a computed style only (color, no box change)", "document.getElementById('unbound').style.color = 'rgb(255, 0, 0)'"],
    ["an element inside an open shadow root", "document.getElementById('open').shadowRoot.getElementById('inner-open').style.width = '31px'"],
    ["a page stylesheet rewritten by a script (only the edit's own sheet is skipped)", "document.getElementById('page-sheet').textContent += '#unbound{opacity:0.5}'"],
    ["an element added", "document.body.appendChild(document.createElement('i'))"],
  ];
  for (const [what, change] of MOVES) {
    test(`ADR-0094:D108: ${what} moves the fingerprint`, async () => {
      const before = await pageFingerprint(page);
      await run(change);
      expect(await pageFingerprint(page)).not.toBe(before);
    });
  }

  test("ADR-0094:D108 named limit: a change inside a closed shadow root does not move the fingerprint", async () => {
    const before = await pageFingerprint(page);
    await run("window.__closedRoot.getElementById('inner-closed').textContent = 'changed'");
    expect(await pageFingerprint(page)).toBe(before);
  });

  test("ADR-0094:D116 named limit: a change only to a pseudo-element's style does not move the fingerprint", async () => {
    const before = await pageFingerprint(page);
    unwrap(await checkAndApplyCss(page, "#pa::before{background:#ff0000}"));
    expect(await pageFingerprint(page)).toBe(before);
  });

  test("ADR-0094:D108: the edit's own sheet is skipped — a CSS edit that matches no element leaves the fingerprint unchanged (the no-op edit's control)", async () => {
    const before = await pageFingerprint(page);
    unwrap(await checkAndApplyCss(page, "#no-such-element{color:#ff0000}"));
    expect(await editSheets()).toHaveLength(1);
    expect(await pageFingerprint(page)).toBe(before);
  });

  test("ADR-0094:D108: a CSS edit that styles an element moves the fingerprint", async () => {
    const before = await pageFingerprint(page);
    unwrap(await checkAndApplyCss(page, "#unbound{color:#ff0000}"));
    expect(await pageFingerprint(page)).not.toBe(before);
  });
});

describe("checkAndApplyCss — one marked sheet, or an error for a rule the parser drops (ADR-0094:D105 / ADR-0094:D107)", () => {
  test("ADR-0094:D105: a valid sheet is inserted as one style[data-design-edit] and takes effect", async () => {
    unwrap(await checkAndApplyCss(page, "#bound{width:50px}"));
    expect(await editSheets()).toEqual(["#bound{width:50px}"]);
    expect(await widthOf("#bound")).toBe(50);
  });

  test("ADR-0094:D105: applying again (S reached again) replaces the sheet — never two stacked sheets", async () => {
    unwrap(await checkAndApplyCss(page, "#bound{width:50px}"));
    unwrap(await checkAndApplyCss(page, "#bound{width:60px}"));
    expect(await editSheets()).toEqual(["#bound{width:60px}"]);
    expect(await widthOf("#bound")).toBe(60);
  });

  test("ADR-0094:D105: a sheet with an @media block and two rules is valid", async () => {
    unwrap(await checkAndApplyCss(page, "#bound{width:50px} @media (min-width:300px){#unbound{width:70px}}"));
    expect(await widthOf("#unbound")).toBe(70);
  });

  const DROPPED: readonly [string, string][] = [
    ["a rule with an unparsable selector beside a valid one (negative control for a check that trusts replaceSync)", "#bound{width:50px} !!! {color:#ff0000}"],
    ["an empty style rule", "#bound{}"],
    ["a style rule whose only declaration is invalid (no declaration left)", "#bound{colr:#ff0000}"],
    ["an @import, which a constructed sheet drops", '@import url("x.css"); #bound{width:50px}'],
  ];
  for (const [what, css] of DROPPED) {
    test(`ADR-0094:D107: ${what} is an error, and no edit sheet is inserted`, async () => {
      const before = await widthOf("#bound");
      const r = await checkAndApplyCss(page, css);
      expect(errorOf(r)).toMatch(/\S/);
      expect(await editSheets()).toEqual([]);
      expect(await widthOf("#bound")).toBe(before);
    });
  }

  test("ADR-0094:D107 named limit: one invalid declaration inside a rule that keeps another is applied (dropped unseen)", async () => {
    unwrap(await checkAndApplyCss(page, "#bound{width:50px;colr:#ff0000}"));
    expect(await widthOf("#bound")).toBe(50);
  });
});

describe("runScriptEdit — the body of an async function, awaited within the budget (ADR-0094:D105 / ADR-0094:D107 / ADR-0094:D109)", () => {
  test("ADR-0094:D105: a script runs in the page and its effect is present once it resolves", async () => {
    unwrap(await runScriptEdit(page, "document.getElementById('bound').textContent = 'edited';", 2000));
    expect(await page.textContent("#bound")).toBe("edited");
  });

  test("ADR-0094:D105: the body is awaited — a write after an await is present when the call returns", async () => {
    unwrap(await runScriptEdit(page, "await new Promise((r) => setTimeout(r, 50)); document.body.dataset.late = '1';", 2000));
    expect(await page.getAttribute("body", "data-late")).toBe("1");
  });

  test("ADR-0094:D107: a script that throws is an error carrying its message, not a throw into the caller", async () => {
    expect(errorOf(await runScriptEdit(page, "throw new Error('edit script boom');", 2000))).toContain("edit script boom");
  });

  test("ADR-0094:D107: a script that rejects is an error carrying its message", async () => {
    expect(errorOf(await runScriptEdit(page, "await new Promise((_, reject) => setTimeout(() => reject(new Error('edit script rejects')), 20));", 2000))).toContain("edit script rejects");
  });

  test("ADR-0094:D107: a script with a syntax error is an error, not a throw into the caller", async () => {
    expect(errorOf(await runScriptEdit(page, "this is not javascript (", 2000))).toMatch(/\S/);
  });

  test("ADR-0094:D107: a script that never settles is an error once the budget passes, and the call returns near the budget", async () => {
    const started = Date.now();
    const r = await runScriptEdit(page, "await new Promise(() => {});", 500);
    const took = Date.now() - started;
    expect(errorOf(r)).toMatch(/\S/);
    expect(took).toBeGreaterThanOrEqual(450);
    expect(took).toBeLessThan(5000);
  });

  test("ADR-0094:D109: the engine gives the script no vocabulary — the page holds no edit helper global before or after it runs", async () => {
    const globals = () => page.evaluate(() => Object.keys(window).filter((k) => /edit/i.test(k)));
    const before = await globals();
    unwrap(await runScriptEdit(page, "document.body.dataset.ran = '1';", 2000));
    expect(await globals()).toEqual(before);
  });
});

describe("edit-page — a CSS edit and a script edit change the computed page the fingerprint reads (ADR-0094:D105 / ADR-0094:D108)", () => {
  test("ADR-0094:D108: a script that restyles an element moves the fingerprint and the computed color", async () => {
    const before = await pageFingerprint(page);
    unwrap(await runScriptEdit(page, "document.getElementById('bound').style.color = 'rgb(0, 128, 0)';", 2000));
    expect(await colorOf("#bound")).toBe("rgb(0, 128, 0)");
    expect(await pageFingerprint(page)).not.toBe(before);
  });
});

test("a typed move actually changes ancestry and rejects ambiguous or cyclic targets", bounded(async () => {
  await page.setContent('<main><button>Go</button></main><aside></aside>');
  const move = { op: "append-to", subject: "trigger", selector: "button", parent: "panel", destination: "aside" } as const;
  expect((await applyChange(page, move)).ok).toBe(true);
  expect(await page.locator("aside > button").count()).toBe(1);
  const moved = await pageFingerprint(page);
  expect((await applyChange(page, move)).ok).toBe(true);
  expect(await pageFingerprint(page)).toBe(moved);
  expect((await applyChange(page, { ...move, selector: "aside", destination: "button" })).ok).toBe(false);
  expect((await applyChange(page, { ...move, destination: "aside, main" })).ok).toBe(false);
  expect((await applyChange(page, { ...move, destination: "article" })).ok).toBe(false);
  await page.setContent('<main><button>Go</button></main><aside></aside>');
  expect((await applyChange(page, { ...move, destination: "aside:empty" })).ok).toBe(false);
  await page.setContent('<main><button>Go</button></main><aside></aside>');
  expect((await applyChange(page, { ...move, selector: "main button" })).ok).toBe(false);
}));

test("mechanical mutations preserve the confirmed menu count and reach direct and nested buttons", bounded(async () => {
  await page.setContent(`<main><button id="direct">A</button><div id="group"><button>B</button></div></main>
    <aside data-design-subject="menu">C</aside><script id="script"></script>`);
  const apply = (selector: string) => applyMechanical(page, { subject: "actions", selector, op: "rename-buttons" });
  for (const selector of ["#direct", "#group"]) expect((await apply(selector)).ok).toBe(true);
  expect(await page.locator('button[aria-label="Changed"]').count()).toBe(2);
  expect((await apply("#missing")).ok).toBe(false);
  const move = await applyMechanical(page, { subject: "nested", selector: "main", op: "add-hook", hook: "menu" });
  expect(move.ok).toBe(true);
  expect(await page.locator('[data-design-subject="menu"]').count()).toBe(1);
  expect(await page.locator("main aside").textContent()).toBe("C");
  expect((await applyMechanical(page, { subject: "copy", selector: "#script", op: "append-text" })).ok).toBe(false);
}));
