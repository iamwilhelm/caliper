import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { createVerifierContext, createVerifierPage, launchVerifierBrowser, closeVerifierBrowser, closeVerifierContext } from "../cli/browser-launch";
import { controlsBinding, controlHeightRule, manifestRef, programFor, resolved } from "../core/test-support";
import { fieldsFor } from "../core/plan/batch";
import { matchKeys, MatchKind } from "../core/each/keys";
import { evaluateNumericRange } from "../core/operators/numeric-range";
import { OutcomeKind } from "../core/operators/outcome";
import { observeInPage } from "./page-script";
import { pageFingerprint } from "./edit-page";
import { collectSnapshot, needsLocatorBudget } from "./snapshot";
import { installFixtureReadiness } from "../../workflow/fixture-readiness";
import { bounded } from "./test-deadlines";

let browser: Browser;
beforeAll(bounded(async () => { browser = await launchVerifierBrowser(); }));
afterAll(bounded(async () => { await closeVerifierBrowser(browser); }));

test("a geometry and confirmation batch skips unused style and overflow reads", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><b>Next</b><button>Unbound</button></main>');
    await page.evaluate(() => {
      const counts = { styles: 0, overflow: 0 };
      const style = window.getComputedStyle.bind(window);
      Object.assign(window, { counts });
      window.getComputedStyle = (el, pseudo) => { counts.styles++; return style(el, pseudo); };
      Object.defineProperty(document.documentElement, "scrollWidth", {
        get() { counts.overflow++; return document.documentElement.clientWidth + 9; },
      });
    });
    const selectors = [{ semantic_id: "label", locator: "b" }, { semantic_id: "page", locator: "html" }];
    const observe = (fields: Record<string, string[]>) => page.evaluate(observeInPage, { selectors, inventory: "main", fields });
    const selected = await observe({ label: ["rect", "text_content"] });
    if (typeof selected === "string") throw Error(selected);
    expect(selected.subjects[0]!.elements[0]!.text).toEqual({ text_content: "Next" });
    expect(selected.unbound_native_controls).toHaveLength(1);
    expect(await page.evaluate(() => Reflect.get(window, "counts"))).toEqual({ styles: 0, overflow: 0 });

    const measured = await observe({ label: ["font_size"], page: ["overflow_x_excess_px"] });
    if (typeof measured === "string") throw Error(measured);
    expect(measured.subjects[0]!.elements[0]!.computed_style.font_size).toMatch(/px$/);
    expect(measured.subjects[1]!.elements[0]!.overflow_x_excess_px).toBe(9);
    expect(await page.evaluate(() => Reflect.get(window, "counts"))).toEqual({ styles: 1, overflow: 1 });
  } finally {
    await closeVerifierContext(context, browser);
  }
});

test("the browser reads one shared element once, counts without expanding matches and keeps inventory", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><div id="label" style="font-size:13px;color:blue">Title</div><span></span><span></span><button>unbound</button></main>');
    const base = controlsBinding();
    const binding = { ...base, subjects: [...base.subjects, ...["title", "alias", "icons", "unused"].map((semantic_id, i) => ({
      semantic_id, locator: ["#label", "#label", "span", "main"][i]!, expected_cardinality: base.subjects[0]!.expected_cardinality,
    }))] };
    let reads = 0;
    const result = await collectSnapshot(page, { binding, state_id: "default", manifest_ref: manifestRef(),
      readiness: { timeout_ms: 3000 }, fields: { title: ["font_size"], alias: ["font_size", "color"], icons: ["resolved_count"] },
      on_ready: async () => {
        await page.evaluate(() => {
          const rect = Element.prototype.getBoundingClientRect;
          Element.prototype.getBoundingClientRect = function () {
            if (this.id === "label") console.count("label rect");
            return rect.call(this);
          };
        });
        page.on("console", msg => { if (msg.text().startsWith("label rect")) reads++; });
      } });
    if (!result.ok) throw Error(JSON.stringify(result.error));
    const [title, alias, icons] = result.value.subjects;
    expect(result.value.subjects).toHaveLength(3);
    expect(reads).toBe(1);
    expect(title?.elements[0]?.computed_style).toEqual({ font_size: "13px", color: "rgb(0, 0, 255)" });
    expect(alias!.elements).toEqual(title!.elements);
    expect(icons).toMatchObject({ resolved_count: 2, elements: [] });
    expect(result.value.unbound_native_controls).toHaveLength(1);
  } finally {
    await closeVerifierContext(context, browser);
  }
}, 10000);

test("compiled keyed reads retain the exact row keys and distinguish duplicates from missing records", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent(`<main><span class="row" data-design-key="b" title="unused"></span>
      <span class="row" data-design-key="a"></span><span class="row" data-design-key="a"></span><span class="row"></span></main>`);
    const base = controlsBinding();
    const key = { table: "items", field: ["id"] };
    const binding = { ...base, subjects: [...base.subjects, {
      semantic_id: "row", locator: ".row", key, expected_cardinality: base.subjects[0]!.expected_cardinality,
    }] };
    const fields = fieldsFor(programFor([controlHeightRule()], { binding }), "default", { w: 375, h: 812 }, 16);
    const snap = await collectSnapshot(page, { binding, state_id: "default", manifest_ref: manifestRef(), fields, readiness: { timeout_ms: 2000 } });
    if (!snap.ok) throw Error(JSON.stringify(snap.error));
    const rows = snap.value.subjects.find(s => s.semantic_id === "row")?.elements ?? [];
    expect(rows).toHaveLength(4);
    const result = matchKeys("row", rows, [{ id: "a" }, { id: "b" }], key);
    expect(result.matches.map(m => m.kind)).toEqual([MatchKind.Matched, MatchKind.Ambiguous, MatchKind.Ambiguous, MatchKind.Missing]);
    expect(rows[0]!.attributes).toEqual({ "data-design-key": "b" });
  } finally {
    await closeVerifierContext(context, browser);
  }
});

test("CSS readiness follows a replacement node that keeps moving after acknowledgement", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><button data-subject="control">Submit</button></main>');
    await page.evaluate(() => {
      window.__caliperReady = ({ generation }) => generation;
      const control = document.querySelector("button")!;
      const rect = control.getBoundingClientRect.bind(control);
      control.getBoundingClientRect = () => {
        const next = control.cloneNode(true) as HTMLElement;
        const move = () => {
          next.style.width = next.style.width === "91px" ? "105px" : "91px";
          requestAnimationFrame(move);
        };
        requestAnimationFrame(() => { control.replaceWith(next); move(); });
        control.getBoundingClientRect = rect;
        return rect();
      };
    });
    const result = await collectSnapshot(page, { binding: controlsBinding(), state_id: "default", manifest_ref: manifestRef(),
      readiness: { timeout_ms: 600 }, fields: { control: ["rect.width"] } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.diagnostics[0]?.code).toBe("readiness-stability");
  } finally {
    await closeVerifierContext(context, browser);
  }
});

for (const change of ["late mount", "connected replacement", "settled replacement"] as const) {
  test(`Playwright readiness samples the new match after a ${change}`, async () => {
    const context = await createVerifierContext(browser);
    try {
      const page = await createVerifierPage(context, browser);
      await page.setContent('<main><button data-subject="control">Submit</button></main>');
      await page.evaluate(change => {
        window.__caliperReady = ({ generation }) => generation;
        const control = document.querySelector("button")!;
        const old = document.createElement("div");
        old.dataset.subject = "answer";
        if (change !== "late mount") control.after(old);
        const rect = control.getBoundingClientRect.bind(control);
        // Trigger the change on the first sampled frame, after locator resolution.
        control.getBoundingClientRect = () => {
          control.getBoundingClientRect = rect;
          requestAnimationFrame(() => {
            const next = old.cloneNode() as HTMLElement;
            next.style.position = "absolute";
            if (change === "settled replacement") old.remove();
            else delete old.dataset.subject;
            control.after(next);
            const move = () => {
              next.style.width = next.style.width === "91px" ? "105px" : "91px";
              requestAnimationFrame(move);
            };
            if (change !== "settled replacement") move();
            else next.style.width = "120px";
          });
          return rect();
        };
      }, change);
      const base = controlsBinding();
      const binding = { ...base, subjects: base.subjects.map(s => ({ ...s, locator: "css=" + s.locator })) };
      const result = await collectSnapshot(page, { binding, state_id: "default", manifest_ref: manifestRef(),
        readiness: { timeout_ms: 750 }, fields: { answer: ["rect.width"] } });
      expect(await page.locator('[data-subject="answer"]').count()).toBe(1);
      if (change === "settled replacement") {
        if (!result.ok) throw Error(JSON.stringify(result.error));
        expect(result.value.subjects[0]?.elements[0]?.rect.width).toBe(120);
      } else {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.diagnostics[0]?.code).toBe("readiness-stability");
      }
    } finally {
      await closeVerifierContext(context, browser);
    }
  });
}

test("a single CSS batch shares layout and style reads across clipped labels and their container", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main style="overflow:hidden"><i>A</i><i>B</i><button>Unbound</button></main>');
    const base = controlsBinding();
    const binding = { ...base, subjects: ["main", "i", "i"].map((locator, i) =>
      ({ semantic_id: ["box", "labels", "alias"][i]!, locator, expected_cardinality: base.subjects[0]!.expected_cardinality })) };
    const locators: string[] = [];
    const locator = page.locator.bind(page);
    page.locator = (query, opts) => { locators.push(query); return locator(query, opts); };
    const result = await collectSnapshot(page, { binding: { ...binding, states: binding.states.map(s => ({
      ...s, confirmation: { subject: "box", count: 1 },
    })), actions: [] }, state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 },
      fields: { box: ["rect"], labels: ["text"], alias: ["show"] },
      on_ready: () => page.evaluate(() => {
        const box = document.querySelector("main")!;
        const rect = box.getBoundingClientRect.bind(box);
        const style = window.getComputedStyle.bind(window);
        const query = document.querySelectorAll.bind(document);
        const counts = { rects: 0, styles: 0, selectors: 0, media: 0 };
        Object.assign(window, { counts });
        box.getBoundingClientRect = () => { counts.rects++; return rect(); };
        window.getComputedStyle = (el, pseudo) => { if (el === box && !pseudo) counts.styles++; return style(el, pseudo); };
        document.querySelectorAll = ((q: string) => { if (q === "i") counts.selectors++; return query(q); }) as typeof document.querySelectorAll;
        const media = window.matchMedia.bind(window);
        window.matchMedia = q => { counts.media++; return media(q); };
      }) });
    if (!result.ok) throw Error(JSON.stringify(result.error));
    expect(result.value.unbound_native_controls).toHaveLength(1);
    expect(result.value.subjects[1]!.elements.map(e => e.text.text_content)).toEqual(["A", "B"]);
    expect(await page.evaluate(() => Reflect.get(window, "counts"))).toEqual({ rects: 1, styles: 1, selectors: 1, media: 1 });
    expect(locators).toEqual([]);
  } finally {
    await closeVerifierContext(context, browser);
  }
});

test("a mixed selector batch keeps CSS in the renderer and shares aliases with Playwright", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><button data-subject="control"><svg><path d="M0 0 L8 8"/></svg></button><button>unbound</button><div id="host"></div></main>');
    await page.evaluate(() => { window.__caliperReady = ({ generation }) => generation; });
    const base = controlsBinding();
    const chain = "svg >> nth=0 >> path";
    const extra = [chain, "path", chain, ".shadow", ...Array.from({ length: 100 }, (_, i) => `.missing-${i}`)];
    const binding = controlsBinding({ subjects: [...base.subjects, ...extra.map((locator, i) =>
      ({ semantic_id: `mark-${i}`, locator, expected_cardinality: base.subjects[0]!.expected_cardinality }))] });
    const options = { binding, state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 3000 } };
    const calls: string[] = [];
    const locator = page.locator.bind(page);
    page.locator = (query, opts) => { calls.push(query); return locator(query, opts); };
    const mixed = await collectSnapshot(page, options);
    if (!mixed.ok) throw Error(JSON.stringify(mixed.error));
    // Only the Playwright chain needs resolutions bracketing sampling and observation.
    expect(calls).toEqual([chain, chain, chain, chain]);
    expect(mixed.value.subjects.map(s => s.semantic_id)).toEqual(binding.subjects.map(s => s.semantic_id));
    expect(mixed.value.subjects.slice(base.subjects.length, base.subjects.length + 4).map(s => s.resolved_count)).toEqual([1, 1, 1, 0]);
    expect(mixed.value.unbound_native_controls).toHaveLength(1);
    const allLocators = await collectSnapshot(page, { ...options, binding: { ...binding,
      subjects: binding.subjects.map(s => s.locator === chain ? s : { ...s, locator: "css=" + s.locator }),
      native_control_inventory: { scope_locator: "css=main" },
    } });
    if (!allLocators.ok) throw Error(JSON.stringify(allLocators.error));
    expect(allLocators.value.subjects).toEqual(mixed.value.subjects);
    expect(allLocators.value.unbound_native_controls).toEqual(mixed.value.unbound_native_controls);

    await page.evaluate(() => { document.querySelector("#host")!.attachShadow({ mode: "open" }).innerHTML = '<b class="shadow">inside</b>'; });
    calls.length = 0;
    const shadow = await collectSnapshot(page, { ...options, observe_subjects: ["mark-3"] });
    if (!shadow.ok) throw Error(JSON.stringify(shadow.error));
    expect(shadow.value.subjects[0]?.resolved_count).toBe(1);
    expect(calls).toContain(".shadow");
  } finally {
    await closeVerifierContext(context, browser);
  }
}, 10000);

for (const changed of ["native", "locator"] as const) {
  test(`mixed readiness rechecks a still-connected ${changed} match during locator resolution`, async () => {
    const context = await createVerifierContext(browser);
    try {
      const page = await createVerifierPage(context, browser);
      await page.setContent('<main><button data-subject="control"></button><i class="target">first</i><i>second</i></main>');
      await page.evaluate(() => { window.__caliperReady = ({ generation }) => generation; });
      const engine = changed === "native" ? "css=main" : "css=.target";
      const base = controlsBinding();
      const binding = controlsBinding({ subjects: [...base.subjects,
        { ...base.subjects[0]!, semantic_id: "chain", locator: engine },
        { ...base.subjects[0]!, semantic_id: "native", locator: changed === "native" ? ".target" : "main" },
      ] });
      const locator = page.locator.bind(page);
      let calls = 0;
      let readyAt = 0;
      page.locator = (query, opts) => {
        const current = locator(query, opts);
        if (query !== engine) return current;
        const resolve = current.elementHandles.bind(current);
        current.elementHandles = async () => {
          if (++calls === 2) await page.evaluate(() => { for (const el of document.querySelectorAll("i")) el.classList.toggle("target"); });
          return resolve();
        };
        return current;
      };
      const result = await collectSnapshot(page, { binding, state_id: "default", manifest_ref: manifestRef(),
        readiness: { timeout_ms: 2000 }, on_ready: async () => { readyAt = calls; } });
      if (!result.ok) throw Error(JSON.stringify(result.error));
      expect(readyAt).toBeGreaterThanOrEqual(3);
      const id = changed === "native" ? "native" : "chain";
      expect(result.value.subjects.find(s => s.semantic_id === id)?.elements[0]?.text.text_content).toBe("second");
    } finally {
      await closeVerifierContext(context, browser);
    }
  });
}

for (const change of ["detach", "retarget"] as const) test(`a locator cannot ${change} after resolving a still-sampled match`, async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><button data-subject="control">First</button></main>');
    const base = controlsBinding();
    const binding = controlsBinding({ subjects: base.subjects.map(s => s.semantic_id === "control" ? { ...s, locator: "css=.target" } : s) });
    await page.evaluate(() => {
      document.querySelector("button")!.className = "target";
      document.querySelector("main")!.insertAdjacentHTML("beforeend", "<button>Second</button>");
    });
    let resolutions = 0;
    const result = await collectSnapshot(page, { binding, state_id: "default", manifest_ref: manifestRef(),
      fields: { control: ["resolved_count"] }, readiness: { timeout_ms: 2000 },
      on_ready: async () => {
        const locator = page.locator.bind(page);
        page.locator = (query, options) => {
          const current = locator(query, options);
          if (query !== "css=.target") return current;
          const resolve = current.elementHandles.bind(current);
          current.elementHandles = async () => {
            const matches = await resolve();
            if (++resolutions === 1) await page.evaluate(change => {
              if (change === "retarget") {
                for (const button of document.querySelectorAll("button")) button.classList.toggle("target");
                return;
              }
              document.querySelector("button")!.outerHTML = '<button data-subject="control">Second</button>';
            }, change);
            return matches;
          };
          return current;
        };
      } });
    if (change === "detach") expect(resolutions).toBe(1);
    expect(result).toMatchObject({ ok: false, error: {
      reason: "state-unreachable", page_disposition: "reuse", diagnostics: [{ code: "detached-match" }],
    } });
  } finally {
    await closeVerifierContext(context, browser);
  }
});

test("a stalled edit fingerprint discards the page before observation", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><button data-subject="control">Submit</button></main>');
    const result = await collectSnapshot(page, { binding: controlsBinding(), state_id: "default", manifest_ref: manifestRef(),
      readiness: { timeout_ms: 1000 }, on_ready: () => new Promise<void>(() => {}) });
    if (result.ok) throw Error("captured without a fingerprint");
    expect(result.error.page_disposition).toBe("discard");
    expect(result.error.diagnostics[0]?.message).toContain("page fingerprint");
  } finally {
    await closeVerifierContext(context, browser);
  }
}, 10000);

test("the batch retains order, missing subjects, custom values and inventory, then falls back for open shadow roots and locator engines", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent(`<main><button data-subject="control" style="--token: sky">
      <svg width="12" height="8"><path d="M0 0 L6 6 L12 0"/></svg></button>
      <button>unbound</button><div id="host"></div></main>`);
    const base = controlsBinding();
    const binding = { ...base, subjects: [...base.subjects, ...["#host", ".missing", ".shadow"].map((locator) =>
      ({ semantic_id: locator.slice(1), locator, expected_cardinality: base.subjects[0]!.expected_cardinality }))] };
    const options = { binding, state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 3000 },
      custom_property_reads: { control: ["--token"] } };
    const locators: string[] = [];
    const locator = page.locator.bind(page);
    page.locator = (query, options) => { locators.push(query); return locator(query, options); };
    const batch = await collectSnapshot(page, options);
    if (!batch.ok) throw Error(JSON.stringify(batch.error));
    // Inventory and bound subjects are resolved together in the same native CSS batch.
    expect(locators).toEqual([]);
    expect(batch.value.subjects.map((s) => s.semantic_id)).toEqual(binding.subjects.map((s) => s.semantic_id));
    expect(batch.value.subjects.at(-1)?.resolved_count).toBe(0);
    expect(batch.value.subjects[0]?.elements[0]?.custom_properties?.["--token"]).toMatchObject({ value: "sky" });
    expect(batch.value.unbound_native_controls).toHaveLength(1);

    const solo = await collectSnapshot(page, { ...options, binding: { ...binding, subjects: binding.subjects.map((s) =>
      ({ ...s, locator: "css=" + s.locator })) } });
    if (!solo.ok) throw Error(JSON.stringify(solo.error));
    expect(solo.value.subjects).toEqual(batch.value.subjects);
    expect(locators).toContain("css=#host");

    await page.evaluate(() => {
      document.querySelector("#host")!.attachShadow({ mode: "open" }).innerHTML = '<b class="shadow">text</b>';
      document.querySelector("svg")!.style.opacity = "0";
    });
    const projected = await collectSnapshot(page, { ...options, observe_subjects: ["control", "shadow"] });
    if (!projected.ok) throw Error(JSON.stringify(projected.error));
    expect(projected.value.subjects.map((s) => s.resolved_count)).toEqual([1, 1]);
    expect(projected.value.unbound_native_controls).toEqual(batch.value.unbound_native_controls);
    const withoutControl = await collectSnapshot(page, { ...options, observe_subjects: ["shadow"] });
    if (!withoutControl.ok) throw Error(JSON.stringify(withoutControl.error));
    expect(withoutControl.value.subjects.map((s) => s.semantic_id)).toEqual(["shadow"]);
    expect(withoutControl.value.unbound_native_controls).toEqual(batch.value.unbound_native_controls);
    const drawn = resolved(controlHeightRule({ expected: { measurement: "drawn_marks", unit: "count", min: 1, tolerance: 0 } }));
    expect(evaluateNumericRange(drawn, batch.value).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluateNumericRange(drawn, projected.value).kind).toBe(OutcomeKind.Violated);
    const old = JSON.parse(JSON.stringify(batch.value));
    delete old.subjects[0].elements[0].drawn_marks;
    expect(evaluateNumericRange(drawn, old).kind).toBe(OutcomeKind.Unavailable);
  } finally {
    await closeVerifierContext(context, browser);
  }
}, 15000);

for (const change of ["remount", "unmount", "track", "replace", "inventory"] as const) {
  test(`a capture cannot inherit stale readiness after ${change}`, async () => {
    const context = await createVerifierContext(browser);
    try {
      const page = await createVerifierPage(context, browser);
      await page.setContent('<main><button data-subject="control">Ready</button></main>');
      const target = await page.evaluateHandle(() => window);
      const fixture = await page.evaluateHandle(installFixtureReadiness, target);
      if (change === "remount" || change === "unmount") await page.evaluate(change => {
        window.__caliperReady = ({ generation }) => {
          requestAnimationFrame(() => {
            if (change === "remount") window.__caliperReady = () => new Promise(() => {});
            else delete window.__caliperReady;
            document.querySelector("button")!.textContent = "Pending";
          });
          return generation;
        };
      }, change);
      const result = await collectSnapshot(page, {
        binding: controlsBinding(), state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 },
        on_ready: () => fixture.evaluate((fixture, change) => {
          if (change === "track") void fixture.track(() => new Promise(() => {}));
          if (change === "replace") document.querySelector("button")!.outerHTML = '<button data-subject="control">Pending</button>';
          if (change === "inventory") {
            const scope = document.querySelector("main")!;
            const replacement = document.createElement("main");
            replacement.append(...scope.childNodes);
            scope.replaceWith(replacement);
          }
        }, change),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(["readiness-application", "detached-match"]).toContain(result.error.diagnostics[0]?.code);
    } finally {
      await closeVerifierContext(context, browser);
    }
  });
}

test("one unsupported CSS expression leaves the rest of the capture in the renderer", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><button><svg><path/></svg></button></main>');
    await page.evaluate(() => { window.__caliperReady = ({ generation }) => generation; });
    const nested = "button:has(svg:has(path))";
    const base = controlsBinding();
    const subjects = [nested, nested, "svg", "path"].map((locator, i) => ({
      semantic_id: "shape-" + i, locator, expected_cardinality: base.subjects[0]!.expected_cardinality,
    }));
    const binding = controlsBinding({ subjects: [...base.subjects, ...subjects] });
    const calls: string[] = [];
    const locator = page.locator.bind(page);
    page.locator = (query, opts) => { calls.push(query); return locator(query, opts); };
    for (const count of [1, 0]) {
      const result = await collectSnapshot(page, { binding, state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 3000 } });
      if (!result.ok) throw Error(JSON.stringify(result.error));
      expect(result.value.subjects.slice(-4).map(s => s.resolved_count)).toEqual([count, count, 1, count]);
      expect(calls.splice(0)).toEqual([nested, nested, nested, nested]);
      await page.evaluate(() => document.querySelector("path")?.remove());
    }
  } finally {
    await closeVerifierContext(context, browser);
  }
});

test("a nested :has query reserves the Playwright locator budget", () => {
  const base = controlsBinding();
  expect(needsLocatorBudget(base)).toBe(false);
  const locator = "button:has(svg:not(.hidden):has(path))";
  expect(needsLocatorBudget(controlsBinding({ subjects: [{ ...base.subjects[0]!, locator }] }))).toBe(true);
  expect(needsLocatorBudget(controlsBinding({ native_control_inventory: { scope_locator: locator } }))).toBe(true);
});

test("only a successful guarded observation publishes its after-edit fingerprint", async () => {
  const context = await createVerifierContext(browser);
  try {
    const page = await createVerifierPage(context, browser);
    await page.setContent('<main><button data-subject="control">Ready</button></main>');
    await page.evaluate(() => { window.__caliperReady = ({ generation }) => generation; });
    const published: string[] = [];
    for (const change of ["during-read", "after-read", "none"]) {
      let rejected = false;
      const result = await collectSnapshot(page, {
        binding: controlsBinding(), state_id: "default", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 },
        on_ready: async guard => {
          if (change === "during-read") await page.evaluate(() => { delete window.__caliperReady; });
          const print = await pageFingerprint(page, guard).catch(error => {
            rejected = true;
            throw error;
          });
          if (change === "after-read") await page.evaluate(() => { delete window.__caliperReady; });
          return () => { published.push(print); };
        },
      });
      expect(rejected).toBe(change === "during-read");
      expect(result.ok).toBe(change === "none");
      expect(published).toHaveLength(change === "none" ? 1 : 0);
      await page.evaluate(() => { window.__caliperReady = ({ generation }) => generation; });
    }
  } finally {
    await closeVerifierContext(context, browser);
  }
});
