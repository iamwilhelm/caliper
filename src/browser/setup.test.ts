import { expect, test } from "bun:test";
import type { SetupInstruction } from "../core/dvl/setup";
import { preparePage } from "./setup";
import type { Page } from "playwright";

test("setup restores motion before the next step, on failure and before verification", async () => {
  const { launchVerifierBrowser, closeVerifierBrowser } = await import("../cli/browser-launch");
  const browser = await launchVerifierBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<button onclick="this.textContent += matchMedia('(prefers-reduced-motion: reduce)').matches ? 'R' : 'N'"></button>`);
    const normal = { kind: "click", target: { first: false, locator: "button" }, line: 1, guards: [] } as const;
    const reduced = { ...normal, motion: "reduce" } as const;
    const prepare = (...steps: SetupInstruction[]) => preparePage(page, steps, 1500, () => {}, () => {});
    const preference = () => page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    expect((await prepare(reduced, normal, reduced)).ok).toBeTrue();
    expect(await page.locator("button").textContent()).toBe("RNR");
    expect(await preference()).toBeFalse();
    const failure = await prepare({ ...reduced, target: { first: false, locator: "bad[" } });
    expect(failure.ok).toBeFalse();
    expect(await preference()).toBeFalse();
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect((await prepare(reduced)).ok).toBeTrue();
    expect(await preference()).toBeTrue();
  } finally {
    await closeVerifierBrowser(browser);
  }
});

test("moving setup targets settle before a real locator click without bypassing actionability", async () => {
  const calls: string[] = [];
  const locator = {
    evaluateAll: async () => { calls.push("positions"); },
    click: async (options: { timeout: number; force?: boolean }) => {
      expect(options.force).toBeUndefined();
      expect(options.timeout).toBeLessThanOrEqual(1000);
      calls.push("click");
    },
  };
  const page = { locator: () => locator } as unknown as Page;
  const result = await preparePage(page, [{ kind: "click", line: 1, guards: [], target: { first: false, locator: "button" } }], 1000, () => {}, () => {});
  expect(result.ok).toBe(true);
  expect(calls).toEqual(["positions", "click"]);
});

test("restore the outer origin while preserving the independently scrolled list", async () => {
  const { launchVerifierBrowser, closeVerifierBrowser } = await import("../cli/browser-launch");
  const browser = await launchVerifierBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="outer" style="height:200px;overflow:auto"><div style="height:400px"><div id="list" style="height:100px;overflow:auto"><div style="height:300px"></div></div></div></div>');
    const shift = () => page.evaluate(() => {
      document.querySelector("#outer")!.scrollTop = 68;
      document.querySelector("#list")!.scrollTop = 48;
    });
    const position = () => page.evaluate(() => ["#outer", "#list"].map(s => document.querySelector(s)!.scrollTop));
    const origin = { kind: "scroll", position: "origin", target: { first: false, locator: "#outer" }, line: 1, guards: [] } as const;
    await shift();
    expect(await position()).toEqual([68, 48]);
    const saved: SetupInstruction[] = [];
    expect((await preparePage(page, [origin], 1000, () => {}, step => saved.push(step))).ok).toBeTrue();
    expect(await position()).toEqual([0, 48]);
    await shift();
    expect((await preparePage(page, saved, 1000, () => {}, "restore")).ok).toBeTrue();
    expect(await position()).toEqual([0, 48]);
    // A pending focus change can move the outer scroller on the next frame.
    const moveAfterScroll = (once: boolean) => page.locator("#outer").evaluate((el, once) => {
      el.addEventListener("scroll", () => {
        if (el.scrollTop === 0) el.scrollTop = 44;
      }, { once });
    }, once);
    async function displaceNextScroll() {
      await shift();
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
      await moveAfterScroll(true);
    }
    await displaceNextScroll();
    expect((await preparePage(page, [origin], 1000, () => {}, () => {})).ok).toBeTrue();
    expect(await position()).toEqual([0, 48]);
    // A disabled hold is released once. It cannot reassert itself against
    // a new layout that has taken over scroll positioning.
    const inactive = { ...origin, guards: [{ kind: "below", width: 768 }] } as const;
    await displaceNextScroll();
    expect((await preparePage(page, [inactive], 1000, () => {}, "restore")).ok).toBeFalse();
    expect(await position()).toEqual([44, 48]);
    await moveAfterScroll(false);
    await shift();
    expect((await preparePage(page, saved, 1000, () => {}, "restore")).ok).toBeFalse();
    expect(await position()).toEqual([44, 48]);
    await page.locator("#outer").evaluate(el => el.remove());
    expect((await preparePage(page, saved, 150, () => {}, "restore")).ok).toBeFalse();
  } finally {
    await closeVerifierBrowser(browser);
  }
});
