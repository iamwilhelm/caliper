// NOTE KTD1 / R52 / ADR-0094:D7 — the precondition probe. Real-browser tests must
// RUN, so a machine without the cached chromium-<revision> build fails here loudly
// instead of every browser suite silently skipping. There is no negative control
// for the launch: a failed launch IS the red gate.
import { expect, test } from "bun:test";
import { closeVerifierBrowser, launchVerifierBrowser } from "./cli/browser-launch";

test("pinned Playwright can launch the cached Chromium build", async () => {
  const browser = await launchVerifierBrowser();
  try {
    expect(browser.version()).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  } finally {
    await closeVerifierBrowser(browser);
  }
});
