// Derived independently from CRPS-0496 R2–R9 and T1–T15; real served controls reject
// host-duration, hidden-DOM, synthetic-input and late-screenshot substitutes.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { closeVerifierBrowser, closeVerifierContext, createVerifierContext, createVerifierPage, launchVerifierBrowser } from "../cli/browser-launch";
import { ActionKind, type Binding } from "../core/schema/binding-schema";
import { UnverifiedReason } from "../core/enums";
import { awaitScenarioReadiness, performMeasuredAction, type InteractionReceipt } from "./interaction";
import { serveTimingFixture, timingBinding, visibleDone, visiblePending, type TimingFixture } from "./interaction-test-support";
import { captureTransition } from "./transition";
import { observeInPage } from "./page-script";
import { detectStates, throwIfPageDeadline } from "../cli/collect-page";
import { runMatrix, uniformMatrixPlan, type MatrixDriver } from "../cli/matrix";
import { manifestRef } from "../core/test-support";
import { bounded } from "./test-deadlines";

let browser: Browser;
let context: BrowserContext;
let page: Page;
let server: ReturnType<typeof serveTimingFixture>;
beforeAll(bounded(async () => { browser = await launchVerifierBrowser(); server = serveTimingFixture(); }));
afterAll(bounded(async () => { server.stop(); await closeVerifierBrowser(browser); }));
beforeEach(bounded(async () => { context = await createVerifierContext(browser, { viewport: { width: 375, height: 812 } }); page = await createVerifierPage(context, browser); }));
afterEach(bounded(async () => { await closeVerifierContext(context, browser); }));

async function ready(options: TimingFixture = {}, kind = ActionKind.Click) {
  const binding = timingBinding(kind);
  await page.goto(server.url(options, kind === ActionKind.Hover ? "hover" : kind === ActionKind.Keys ? "keys" : "click"));
  if (kind === ActionKind.Keys) await page.locator("#control").focus();
  const result = await awaitScenarioReadiness(page, binding, 1000);
  if (!result.ok) throw new Error(`healthy ready signal failed: ${JSON.stringify(result.error)}`);
  return { binding, generation: result.value.generation };
}
async function measure(binding: ReturnType<typeof timingBinding>, generation: string) {
  return performMeasuredAction(page, binding, binding.actions[0]!, { scenario_generation: generation, require_timing: true, dispatch_timeout_ms: 1000 });
}
function assertPrompt(receipt: InteractionReceipt, kind: ActionKind, generation: string) {
  expect(receipt.kind).toBe("visible-response");
  if (receipt.kind !== "visible-response") throw new Error("enabled input requires visible evidence");
  expect(receipt.input).toMatchObject({ trusted: true, action_id: "advance", generation, input_kind: kind });
  expect(receipt.input.viewport).toEqual({ w: 375, h: 812 });
  expect(receipt.response_ms).toBe(receipt.response_at_ms - receipt.input.input_at_ms);
  expect(receipt.response_ms).toBeGreaterThan(0);
  expect(receipt.response_ms).toBeLessThanOrEqual(150);
  expect(receipt.ceiling_ms).toBe(150);
  expect(receipt.ideal_met).toBe(receipt.response_ms <= 100);
}
const codeOf = (result: Awaited<ReturnType<typeof measure>>): string[] => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("violating fixture must fail");
  expect(result.error.reason).not.toBe(UnverifiedReason.ProducerUnavailable);
  expect(result.error.page_disposition).toBe("reuse");
  return result.error.diagnostics.map((diagnostic: { code: string }) => diagnostic.code);
};

describe("interaction — ready generation and real input", () => {
  test("a real pending protocol readiness aborts the matrix, releases its owner and permits a fresh context", async () => {
    const binding = timingBinding();
    const evaluate = page.evaluate.bind(page);
    let stallApplied = false;
    let confirmations = 0;
    let captures = 0;
    let inputs = 0;
    let readyObservation: Awaited<ReturnType<typeof awaitScenarioReadiness>> | undefined;
    // Real CDP evaluation awaits a declared unresolved browser promise; no injected failure result.
    page.evaluate = (() => { stallApplied = true; return evaluate(() => new Promise<never>(() => {})); }) as typeof page.evaluate;
    const driver: MatrixDriver = {
      async newContext() {},
      async goto() { await page.goto(server.url()); },
      async setViewportSize(viewport) { await page.setViewportSize({ width: viewport.w, height: viewport.h }); },
      async setTextSize() {},
      async detectStates() { return detectStates(page, binding, 100); },
      async driveAction() {
        const ready = await awaitScenarioReadiness(page, binding, 25);
        readyObservation = ready;
        if (!ready.ok) throwIfPageDeadline(ready.error, 25);
        inputs++;
      },
      async awaitRequestedState() { confirmations++; },
      async capture() { captures++; return { wall_ms: 1 }; },
      async captureTransition() { captures++; },
      // SIS-1818: MatrixDriver's step members; this double holds no step.
      async runStep() { throw new Error("this double declares no data-change or scroll step"); }, async loadIdentity() { return 0; }, async holdScroll() { return { ok: true as const, value: undefined }; },
    };
    try {
      const result = await runMatrix(uniformMatrixPlan({ binding, states: ["advanced"], viewports: [{ w: 375, h: 812 }], transitions: [], document: { fixture_id: "faithful" } }), driver);
      expect(result.ok).toBe(false);
      expect(stallApplied).toBe(true);
      // Assertions live outside runMatrix's error-catching boundary, so their failures cannot
      // masquerade as the expected lane failure.
      expect(readyObservation).toBeDefined();
      expect(readyObservation!.ok).toBe(false);
      if (readyObservation && !readyObservation.ok) {
        expect(readyObservation.error.reason).toBe(UnverifiedReason.ProducerUnavailable);
        expect(readyObservation.error.page_disposition).toBe("discard");
      }
      expect({ inputs, confirmations, captures }).toEqual({ inputs: 0, confirmations: 0, captures: 0 });
      // Library code reports lifetime; only this driver owner closes its own context.
      expect(page.isClosed()).toBe(false);
    } finally {
      page.evaluate = evaluate;
      await closeVerifierContext(context, browser);
    }
    expect(page.isClosed()).toBe(true);
    expect(browser.contexts()).not.toContain(context);
    const freshContext = await createVerifierContext(browser, { viewport: { width: 375, height: 812 } });
    try {
      const fresh = await createVerifierPage(freshContext, browser);
      await fresh.goto(server.url());
      const ready = await awaitScenarioReadiness(fresh, binding, 1000);
      if (!ready.ok) throw new Error(JSON.stringify(ready.error));
      const response = await performMeasuredAction(fresh, binding, binding.actions[0]!, { scenario_generation: ready.value.generation, require_timing: true, dispatch_timeout_ms: 1000 });
      if (!response.ok) throw new Error(JSON.stringify(response.error));
      assertPrompt(response.value, ActionKind.Click, ready.value.generation);
    } finally { await closeVerifierContext(freshContext, browser); }
  });
  for (const kind of [ActionKind.Click, ActionKind.Hover, ActionKind.Keys]) {
    test(`${kind} reaches prompt rendered terminal evidence from the earliest trusted event`, async () => {
      const { binding, generation } = await ready({}, kind);
      const result = await measure(binding, generation);
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      assertPrompt(result.value, kind, generation);
      if (result.value.kind !== "visible-response") return;
      expect(result.value.response_kind).toBe("terminal");
      expect(result.value.visible).toEqual(visibleDone);
      expect(result.value.response_ms).toBeLessThanOrEqual(100);
      const eventKind = result.value.input.event_kind;
      const events = await page.evaluate(() => (window as unknown as { fixtureEvidence: { inputs: { type: string; trusted: boolean; at: number; delivered_at: number; ready: boolean }[] } }).fixtureEvidence.inputs);
      const first = events.find((event) => event.trusted && event.type === eventKind);
      expect(first?.ready).toBe(true);
      // Native event origin is earlier than delivery when the browser schedules input; do not
      // subtract that interval or assume a 5ms delivery tolerance.
      expect(first!.at).toBe(result.value.input.input_at_ms);
      expect(result.value.input.input_at_ms).toBeLessThanOrEqual(first!.delivered_at);
      const frame = await page.evaluate(() => (window as unknown as { fixtureEvidence: { frame_after_mutation: number | null } }).fixtureEvidence.frame_after_mutation);
      expect(frame).not.toBeNull();
      expect(result.value.response_at_ms).toBeGreaterThanOrEqual(frame!);
    });
  }
  test("document load waits for application-owned handler attachment before dispatch", async () => {
    const { binding, generation } = await ready({ readyDelay: 300 });
    const result = await measure(binding, generation);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    assertPrompt(result.value, ActionKind.Click, generation);
    expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { inputs: { ready: boolean }[] } }).fixtureEvidence.inputs.every((event) => event.ready))).toBe(true);
  });
  test("missing hydration signal expires without input", async () => {
    const binding = timingBinding();
    await page.goto(server.url({ neverReady: true }));
    const result = await awaitScenarioReadiness(page, { ...binding, scenario_readiness: { ...binding.scenario_readiness!, timeout_ms: 50 } }, 200);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.diagnostics.map((d: { code: string }) => d.code)).toContain("scenario-not-ready");
    expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { inputs: unknown[] } }).fixtureEvidence.inputs)).toEqual([]);
  });
  test("unready and remounted generations cannot dispatch a timed action", async () => {
    const { binding, generation } = await ready();
    await page.goto(server.url());
    expect(codeOf(await measure(binding, generation))).toContain("scenario-not-ready");
    expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { inputs: unknown[] } }).fixtureEvidence.inputs)).toEqual([]);
  });
  test("a failed action cannot rearm its document and credit an earlier delayed completion", async () => {
    const { binding, generation } = await ready({ responseDelay: 320 });
    const first = await measure(binding, generation);
    const firstCodes = codeOf(first);
    expect(firstCodes.some((code) => code === "response-too-late" || code === "response-unobserved")).toBe(true);
    const inputs = await page.evaluate(() => (window as unknown as { fixtureEvidence: { inputs: unknown[] } }).fixtureEvidence.inputs.length);
    const rearmed = await awaitScenarioReadiness(page, binding, 1000);
    expect(rearmed.ok).toBe(false);
    if (!rearmed.ok) expect(rearmed.error.reason).not.toBe(UnverifiedReason.ProducerUnavailable);
    expect(codeOf(await measure(binding, generation))).toContain("scenario-not-ready");
    expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { inputs: unknown[] } }).fixtureEvidence.inputs.length)).toBe(inputs);
    await page.locator("body.advanced").waitFor({ timeout: 1000 });
    expect(first.ok).toBe(false);
    // Fresh navigation owns a new generation and still accepts a genuinely healthy action.
    const next = await ready();
    expect(next.generation).not.toBe(generation);
    const healthy = await measure(next.binding, next.generation);
    if (!healthy.ok) throw new Error(JSON.stringify(healthy.error));
    assertPrompt(healthy.value, ActionKind.Click, next.generation);
  });
  test("legacy declarations cannot fabricate a receipt even when timing flag is false", async () => {
    const { binding, generation } = await ready();
    const { response: _response, ...action } = binding.actions[0]!;
    const result = await performMeasuredAction(page, { ...binding, actions: [action] }, action, { scenario_generation: generation, require_timing: false, dispatch_timeout_ms: 1000 });
    expect(codeOf(result)).toContain("timing-contract-missing");
  });
  test("programmatic activation cannot supply trusted input evidence", async () => {
    const { binding, generation } = await ready();
    const keyboard = page.keyboard;
    const original = keyboard.press.bind(keyboard);
    keyboard.press = async () => { await page.locator("#control").evaluate((element) => (element as HTMLElement).click()); };
    try {
      const keys: Binding = { ...binding, actions: [{ ...binding.actions[0]!, action: { kind: ActionKind.Keys, keys: "Enter" } }] };
      expect(codeOf(await measure(keys, generation))).toContain("input-unobserved");
    } finally { keyboard.press = original; }
  });
});

describe("interaction — semantic response deadline", () => {
  test("an unsettled declared baseline reports input-unobserved without delivering input", async () => {
    const { binding, generation } = await ready({ tickingResponse: true });
    const result = await performMeasuredAction(page, binding, binding.actions[0]!, {
      scenario_generation: generation, require_timing: true, dispatch_timeout_ms: 600,
    });
    const codes = codeOf(result);
    expect(codes).toContain("input-unobserved");
    expect(codes).not.toContain("response-unobserved");
    expect(await page.locator("#answer").textContent()).toMatch(/^Tick [1-9][0-9]*$/);
    const evidence = await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number; inputs: { type: string }[] } }).fixtureEvidence);
    expect(evidence.activations).toBe(0);
    expect(evidence.inputs.filter((input) => input.type === "pointerdown")).toHaveLength(0);
  });
  for (const options of [{ preClickFeedback: true, responseDelay: 320 }, { preClickFeedback: true, absentClickResponse: true }]) {
    test(`pre-click pointer feedback cannot supply click response ${JSON.stringify(options)}`, async () => {
      const { binding, generation } = await ready(options);
      const result = await measure(binding, generation);
      codeOf(result);
      expect(await page.locator("#answer").textContent()).toBe("Done");
      expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number } }).fixtureEvidence.activations)).toBe(0);
    });
  }
  for (const setup of [{ preClickFeedbackDelay: 50 }, { preClickFeedbackFrame: true }]) {
    for (const response of [{ absentClickResponse: true }, { responseDelay: 320 }]) {
      test(`delayed pointer approach feedback is outside click evidence ${JSON.stringify({ ...setup, ...response })}`, async () => {
        const { binding, generation } = await ready({ preClickFeedback: true, ...setup, ...response });
        codeOf(await measure(binding, generation));
        expect(await page.locator("#answer").textContent()).toBe("Done");
        expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number } }).fixtureEvidence.activations)).toBe(0);
      });
    }
  }
  for (const response of [{ absentClickResponse: true }, { responseDelay: 320 }]) {
    test(`CSS hover50 approach cannot count as click response ${JSON.stringify(response)}`, async () => {
      const { binding, generation } = await ready({ hoverCss: true, hoverCssDelay: 50, ...response });
      const styleBinding: Binding = { ...binding, actions: [{ ...binding.actions[0]!, response: { kind: "immediate", visible: { subject: "control", observation: { kind: "style", property: "background-color", equals: "rgb(0, 128, 0)" } } } }] };
      codeOf(await measure(styleBinding, generation));
      expect(await page.locator("#control").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(0, 128, 0)");
      expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number } }).fixtureEvidence.activations)).toBe(0);
    });
  }
  test("pre-click pointer control pairs with a healthy click and legitimate CSS hover response", async () => {
    const click = await ready();
    const healthy = await measure(click.binding, click.generation);
    if (!healthy.ok) throw new Error(JSON.stringify(healthy.error));
    assertPrompt(healthy.value, ActionKind.Click, click.generation);
    const hover = await ready({ hoverCss: true, hoverCssDelay: 50 }, ActionKind.Hover);
    const binding: Binding = { ...hover.binding, actions: [{ ...hover.binding.actions[0]!, response: { kind: "immediate", visible: { subject: "control", observation: { kind: "style", property: "background-color", equals: "rgb(0, 128, 0)" } } } }] };
    const result = await measure(binding, hover.generation);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    assertPrompt(result.value, ActionKind.Hover, hover.generation);
  });
  for (const options of [{ responseDelay: 320 }, { hidden: true }, { preexisting: true }]) {
    test(`rejects ${JSON.stringify(options)} despite terminal DOM state`, async () => {
      const { binding, generation } = await ready(options);
      const result = await measure(binding, generation);
      const codes = codeOf(result);
      expect(codes.some((code) => code === "response-too-late" || code === "response-unobserved")).toBe(true);
      if (options.responseDelay) {
        await page.locator("body.advanced").waitFor({ timeout: 1000 });
        expect(result.ok).toBe(false);
        expect(await page.locator("#answer").textContent()).toBe("Done");
      }
    });
  }
  test("late authored painted style cannot be shortened by capture animation freeze", async () => {
    const { binding } = await ready({ animated: true });
    const timed: Binding = { ...binding, actions: [{ ...binding.actions[0]!, response: { kind: "immediate", visible: { subject: "answer", observation: { kind: "style", property: "background-color", equals: "rgb(0, 128, 0)" } } } }] };
    const result = await captureTransition(page, { binding: timed, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 }, require_timing: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.diagnostics.some((d) => d.code === "response-too-late" || d.code === "response-unobserved")).toBe(true);
  });
  test("a screenshot freeze is removed before the next timed authored transition", async () => {
    const { binding } = await ready({ animated: true });
    const first = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 }, require_timing: true });
    if (!first.ok) throw new Error(JSON.stringify(first.error));
    // Reset authored state without input; the following measurement must restore authored CSS.
    await page.locator("body").evaluate((element) => { element.classList.remove("advanced"); document.querySelector("#answer")!.textContent = "Idle"; });
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#answer")!).backgroundColor === "rgb(255, 255, 255)", undefined, { timeout: 1000 });
    const timed: Binding = { ...binding, actions: [{ ...binding.actions[0]!, response: { kind: "immediate", visible: { subject: "answer", observation: { kind: "style", property: "background-color", equals: "rgb(0, 128, 0)" } } } }] };
    const next = await awaitScenarioReadiness(page, timed, 1000);
    if (!next.ok) throw new Error(JSON.stringify(next.error));
    const codes = codeOf(await measure(timed, next.value.generation));
    expect(codes.some((code) => code === "response-too-late" || code === "response-unobserved")).toBe(true);
  });
  test("fatal deterministic source capture skips style-removal protocol calls and leaves release to its owner", async () => {
    const { binding } = await ready();
    const evaluatePage = page.evaluate.bind(page);
    const addStyle = page.addStyleTag.bind(page);
    let stallApplied = false;
    let removalCalls = 0;
    // Stall the real CSS observation. The separate locator timeout test covers
    // the fallback used by shadow roots and non-CSS engines.
    page.evaluate = ((...args: Parameters<typeof page.evaluate>) => {
      if (Object.is(args[0], observeInPage)) { stallApplied = true; return new Promise(() => {}); }
      return evaluatePage(...args);
    }) as typeof page.evaluate;
    page.addStyleTag = async (...args: Parameters<typeof page.addStyleTag>) => {
      const style = await addStyle(...args);
      const evaluate = style.evaluate.bind(style);
      style.evaluate = ((...evaluateArgs: Parameters<typeof style.evaluate>) => {
        removalCalls++;
        return evaluate(...evaluateArgs);
      }) as typeof style.evaluate;
      return style;
    };
    const result = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 500 }, require_timing: true, snapshot_presentation: "deterministic" });
    expect(stallApplied).toBe(true);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.reason).toBe(UnverifiedReason.ProducerUnavailable);
      expect(result.error.page_disposition).toBe("discard");
    }
    expect(removalCalls).toBe(0);
    expect(page.isClosed()).toBe(false);
  });
  test("deterministic before and after snapshots settle persistent animation while input stays authored", async () => {
    const { binding } = await ready({ persistentAnimation: true });
    const result = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 }, require_timing: true, snapshot_presentation: "deterministic" });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.before.state_id).toBe("default");
    expect(result.value.after.state_id).toBe("advanced");
    expect(result.value.interaction).toBeDefined();
    assertPrompt(result.value.interaction!, ActionKind.Click, result.value.interaction!.input.generation);
    expect(await page.locator("body").getAttribute("data-authored-at-input")).toBe("true");
    expect(await page.locator("#answer").evaluate((element) => getComputedStyle(element).animationName)).toBe("drift");
  });
  test("deterministic source snapshot cannot freeze an authored slow response into success", async () => {
    const { binding } = await ready({ persistentAnimation: true, responseDelay: 320 });
    const result = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 }, require_timing: true, snapshot_presentation: "deterministic" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.diagnostics.some((d) => d.code === "response-too-late" || d.code === "response-unobserved")).toBe(true);
    expect(await page.locator("body").getAttribute("data-authored-at-input")).toBe("true");
  });
  test("default authored source capture keeps persistent animation and does not dispatch after instability", async () => {
    const { binding } = await ready({ persistentAnimation: true });
    const result = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 900 }, require_timing: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.reason).not.toBe(UnverifiedReason.ProducerUnavailable);
    expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number } }).fixtureEvidence.activations)).toBe(0);
  });
  test("readiness alone leaves a legacy transition unmeasured while explicit timing refuses before input", async () => {
    const first = await ready();
    const { response: _response, ...legacyAction } = first.binding.actions[0]!;
    const binding: Binding = { ...first.binding, actions: [legacyAction] };
    const legacy = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 } });
    if (!legacy.ok) throw new Error(JSON.stringify(legacy.error));
    expect(legacy.value.after.state_id).toBe("advanced");
    expect(legacy.value.interaction).toBeUndefined();
    await ready();
    const refused = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 }, require_timing: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.diagnostics.map((d) => d.code)).toContain("timing-contract-missing");
    expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number } }).fixtureEvidence.activations)).toBe(0);
  });
  test("capture retains prompt browser receipt while waiting the independent 350ms quiet window", async () => {
    const { binding } = await ready();
    const started = performance.now();
    const result = await captureTransition(page, { binding, from_state: "default", action_id: "advance", manifest_ref: manifestRef(), readiness: { timeout_ms: 2000 }, require_timing: true });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(performance.now() - started).toBeGreaterThanOrEqual(350);
    expect(result.value.interaction).toBeDefined();
    assertPrompt(result.value.interaction!, ActionKind.Click, result.value.interaction!.input.generation);
  });
});

describe("interaction — async pending and finite completion", () => {
  for (const [options, budget, failure] of [
    [{ async: true, responseDelay: 320 }, 800, null],
    [{ async: true, responseDelay: 320, noPending: true }, 800, "response"],
    [{ async: true, responseDelay: 500 }, 250, "completion-timeout"],
    [{ async: true, noPending: true }, 800, null],
  ] as const) {
    test(`pending/completion ${JSON.stringify(options)} with budget ${budget} yields ${failure ?? "verified"}`, async () => {
      const { binding, generation } = await ready(options);
      const asyncBinding: Binding = { ...binding, actions: [{ ...binding.actions[0]!, response: { kind: "async", pending: visiblePending, complete: visibleDone, completion_timeout_ms: budget } }] };
      const result = await measure(asyncBinding, generation);
      if (failure) {
        const codes = codeOf(result);
        expect(failure === "response" ? codes.some((code) => code === "response-unobserved" || code === "response-too-late") : codes.includes(failure)).toBe(true);
      } else {
        if (!result.ok) throw new Error(JSON.stringify(result.error));
        assertPrompt(result.value, ActionKind.Click, generation);
        if (result.value.kind !== "visible-response") return;
        expect(result.value.response_kind).toBe(options.responseDelay ? "pending" : "terminal");
        expect(result.value.completion_ms).toBeDefined();
        expect(result.value.completion_ms).toBeLessThanOrEqual(budget);
        expect(result.value.completion_ms).toBe(result.value.completion_at_ms! - result.value.input.input_at_ms);
        if (options.responseDelay) expect(result.value.completion_ms).toBeGreaterThan(250);
      }
    });
  }
});

describe("interaction — native disabled suppression", () => {
  test("missing pointerdown cannot turn an untouched disabled control into suppression evidence", async () => {
    const { binding, generation } = await ready({ disabled: true });
    const suppression: Binding = { ...binding, actions: [{ ...binding.actions[0]!, action: { kind: ActionKind.NativeDisabledActivate, subject: "control" }, expected_after_state: "default", response: { kind: "native-suppressed", unchanged_state: "default" } }] };
    const down = page.mouse.down.bind(page.mouse);
    page.mouse.down = async () => {};
    try { expect(codeOf(await measure(suppression, generation))).toContain("input-unobserved"); }
    finally { page.mouse.down = down; }
  });
  for (const disabled of [true, false]) {
    test(`real pointer attempt with disabled=${disabled} ${disabled ? "closes suppression only" : "refuses enabled control"}`, async () => {
      const { binding, generation } = await ready({ disabled });
      const suppression: Binding = { ...binding, actions: [{ ...binding.actions[0]!, action: { kind: ActionKind.NativeDisabledActivate, subject: "control" }, expected_after_state: "default", response: { kind: "native-suppressed", unchanged_state: "default" } }] };
      const result = await measure(suppression, generation);
      if (!disabled) { expect(result.ok).toBe(false); if (!result.ok) expect(result.error.reason).toBe(UnverifiedReason.ContractInvalid); return; }
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      expect(result.value).toMatchObject({ kind: "native-suppressed", observation_ms: 150, disabled: true, unchanged_state: "default", input: { trusted: true, event_kind: "pointerdown" } });
      expect("response_ms" in result.value).toBe(false);
      expect("ideal_met" in result.value).toBe(false);
      expect(await page.locator("#answer").textContent()).toBe("Idle");
      expect(await page.evaluate(() => (window as unknown as { fixtureEvidence: { activations: number } }).fixtureEvidence.activations)).toBe(0);
    });
  }
});
