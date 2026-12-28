import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { closeVerifierBrowser, launchVerifierBrowser } from "../cli/browser-launch";
import { controlsBinding } from "../core/test-support";
import type { Binding } from "../core/schema/binding-schema";
import { performAction } from "./transition";
import { bounded } from "./test-deadlines";

let browser: Browser;
let page: Page;

beforeAll(bounded(async () => {
  browser = await launchVerifierBrowser();
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(`
    <main>
      <button data-subject="control">rule</button>
      <div data-subject="rest">rest</div>
    </main>
    <script>
      const control = document.querySelector('[data-subject="control"]');
      control.addEventListener('mouseenter', () => document.body.dataset.preview = 'rule');
      control.addEventListener('mouseleave', () => document.body.dataset.preview = 'none');
    </script>
  `);
}));

afterAll(bounded(async () => {
  await closeVerifierBrowser(browser);
}));

const binding = {
  ...controlsBinding(),
  subjects: [
    ...controlsBinding().subjects,
    { semantic_id: "rest", locator: '[data-subject="rest"]', expected_cardinality: { kind: "one" } },
  ],
  actions: [
    { action_id: "hover-rule", action: { kind: "hover", subject: "control" }, expected_after_state: "advanced" },
    { action_id: "leave-rule", action: { kind: "hover", subject: "rest" }, expected_after_state: "default" },
  ],
} as unknown as Binding;

describe("performAction — real Playwright hover pipeline", () => {
  test("moves the real pointer onto the declared subject and then away to produce enter and leave", async () => {
    const entered = await performAction(page, binding, binding.actions[0]!, 3000);
    expect(entered.ok).toBe(true);
    expect(await page.locator("body").getAttribute("data-preview")).toBe("rule");

    const left = await performAction(page, binding, binding.actions[1]!, 3000);
    expect(left.ok).toBe(true);
    expect(await page.locator("body").getAttribute("data-preview")).toBe("none");
  });
});

