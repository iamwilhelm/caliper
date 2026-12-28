// NOTE ADR-0094 D4 step 5 / spec S8–S12 / IT9 — a transition capture has ONE legal
// path: confirm the before state by observation → snapshot → perform the declared
// action through Playwright's real input pipeline (SIS-1272: synthetic dispatch is
// blind to pointer-capture retargeting) → confirm the after state by OBSERVATION →
// snapshot. The binding's `expected_after_state` is only a name to look up which
// confirmation to observe; there is no option to assume it (the `assume_after_state`
// key does not exist). If the confirmation is never observed within the deadline
// the result is `state-unreachable` with no after snapshot at all.
import type { Page } from "playwright";
import { withSnapshotPresentation, type SnapshotPresentation } from "./presentation";
import { UnverifiedReason } from "../core/enums";
import { err, ok, type Result } from "../core/result";
import { ActionKind, type Binding, type Confirmation } from "../core/schema/binding-schema";
import type { ManifestRef } from "../core/schema/manifest-schema";
import type { ServedAssetRecord, Snapshot, TransitionCapture } from "../core/schema/snapshot-schema";
import { validateBinding } from "../core/validate/binding-validate";
import { collectSnapshot, deadlineCollectFailure, type CollectFailure } from "./snapshot";
import { BrowserDeadlineError, withinDeadline } from "./deadline";
import { awaitScenarioReadiness, performMeasuredAction } from "./interaction";

export type CaptureOptions = {
  readonly binding: Binding;
  readonly from_state: string;
  readonly action_id: string;
  readonly manifest_ref: ManifestRef;
  readonly readiness: { readonly timeout_ms: number };
  readonly require_timing?: boolean;
  readonly snapshot_presentation?: SnapshotPresentation;
  /** Read at each capture so both snapshots carry the served-asset records observed so far (absent = not observed). */
  readonly served_assets?: () => ServedAssetRecord[];
  /** SIS-1769 KTD9 — forwarded to the before and after snapshots alike (absent = read none). */
  readonly custom_property_reads?: Readonly<Record<string, readonly string[]>>;
  /** SIS-1816 KTD10 — the text size both snapshots claim, confirmed by the collector (absent = 16). */
  readonly text_size_px?: number;
  /** SIS-1817 KTD4 — forwarded to the before and after snapshots alike (absent = record no membership). */
  readonly scope_reads?: readonly string[];
  /** SIS-1819 KTD4, KTD5 — forwarded to the before and after snapshots alike (absent = record no order, no snapshot). */
  readonly text_reads?: readonly string[];
  readonly aria_reads?: readonly string[];
  readonly fieldsFor?: (state: string, side: "before" | "after") => Readonly<Record<string, readonly string[]>>;
  readonly observe_subjects?: readonly string[];
  /**
   * SIS-1769 review i-nvaw / ADR-0094:D21 — awaited before EACH snapshot, before `served_assets` is read,
   * so a module the action imports is seen evaluated (and its body hashed) in the after snapshot.
   */
  readonly settle_served_assets?: () => Promise<void>;
  /**
   * SIS-1818 KTD4 / ADR-0094:D69, D72 — the from-state's page as the loop re-established it: the before snapshot is
   * refused when its document is not that load, and records the offsets of the subjects its steps scrolled. The after
   * snapshot is not checked: the action may itself navigate.
   */
  readonly before_source?: { readonly load_identity: number; readonly scrolled_subjects: readonly string[] };
  /**
   * SIS-1820 U5 / ADR-0094:D105 — awaited after the after-state confirmation and before the after snapshot: an edit
   * run applies its edit here for a transition INTO the edit's state, so the after capture is of the edited page.
   * Absent on every other run. It must not throw; an edit's error is the hook's own to record.
   */
  readonly after_confirmed?: () => Promise<void>;
  /** When the action itself is proved by asserted text, the input must change that evidence. */
  readonly require_new_confirmation?: boolean;
};

type Observed = { readonly holds: boolean; readonly observed: string };

/**
 * NOTE ADR-0094:D101 (PA-33) — a state's confirmation evaluated against a collected snapshot, not the live page: the
 * subject's resolved count, its first element's recorded attribute, or its first element's recorded text (trimmed,
 * compared exactly). Each mirrors the live read in browser/transition.ts, so a state confirmed at arrival is confirmed
 * the same way at every other size. A subject with no element holds no attribute or text confirmation. A text
 * confirmation is never taken as it was at arrival (review i-973a): master's bindings confirm states by text ("step 1
 * of 6"), and a page whose words change at 375 really left its state there.
 */
export function confirmationInSnapshot(snapshot: Snapshot, confirmation: Confirmation): Observed {
  const subject = snapshot.subjects.find((s) => s.semantic_id === confirmation.subject);
  if (subject === undefined) return { holds: false, observed: "subject not in the snapshot" };
  if ("count" in confirmation) return { holds: subject.resolved_count === confirmation.count, observed: `count=${subject.resolved_count}` };
  if (subject.resolved_count === 0) return { holds: false, observed: "count=0" };
  if ("attribute" in confirmation) {
    const value = subject.elements[0]?.attributes?.[confirmation.attribute];
    return { holds: value === confirmation.equals, observed: `${confirmation.attribute}=${value ?? "<absent>"}` };
  }
  const text = subject.elements[0]?.text.text_content?.trim();
  if (text === undefined) return { holds: false, observed: "text not in the snapshot" };
  return { holds: text === confirmation.text, observed: `text=${text}` };
}

/** Evaluate a confirmation predicate against the live page — data in, observation out. */
export async function observeConfirmation(
  page: Page,
  binding: Binding,
  confirmation: Confirmation,
  timeoutMs = CONFIRMATION_READ_TIMEOUT_MS,
): Promise<Observed> {
  const subject = binding.subjects.find((s) => s.semantic_id === confirmation.subject);
  if (subject === undefined)
    return { holds: false, observed: `subject ${confirmation.subject} is not bound` };
  const readBudget = Math.min(CONFIRMATION_READ_TIMEOUT_MS, timeoutMs);
  if (readBudget <= 0) return { holds: false, observed: "confirmation read budget expired" };
  const deadline = Date.now() + readBudget;
  let expired = false;
  // Ordinary locator failures are misses. A protocol call that outlives its
  // semantic budget plus grace is fatal; its owner must discard the page.
  try {
    return await withinDeadline("confirmation read", readBudget + PROTOCOL_GRACE_MS, async () => {
      const locator = page.locator(subject.locator);
      const n = await locator.count();
      if (expired) throw new BrowserDeadlineError("confirmation read", readBudget + PROTOCOL_GRACE_MS);
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { holds: false, observed: `count=${n}; confirmation read budget expired` };
      if ("count" in confirmation) {
        return { holds: n === confirmation.count, observed: `count=${n}` };
      }
      if (n === 0) return { holds: false, observed: "count=0" };
      if ("attribute" in confirmation) {
        const value = await locator
          .first()
          .getAttribute(confirmation.attribute, { timeout: remaining });
        return {
          holds: value === confirmation.equals,
          observed: `${confirmation.attribute}=${value === null ? "<absent>" : value}`,
        };
      }
      const text = (
        (await locator.first().textContent({ timeout: remaining })) ?? ""
      ).trim();
      return { holds: text === confirmation.text, observed: `text=${text}` };
    });
  } catch (e) {
    if (e instanceof BrowserDeadlineError) {
      expired = true;
      throw e;
    }
    return { holds: false, observed: `unobservable: ${String(e).split("\n")[0]}` };
  }
}

/** A confirmation read is one attribute/text lookup on an element that count() just found; it must not inherit Playwright's 30 s auto-wait. */
const CONFIRMATION_READ_TIMEOUT_MS = 2000;
const PROTOCOL_GRACE_MS = 1000;

/**
 * Poll a confirmation until it holds or the bound elapses (SIS-1341 KTD7: the CLI awaits the
 * requested state the same way a transition awaits its after-state — a surface that settles
 * asynchronously after navigation is "not yet confirmed", not "unreachable", until the timeout).
 */
export type Awaited = Observed & { readonly interrupted: boolean };

/**
 * `interrupt` (optional) is a second page read issued alongside each confirmation read; when it
 * returns true the wait ends early with `interrupted: true` — the CLI uses it to watch a healthy
 * state's declared error face, so an ambient failure is reported as what it is, not as a timeout.
 */
export async function awaitConfirmation(
  page: Page,
  binding: Binding,
  confirmation: Confirmation,
  timeoutMs: number,
  interrupt?: () => Promise<boolean>,
): Promise<Awaited> {
  const deadline = Date.now() + timeoutMs;
  let last: Observed = { holds: false, observed: "" };
  let expired = false;
  try {
    return await withinDeadline("state confirmation", timeoutMs + PROTOCOL_GRACE_MS, async () => {
      while (Date.now() < deadline) {
        const [observed, interrupted] = await Promise.all([
          observeConfirmation(page, binding, confirmation, deadline - Date.now()),
          interrupt === undefined ? Promise.resolve(false) : interrupt(),
        ]);
        if (expired) throw new BrowserDeadlineError("state confirmation", timeoutMs + PROTOCOL_GRACE_MS);
        last = observed;
        if (Date.now() >= deadline) return { ...last, holds: false, interrupted };
        if (last.holds) return { ...last, interrupted: false };
        if (interrupted) return { ...last, interrupted: true };
        await page.waitForTimeout(Math.min(50, Math.max(1, deadline - Date.now())));
      }
      return { ...last, interrupted: false };
    });
  } catch (e) {
    expired = true;
    throw e;
  }
}

/**
 * Perform a declared action through Playwright's real input pipeline (SIS-1272: synthetic dispatch is
 * blind to pointer-capture retargeting). Shared by the transition capture and by the matrix loop's
 * arrival drive (ADR-0092 D2: an action-reachable state is reached, then confirmed). An action
 * Playwright cannot perform (target occluded, detached, never actionable within the deadline) is the
 * after state being unreachable — a Result, never an exception that escapes to a rows-less exit.
 */
export async function performAction(
  page: Page,
  binding: Binding,
  action: Binding["actions"][number],
  timeoutMs: number,
): Promise<Result<void, CollectFailure>> {
  const budgetMs = timeoutMs + 1000;
  let expired = false;
  const requireActive = () => {
    if (expired) throw new BrowserDeadlineError("action", budgetMs);
  };
  try {
    return await withinDeadline("action", budgetMs, async () => {
      switch (action.action.kind) {
        case ActionKind.Click: {
          const target = binding.subjects.find((s) => s.semantic_id === action.action.subject);
          if (target === undefined)
            return err({
              reason: UnverifiedReason.ContractInvalid,
              page_disposition: "reuse",
              diagnostics: [
                {
                  code: "action-subject",
                  message: `action targets unbound subject ${action.action.subject}`,
                },
              ],
            });
          const { position } = action.action;
          await page.locator(target.locator).first().click({ timeout: timeoutMs, ...(position && { position }) });
          // NOTE SIS-1319 — park the pointer after a click: a real click leaves the pointer resting on the
          // target, so every later capture carried that control's HOVER face (fill, ink) and a rest-bundle
          // assertion or a reviewer read a hover artifact as a pressed treatment (r6 contract gap). The
          // pointer's resting place is harness state, never part of the state the binding declares.
          requireActive();
          await page.mouse.move(0, 0);
          break;
        }
        case ActionKind.NativeDisabledActivate: {
          const target = binding.subjects.find((s) => s.semantic_id === action.action.subject);
          if (target === undefined)
            return err({
              reason: UnverifiedReason.ContractInvalid,
              page_disposition: "reuse",
              diagnostics: [
                {
                  code: "action-subject",
                  message: `action targets unbound subject ${action.action.subject}`,
                },
              ],
            });
          const locator = page.locator(target.locator).first();
          const disabled = await locator.evaluate((node) =>
            node instanceof HTMLButtonElement ||
            node instanceof HTMLInputElement ||
            node instanceof HTMLSelectElement ||
            node instanceof HTMLTextAreaElement
              ? node.disabled
              : undefined,
          );
          requireActive();
          if (disabled !== true)
            return err({
              reason: UnverifiedReason.ContractInvalid,
              page_disposition: "reuse",
              diagnostics: [
                {
                  code: "native-disabled-required",
                  message: `action "${action.action_id}" requires a natively disabled form control`,
                },
              ],
            });
          // HTMLElement.click() invokes native activation. Disabled form controls suppress it;
          // dispatchEvent would bypass that browser behavior and cannot prove the locked path.
          await locator.evaluate((node) => (node as HTMLElement).click());
          break;
        }
        case ActionKind.Hover: {
          const target = binding.subjects.find((s) => s.semantic_id === action.action.subject);
          if (target === undefined)
            return err({
              reason: UnverifiedReason.ContractInvalid,
              page_disposition: "reuse",
              diagnostics: [
                {
                  code: "action-subject",
                  message: `action targets unbound subject ${action.action.subject}`,
                },
              ],
            });
          await page.locator(target.locator).first().hover({ timeout: timeoutMs });
          break;
        }
        case ActionKind.Keys: {
          const subjectId = action.action.subject;
          if (subjectId !== undefined) {
            const target = binding.subjects.find((s) => s.semantic_id === subjectId);
            if (target !== undefined)
              await page.locator(target.locator).first().focus({ timeout: timeoutMs });
          }
          requireActive();
          await page.keyboard.press(action.action.keys);
          break;
        }
      }
      return ok(undefined);
    });
  } catch (e) {
    if (e instanceof BrowserDeadlineError) {
      expired = true;
      return err(deadlineCollectFailure(e, "action-deadline"));
    }
    return err({
      reason: UnverifiedReason.StateUnreachable,
      page_disposition: "reuse",
      diagnostics: [
        {
          code: "action-failed",
          message: `action "${action.action_id}" could not be performed: ${String(e).split("\n")[0]}`,
        },
      ],
    });
  }
}

export async function captureTransition(
  page: Page,
  options: CaptureOptions,
): Promise<Result<TransitionCapture, CollectFailure>> {
  try {
    return await captureTransitionUnguarded(page, options);
  } catch (error) {
    if (!(error instanceof BrowserDeadlineError)) throw error;
    return err(deadlineCollectFailure(error, "transition-deadline"));
  }
}

async function captureTransitionUnguarded(
  page: Page,
  options: CaptureOptions,
): Promise<Result<TransitionCapture, CollectFailure>> {
  const validated = validateBinding(options.binding);
  if (!validated.ok)
    return err({
      reason: UnverifiedReason.ContractInvalid,
      page_disposition: "reuse",
      diagnostics: [
        { code: "binding-invalid", message: `${validated.error.path}: ${validated.error.message}` },
      ],
    });
  const binding = validated.value;
  const action = binding.actions.find((a) => a.action_id === options.action_id);
  if (action === undefined)
    return err({
      reason: UnverifiedReason.ContractInvalid,
      page_disposition: "reuse",
      diagnostics: [
        {
          code: "action-undeclared",
          message: `binding ${binding.binding_id} declares no action "${options.action_id}"`,
        },
      ],
    });
  const from = binding.states.find((s) => s.state_id === options.from_state);
  const to = binding.states.find((s) => s.state_id === action.expected_after_state);
  if (from === undefined || to === undefined)
    return err({
      reason: UnverifiedReason.ContractInvalid,
      page_disposition: "reuse",
      diagnostics: [
        {
          code: "state-undeclared",
          message: `from "${options.from_state}" or after "${action.expected_after_state}" is not a declared state`,
        },
      ],
    });

  const measured = options.require_timing === true || action.response !== undefined;
  const ready = measured ? await awaitScenarioReadiness(page, binding, options.readiness.timeout_ms) : undefined;
  if (ready !== undefined && !ready.ok) return ready;

  // S8 — confirm the before state by observation, then capture.
  const beforeObserved = await awaitConfirmation(
    page,
    binding,
    from.confirmation,
    options.readiness.timeout_ms,
  );
  if (!beforeObserved.holds) {
    return err({
      reason: UnverifiedReason.StateUnreachable,
      page_disposition: "reuse",
      diagnostics: [
        {
          code: "before-unconfirmed",
          message: `before state "${from.state_id}" was not observed: ${beforeObserved.observed}`,
        },
      ],
    });
  }
  const snapshot = (state_id: string, side: "before" | "after", scrolled_subjects: readonly string[] = []) => withSnapshotPresentation(page, options.snapshot_presentation ?? "authored", options.readiness.timeout_ms, async () => {
    await options.settle_served_assets?.();
    const result = await collectSnapshot(page, {
      binding, state_id, manifest_ref: options.manifest_ref, readiness: options.readiness,
      ...(options.served_assets !== undefined ? { served_assets: options.served_assets() } : {}),
      ...(options.custom_property_reads !== undefined ? { custom_property_reads: options.custom_property_reads } : {}),
      ...(options.scope_reads !== undefined ? { scope_reads: options.scope_reads } : {}),
      ...(options.text_reads !== undefined ? { text_reads: options.text_reads } : {}),
      ...(options.fieldsFor ? { fields: options.fieldsFor(state_id, side) } : {}),
      ...(options.observe_subjects !== undefined ? { observe_subjects: options.observe_subjects } : {}),
      ...(options.aria_reads !== undefined ? { aria_reads: options.aria_reads } : {}),
      ...(options.text_size_px !== undefined ? { text_size_px: options.text_size_px } : {}),
      ...(scrolled_subjects.length > 0 ? { scrolled_subjects } : {}),
    });
    if (!result.ok && result.error.page_disposition === "discard")
      throw new BrowserDeadlineError("transition snapshot discard", options.readiness.timeout_ms + 1000);
    return result;
  });
  const before = await snapshot(from.state_id, "before", options.before_source?.scrolled_subjects);
  if (!before.ok) return before;
  if (options.before_source !== undefined && before.value.environment.load_identity !== options.before_source.load_identity)
    return err({
      reason: UnverifiedReason.StateUnreachable,
      page_disposition: "reuse",
      diagnostics: [
        {
          code: "before-reloaded",
          message: `before state "${from.state_id}" was re-established on load ${options.before_source.load_identity}, but its snapshot was taken on load ${before.value.environment.load_identity ?? "unknown"}: the document reloaded`,
        },
      ],
    });

  // The application can finish rendering a different state while acknowledging
  // the capture. Never dispatch input against that replacement.
  const settledBefore = confirmationInSnapshot(before.value, from.confirmation);
  if (!settledBefore.holds) return err({
    reason: UnverifiedReason.StateUnreachable,
    page_disposition: "reuse",
    diagnostics: [{ code: "before-unconfirmed", message: `before state "${from.state_id}" was lost in the settled snapshot: ${settledBefore.observed}` }],
  });

  if (options.require_new_confirmation && (await observeConfirmation(page, binding, to.confirmation, options.readiness.timeout_ms)).holds)
    return err({
      reason: UnverifiedReason.StateUnreachable,
      page_disposition: "reuse",
      diagnostics: [{ code: "preexisting-confirmation", message: `text confirming "${to.state_id}" already held before action "${action.action_id}"` }],
    });

  // S9 — the declared action through the real input pipeline.
  const performed = ready?.ok
    ? await performMeasuredAction(page, binding, action, { scenario_generation: ready.value.generation, require_timing: true, dispatch_timeout_ms: options.readiness.timeout_ms })
    : await performAction(page, binding, action, options.readiness.timeout_ms);
  if (!performed.ok) return performed;

  // S10 — confirm the after state by observation (a label is not a confirmation).
  const afterObserved = await awaitConfirmation(
    page,
    binding,
    to.confirmation,
    options.readiness.timeout_ms,
  );
  if (!afterObserved.holds) {
    return err({
      reason: UnverifiedReason.StateUnreachable,
      page_disposition: "reuse",
      diagnostics: [
        {
          code: "after-unconfirmed",
          message: `after state "${to.state_id}" was never observed within ${options.readiness.timeout_ms}ms (last observation: ${afterObserved.observed || "none"})`,
        },
      ],
    });
  }

  if (options.after_confirmed !== undefined) await options.after_confirmed();
  // S11 — capture the after state under the SAME manifest.
  const after = await snapshot(to.state_id, "after");
  if (!after.ok) return after;
  // The live confirmation authorizes the edit. Only the settled observation
  // establishes which state the assertions actually measure.
  const settledAfter = confirmationInSnapshot(after.value, to.confirmation);
  if (!settledAfter.holds) return err({
    reason: UnverifiedReason.StateUnreachable,
    page_disposition: "reuse",
    diagnostics: [{ code: "after-unconfirmed", message: `after state "${to.state_id}" was lost in the settled snapshot: ${settledAfter.observed}` }],
  });
  return ok({
    action_id: action.action_id,
    before: before.value,
    after: after.value,
    after_confirmation: { confirmation: to.confirmation, observed: settledAfter.observed },
    ...(ready?.ok && performed.ok && performed.value !== undefined ? { interaction: performed.value } : {}),
  });
}
