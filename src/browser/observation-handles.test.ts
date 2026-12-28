import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { observeInPage, type ObservationResult } from "./page-script";

// Run the same self-contained function Playwright serializes. A count-only
// observation needs no layout, so a disconnected handle is directly observable.
function observe(mixed: boolean, target: "subject" | "inventory" | "neither", shadow = false): ObservationResult {
  const subject = { isConnected: target !== "subject" };
  const inventory = { isConnected: target !== "inventory", querySelectorAll: () => [] };
  const fields = { item: ["resolved_count"] };
  const input = mixed
    ? { fields, selectors: [{ semantic_id: "item", locator: [subject] }, { semantic_id: "other", locator: ".other" }], inventory: [inventory] }
    : { fields, subjects: [{ semantic_id: "item", elements: [subject] }], scope: inventory };
  const document = { querySelectorAll: (query: string) => shadow && query === "*" ? [{ shadowRoot: {} }] : [] };
  return runInNewContext(`(${observeInPage})(input)`, { input, document });
}

for (const mixed of [false, true]) {
  const mode = mixed ? "mixed" : "Playwright-only";
  for (const target of ["subject", "inventory"] as const) {
    test(`${mode} counts connected matches and rejects a detached ${target}`, () => {
      expect(observe(mixed, "neither")).toMatchObject({ subjects: [{ semantic_id: "item", resolved_count: 1 }] });
      expect(observe(mixed, target)).toBe("detached-match");
    });
  }
}

test("an open shadow root requires locator fallback only while the resolved matches are still connected", () => {
  expect(observe(true, "neither", true)).toBe("use-locators");
  expect(observe(true, "subject", true)).toBe("detached-match");
});
