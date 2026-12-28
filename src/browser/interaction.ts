// SIS-1502: app readiness, real-input response, and screenshot stability are separate phases.
import type { ElementHandle, Page } from "playwright";
import { UnverifiedReason } from "../core/enums";
import { err, ok, type Result } from "../core/result";
import { ActionKind, type Binding, type Confirmation, type ResponseDeclaration, type VisiblePredicate } from "../core/schema/binding-schema";
import type { InputReceipt, InteractionReceipt } from "../core/schema/snapshot-schema";
import { validateBinding } from "../core/validate/binding-validate";
import { BrowserDeadlineError, phaseBudget, withinDeadline } from "./deadline";
import { deadlineCollectFailure, type CollectFailure } from "./snapshot";
import { awaitConfirmation } from "./transition";

export type { InputReceipt, InteractionReceipt } from "../core/schema/snapshot-schema";
export type InteractionOptions = { scenario_generation: string; require_timing: boolean; dispatch_timeout_ms: number };
export type InteractionFailure = CollectFailure;
type BrowserResult = { receipt: InteractionReceipt } | { code: string; detail: string };
type BrowserSession = {
  generation: string; binding: string;
  failed?: boolean;
  promise?: Promise<BrowserResult>; cancel?: () => void;
};
declare global { interface Window { __caliperInteraction?: BrowserSession } }

function failure(code: string, message: string, reason = UnverifiedReason.StateUnreachable): Result<never, CollectFailure> {
  return err({ reason, page_disposition: "reuse", diagnostics: [{ code, message }] });
}
function deadlineFailure(error: BrowserDeadlineError): Result<never, CollectFailure> {
  return err(deadlineCollectFailure(error, "interaction-deadline"));
}

export async function awaitScenarioReadiness(page: Page, binding: Binding, timeoutMs: number): Promise<Result<{ generation: string; observed: string }, CollectFailure>> {
  const validated = validateBinding(binding);
  if (!validated.ok) return failure("binding-invalid", validated.error.message, UnverifiedReason.ContractInvalid);
  const ready = binding.scenario_readiness;
  if (ready === undefined) return failure("timing-contract-missing", "A timed scenario requires an application-owned ready signal", UnverifiedReason.ContractInvalid);
  const timeout = Math.min(timeoutMs, ready.timeout_ms);
  const budget = phaseBudget(timeout);
  try {
    const observed = await awaitConfirmation(page, binding, ready.confirmation, timeout);
    if (!observed.holds || budget.expired()) return failure("scenario-not-ready", observed.observed);
    const generation = crypto.randomUUID();
    const accepted = await withinDeadline("scenario generation", budget.remaining() + 1000, () => page.evaluate(({ generation, binding }) => {
      if (window.__caliperInteraction?.failed === true) return false;
      window.__caliperInteraction?.cancel?.();
      window.__caliperInteraction = { generation, binding };
      return true;
    }, { generation, binding: binding.binding_id }));
    if (!accepted) return failure("scenario-not-ready", "A failed timed action invalidated this document; reload before new input");
    if (budget.expired()) return failure("scenario-not-ready", "Readiness budget expired before generation acknowledgement");
    return ok({ generation, observed: observed.observed });
  } catch (error) {
    if (error instanceof BrowserDeadlineError) return deadlineFailure(error);
    return failure("scenario-not-ready", String(error).split("\n")[0] ?? "readiness unavailable");
  }
}

type Subject = { selector: string; element: Element };
type ObserverArgs = {
  generation: string; binding_id: string; action_id: string; kind: ActionKind;
  keys: string | undefined; target: Element | null; subjects: Record<string, Subject>;
  response: ResponseDeclaration; unchanged: Confirmation | undefined; dispatch_ms: number;
};

/** Runs wholly in the browser. Event and frame timestamps have the same monotonic origin. */
async function armObserver(a: ObserverArgs): Promise<{ armed: boolean; detail: string }> {
  const session = window.__caliperInteraction;
  if (session === undefined || session.failed === true || session.generation !== a.generation || session.binding !== a.binding_id)
    return { armed: false, detail: "Scenario generation is absent or stale" };
  const elementOf = (id: string): Element | undefined => {
    const subject = a.subjects[id];
    if (subject === undefined) return undefined;
    // CSS selectors follow a remounted subject. Library-only locator syntax uses its resolved handle.
    try { return document.querySelector(subject.selector) ?? undefined; }
    catch { return subject.element.isConnected ? subject.element : undefined; }
  };
  const visible = (p: VisiblePredicate): boolean => {
    const el = elementOf(p.subject);
    if (el === undefined) return false;
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    if (r.width <= 0 || r.height <= 0 || s.visibility !== "visible" || s.display === "none" || Number(s.opacity) === 0) return false;
    const left = Math.max(0, r.left), top = Math.max(0, r.top);
    const right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
    if (right <= left || bottom <= top) return false;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (hit === null || !(hit === el || el.contains(hit))) return false;
    // Ancestor opacity hides content even when its own computed opacity is one.
    for (let parent = el.parentElement; parent !== null; parent = parent.parentElement)
      if (Number(getComputedStyle(parent).opacity) === 0) return false;
    return p.observation.kind === "text"
      ? el instanceof HTMLElement && el.innerText.trim() === p.observation.equals
      : s.getPropertyValue(p.observation.property) === p.observation.equals;
  };
  const holds = (c: Confirmation): boolean => {
    const el = elementOf(c.subject);
    if ("count" in c) {
      const subject = a.subjects[c.subject];
      if (subject === undefined) return false;
      try { return document.querySelectorAll(subject.selector).length === c.count; }
      catch { return (el === undefined ? 0 : 1) === c.count; }
    }
    return el !== undefined && ("attribute" in c ? el.getAttribute(c.attribute) === c.equals : el.textContent?.trim() === c.text);
  };
  const disabled = () => a.target instanceof HTMLButtonElement || a.target instanceof HTMLInputElement || a.target instanceof HTMLSelectElement || a.target instanceof HTMLTextAreaElement
    ? a.target.disabled : false;
  const response = a.response;
  // Only the declared response observation is a baseline key. Decorative movement
  // remains authored, including movement of the response itself when still visible.
  const predicates = response.kind === "immediate" ? [response.visible] : response.kind === "async" ? [response.pending, response.complete] : [];
  const baselineSample = () => JSON.stringify(response.kind === "native-suppressed"
    ? [disabled(), a.unchanged !== undefined && holds(a.unchanged)]
    : predicates.map((predicate) => {
      const el = elementOf(predicate.subject);
      const observation = el === undefined ? null : predicate.observation.kind === "text"
        ? (el instanceof HTMLElement ? el.innerText.trim() : null)
        : getComputedStyle(el).getPropertyValue(predicate.observation.property);
      // Visibility is sampled independently of matching the desired response value.
      const current = observation === null ? false : visible({ ...predicate, observation: predicate.observation.kind === "text"
        ? { kind: "text", equals: observation } : { ...predicate.observation, equals: observation } });
      return [observation, current];
    }));
  const setupStarted = performance.now();
  const settled = await new Promise<boolean>((resolve) => {
    let previous = baselineSample(), quietSince = performance.now(), frame = 0;
    const finish = (ready: boolean) => { clearTimeout(timer); cancelAnimationFrame(frame); resolve(ready); };
    const timer = setTimeout(() => finish(false), a.dispatch_ms);
    const sample = () => {
      const now = performance.now();
      if (now - setupStarted >= a.dispatch_ms) return finish(false);
      const current = baselineSample();
      if (current !== previous) { previous = current; quietSince = now; }
      if (now - quietSince >= 350) return finish(true);
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
  });
  if (!settled) return { armed: false, detail: "Declared response baseline did not settle within input dispatch budget" };
  if (window.__caliperInteraction !== session || Boolean(session.failed))
    return { armed: false, detail: "Scenario generation changed during baseline setup" };
  if (response.kind === "native-suppressed") {
    if (!disabled() || a.unchanged === undefined || !holds(a.unchanged)) return { armed: false, detail: "Native disabled/unchanged precondition does not hold" };
  } else {
    const predicates = response.kind === "immediate" ? [response.visible] : [response.pending, response.complete];
    if (predicates.some(visible)) return { armed: false, detail: "Visible response already holds before input" };
  }
  session.cancel?.();
  let resolve: (r: BrowserResult) => void = () => {};
  session.promise = new Promise<BrowserResult>((r) => { resolve = r; });
  const armedAt = performance.now();
  let finished = false, frame = 0, frames = 0;
  let input: InputReceipt | undefined;
  let responseReceipt: Extract<InteractionReceipt, { kind: "visible-response" }> | undefined;
  let terminalSeen = false, pendingSeen = false, activated = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const targetEvent = (event: Event) => a.target === null || event.composedPath().includes(a.target);
  const cleanup = () => {
    cancelAnimationFrame(frame); for (const timer of timers) clearTimeout(timer);
    for (const kind of ["pointerdown", "pointerover", "pointermove", "keydown"]) document.removeEventListener(kind, onInput, true);
    for (const kind of ["click", "input", "change"]) document.removeEventListener(kind, onActivation, true);
    window.removeEventListener("pagehide", onPageHide);
  };
  const finish = (result: BrowserResult) => { if (finished) return; finished = true; cleanup(); resolve(result); };
  const fail = (code: string, detail: string) => finish({ code, detail });
  const onActivation = (event: Event) => { if (targetEvent(event)) activated = true; };
  const onPageHide = () => fail("input-unobserved", "Navigation invalidated the action generation");
  const sample = () => {
    if (finished || input === undefined) return;
    const now = performance.now(), elapsed = now - input.input_at_ms;
    frames++;
    if (response.kind === "native-suppressed") {
      if (!disabled() || activated || a.unchanged === undefined || !holds(a.unchanged))
        return fail("native-suppression-failed", "Native activation or state change was observed after disabled input");
    } else {
      const terminal = visible(response.kind === "immediate" ? response.visible : response.complete);
      const pending = response.kind === "async" && visible(response.pending);
      const terminalPainted = terminal && terminalSeen, pendingPainted = pending && pendingSeen;
      terminalSeen = terminal; pendingSeen = pending;
      if (responseReceipt === undefined && (terminalPainted || pendingPainted)) {
        if (elapsed > 150) return fail("response-too-late", `Visible response observed at ${elapsed}ms; ceiling is 150ms`);
        responseReceipt = { kind: "visible-response", input, response_at_ms: now, response_ms: elapsed,
          ceiling_ms: 150, ideal_met: elapsed <= 100, response_kind: terminalPainted ? "terminal" : "pending",
          visible: terminalPainted ? (response.kind === "immediate" ? response.visible : response.complete) : (response.kind === "async" ? response.pending : response.visible) };
      }
      if (responseReceipt !== undefined && terminalPainted) {
        if (response.kind === "async") {
          if (elapsed > response.completion_timeout_ms) return fail("completion-timeout", "Terminal response exceeded its declared completion deadline");
          return finish({ receipt: { ...responseReceipt, completion_at_ms: now, completion_ms: elapsed } });
        }
        return finish({ receipt: responseReceipt });
      }
      if (responseReceipt === undefined && elapsed > 150) return fail("response-unobserved", "No changed visible response within 150ms");
    }
    frame = requestAnimationFrame(sample);
  };
  const onInput = (event: Event) => {
    if (finished || input !== undefined || !event.isTrusted || !targetEvent(event)) return;
    const expected = a.kind === "keys" ? "keydown" : a.kind === "hover" ? ["pointerover", "pointermove"] : "pointerdown";
    if (Array.isArray(expected) ? !expected.includes(event.type) : event.type !== expected) return;
    if (event instanceof KeyboardEvent) {
      const first = a.keys?.split("+")[0];
      const wanted = first === "Space" ? " " : first === "ControlOrMeta" ? (navigator.platform.includes("Mac") ? "Meta" : "Control") : first;
      if (wanted !== undefined && event.key.toLowerCase() !== wanted.toLowerCase()) return;
    }
    // Native event timestamp precedes application handlers even on an already-loaded Page.
    const at = event.timeStamp;
    if (!Number.isFinite(at) || at < armedAt || at > performance.now()) return;
    // Click approach can produce hover feedback before pointerdown. Capture runs
    // before target handlers, so that feedback cannot count as this input's response.
    // Hover is different: CSS :hover is applied with its matching pointer entry.
    if (a.kind !== "hover" && response.kind !== "native-suppressed") {
      const predicates = response.kind === "immediate" ? [response.visible] : [response.pending, response.complete];
      if (predicates.some(visible))
        return fail("response-unobserved", "Visible response already holds at matching input");
    }
    input = { action_id: a.action_id, generation: a.generation, input_kind: a.kind,
      event_kind: event.type as InputReceipt["event_kind"], input_at_ms: at, trusted: true,
      viewport: { w: innerWidth, h: innerHeight } };
    timers.push(setTimeout(() => {
      if (finished || input === undefined) return;
      if (response.kind === "native-suppressed") {
        if (frames < 2 || !disabled() || activated || a.unchanged === undefined || !holds(a.unchanged))
          return fail("native-suppression-failed", "Suppression lacked unchanged state or rendering observations");
        finish({ receipt: { kind: "native-suppressed", input, observation_ms: 150, unchanged_state: response.unchanged_state, disabled: true } });
      } else if (responseReceipt === undefined) fail("response-unobserved", "No changed visible response within 150ms");
    }, Math.max(0, 150 - (performance.now() - at))));
    if (response.kind === "async") timers.push(setTimeout(() => fail("completion-timeout", "Declared completion budget expired"), Math.max(0, response.completion_timeout_ms - (performance.now() - at))));
    frame = requestAnimationFrame(sample);
  };
  for (const kind of ["pointerdown", "pointerover", "pointermove", "keydown"]) document.addEventListener(kind, onInput, true);
  for (const kind of ["click", "input", "change"]) document.addEventListener(kind, onActivation, true);
  window.addEventListener("pagehide", onPageHide);
  session.cancel = () => fail("input-unobserved", "Action observer was invalidated");
  timers.push(setTimeout(() => { if (input === undefined) fail("input-unobserved", "No matching trusted input was witnessed"); }, a.dispatch_ms));
  return { armed: true, detail: "" };
}

export async function performMeasuredAction(page: Page, binding: Binding, action: Binding["actions"][number], options: InteractionOptions): Promise<Result<InteractionReceipt, InteractionFailure>> {
  const validated = validateBinding(binding);
  if (!validated.ok) return failure("binding-invalid", validated.error.message, UnverifiedReason.ContractInvalid);
  if (binding.scenario_readiness === undefined || action.response === undefined)
    return failure("timing-contract-missing", "Readiness and response declarations are required for a measured action", UnverifiedReason.ContractInvalid);
  if (!binding.actions.some((declared) => declared.action_id === action.action_id && JSON.stringify(declared) === JSON.stringify(action)))
    return failure("action-undeclared", "Measured action differs from its declaration", UnverifiedReason.ContractInvalid);
  const dispatch = phaseBudget(options.dispatch_timeout_ms);
  const response = action.response;
  const observationMs = response.kind === "async" ? Math.max(150, response.completion_timeout_ms) : 150;
  let expired = false;
  let fatal = false;
  let result: Result<InteractionReceipt, InteractionFailure>;
  const active = () => {
    if (expired) throw new BrowserDeadlineError("input dispatch", options.dispatch_timeout_ms + 1000);
    if (dispatch.expired()) throw new Error("Input dispatch budget expired before the next operation");
  };
  try {
    result = await withinDeadline("measured action", options.dispatch_timeout_ms + observationMs + 2000, async () => {
      const current = await withinDeadline("scenario generation", dispatch.remaining() + 1000, () => page.evaluate(({ generation, binding_id }) => {
        const s = window.__caliperInteraction; return s?.generation === generation && s.failed !== true && s.binding === binding_id;
      }, { generation: options.scenario_generation, binding_id: binding.binding_id }));
      active();
      if (!current) return failure("scenario-not-ready", "Scenario generation is absent or stale");
      const handles: Record<string, { selector: string; element: ElementHandle }> = {};
      const needed = new Set<string>();
      if (action.action.subject !== undefined) needed.add(action.action.subject);
      if (response.kind === "immediate") needed.add(response.visible.subject);
      else if (response.kind === "async") { needed.add(response.pending.subject); needed.add(response.complete.subject); }
      else needed.add(binding.states.find((state) => state.state_id === response.unchanged_state)!.confirmation.subject);
      for (const id of needed) {
        active();
        const subject = binding.subjects.find((s) => s.semantic_id === id)!;
        const element = await withinDeadline("interaction subject", dispatch.remaining() + 1000, () => page.locator(subject.locator).first().elementHandle({ timeout: Math.max(1, dispatch.remaining()) }));
        active();
        if (element === null) return failure("response-unobserved", `Subject ${id} is absent`);
        handles[id] = { selector: subject.locator, element };
      }
      const targetId = action.action.subject;
      const target = targetId === undefined ? null : handles[targetId]!.element;
      if (action.action.kind === ActionKind.Keys && targetId !== undefined) {
        await withinDeadline("input focus", dispatch.remaining() + 1000, () => page.locator(handles[targetId]!.selector).first().focus({ timeout: Math.max(1, dispatch.remaining()) })); active();
      }
      if (action.action.kind === ActionKind.Hover) { await withinDeadline("pointer setup", dispatch.remaining() + 1000, () => page.mouse.move(0, 0)); active(); }
      // Approach the exact point that will receive the click before arming the latency observer.
      const position = action.action.kind === ActionKind.Click ? action.action.position : undefined;
      const clickOptions = () => ({ timeout: Math.max(1, dispatch.remaining()), ...(position && { position }) });
      if (action.action.kind === ActionKind.Click) {
        await withinDeadline("pointer approach", dispatch.remaining() + 1000, () => page.locator(handles[targetId!]!.selector).first().hover(clickOptions())); active();
      }
      // Setup, baseline settling, arming and dispatch all consume one budget.
      const evaluate = page.evaluate.bind(page) as (fn: (arg: ObserverArgs) => Promise<{ armed: boolean; detail: string }>, arg: unknown) => Promise<{ armed: boolean; detail: string }>;
      const armed = await withinDeadline("input observer", dispatch.remaining() + 1000, () => evaluate(armObserver, {
        generation: options.scenario_generation, binding_id: binding.binding_id, action_id: action.action_id,
        kind: action.action.kind, keys: action.action.kind === ActionKind.Keys ? action.action.keys : undefined,
        target, subjects: handles, response, dispatch_ms: dispatch.remaining(),
        unchanged: response.kind === "native-suppressed" ? binding.states.find((s) => s.state_id === response.unchanged_state)!.confirmation : undefined,
      }));
      active();
      if (!armed.armed) return failure(armed.detail.includes("generation") ? "scenario-not-ready" : response.kind === "native-suppressed" ? "native-suppression-failed" : "response-unobserved", armed.detail,
        response.kind === "native-suppressed" && armed.detail.includes("precondition") ? UnverifiedReason.ContractInvalid : UnverifiedReason.StateUnreachable);
      const input = async () => {
        switch (action.action.kind) {
          case ActionKind.Click: await page.locator(handles[targetId!]!.selector).first().click(clickOptions()); break;
          case ActionKind.Hover: await page.locator(handles[targetId!]!.selector).first().hover({ timeout: Math.max(1, dispatch.remaining()) }); break;
          case ActionKind.Keys: await page.keyboard.press(action.action.keys); break;
          case ActionKind.NativeDisabledActivate: {
            const box = await target!.boundingBox(); active();
            if (box === null) throw new Error("Disabled control has no visible input box");
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); active();
            await page.mouse.down(); active(); await page.mouse.up(); break;
          }
        }
      };
      await withinDeadline("input dispatch", dispatch.remaining() + 1000, input);
      if (expired) throw new BrowserDeadlineError("measured action", options.dispatch_timeout_ms + observationMs + 2000);
      const observed = await withinDeadline("response transport", observationMs + 1000, () => page.evaluate(async (generation): Promise<BrowserResult> => {
        const s = window.__caliperInteraction;
        if (s?.generation !== generation || s.promise === undefined) return { code: "input-unobserved", detail: "Action generation changed before receipt" };
        return s.promise;
      }, options.scenario_generation));
      if (expired) throw new BrowserDeadlineError("measured action", options.dispatch_timeout_ms + observationMs + 2000);
      if ("code" in observed) return failure(observed.code, observed.detail);
      // Parking is harness presentation setup, after the latency receipt is closed.
      if (action.action.kind === ActionKind.Click)
        await withinDeadline("pointer parking", options.dispatch_timeout_ms + 1000, () => page.mouse.move(0, 0));
      return ok(observed.receipt);
    });
  } catch (error) {
    expired = true;
    fatal = error instanceof BrowserDeadlineError;
    result = fatal ? deadlineFailure(error as BrowserDeadlineError) : failure("input-unobserved", String(error).split("\n")[0] ?? "input failed");
  }
  // Ordinary failed dispatch still releases listeners. A fatal transport timeout belongs to
  // the owner's page-disposal path; never start more browser work on that invalidated page.
  if (!fatal) {
    try { await withinDeadline("observer release", 1000, () => page.evaluate(({ generation, failed }) => {
      if (window.__caliperInteraction?.generation === generation) {
        window.__caliperInteraction.cancel?.();
        if (failed) window.__caliperInteraction.failed = true;
      }
    }, { generation: options.scenario_generation, failed: !result.ok })); }
    catch (error) { return error instanceof BrowserDeadlineError ? deadlineFailure(error) : failure("input-unobserved", "Observer release failed"); }
  }
  return result;
}
