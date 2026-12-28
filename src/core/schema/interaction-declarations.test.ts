// NOTE acceptance must preserve timing declarations, not silently strip their fields.
import { describe, expect, test } from "bun:test";
import { ActionKind, decodeBinding } from "./binding-schema";
import { validateBinding } from "../validate/binding-validate";
import { controlsBinding } from "../test-support";
import { timingBinding, visibleDone, visiblePending } from "../../browser/interaction-test-support";

describe("binding timing declarations — strict data and compatibility", () => {
  test("legacy bindings decode without invented readiness", () => {
    const result = decodeBinding(controlsBinding());
    expect(result.ok).toBe(true);
    if (result.ok) expect("scenario_readiness" in result.value).toBe(false);
  });
  for (const response of [
    { kind: "immediate", visible: visibleDone },
    { kind: "async", pending: visiblePending, complete: visibleDone, completion_timeout_ms: 800 },
    { kind: "native-suppressed", unchanged_state: "default" },
  ] as const) {
    test(`preserves valid ${response.kind} and application-owned readiness data`, () => {
      const base = timingBinding();
      const binding = { ...base, actions: [{ ...base.actions[0]!, action: response.kind === "native-suppressed" ? { kind: ActionKind.NativeDisabledActivate, subject: "control" } : base.actions[0]!.action, response, expected_after_state: response.kind === "native-suppressed" ? "default" : "advanced" }] };
      const decoded = decodeBinding(binding);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;
      expect(decoded.value.scenario_readiness).toEqual(binding.scenario_readiness!);
      expect(decoded.value.actions[0]!.response).toEqual(response);
      expect(validateBinding(decoded.value).ok).toBe(true);
    });
  }
  for (const budget of [0, -1, Infinity, NaN]) {
    test(`rejects nonpositive/nonfinite readiness and completion budgets (${budget})`, () => {
      const base = timingBinding();
      expect(decodeBinding({ ...base, scenario_readiness: { ...base.scenario_readiness!, timeout_ms: budget } }).ok).toBe(false);
      expect(decodeBinding({ ...base, actions: [{ ...base.actions[0]!, response: { kind: "async", pending: visiblePending, complete: visibleDone, completion_timeout_ms: budget } }] }).ok).toBe(false);
    });
  }
  for (const response of [
    { kind: "async", pending: visiblePending, complete: visibleDone },
    { kind: "immediate", visible: { ...visibleDone, callback: "() => true" } },
    { kind: "immediate", visible: { subject: "answer", observation: { kind: "attribute", attribute: "class", equals: "advanced" } } },
    { kind: "immediate", visible: { subject: "answer", observation: { kind: "style", property: "display", equals: "block" } } },
    { kind: "immediate", visible: { ...visibleDone, script: "document.body.click()" } },
  ]) {
    test(`rejects missing budget/executable/unsupported response ${JSON.stringify(response)}`, () => {
      const base = timingBinding();
      expect(decodeBinding({ ...base, actions: [{ ...base.actions[0]!, response }] }).ok).toBe(false);
    });
  }
  test("refuses dangling readiness, visible and unchanged-state references", () => {
    const base = timingBinding();
    for (const candidate of [
      { ...base, scenario_readiness: { confirmation: { subject: "ghost", count: 1 }, timeout_ms: 1000 } },
      { ...base, actions: [{ ...base.actions[0]!, response: { kind: "immediate", visible: { ...visibleDone, subject: "ghost" } } }] },
      { ...base, actions: [{ ...base.actions[0]!, action: { kind: ActionKind.NativeDisabledActivate, subject: "control" }, response: { kind: "native-suppressed", unchanged_state: "ghost" } }] },
    ]) expect(validateBinding(candidate as never).ok).toBe(false);
  });
  test("refuses suppression on click and visible latency on native disabled action", () => {
    const base = timingBinding();
    expect(validateBinding({ ...base, actions: [{ ...base.actions[0]!, response: { kind: "native-suppressed", unchanged_state: "default" } }] } as never).ok).toBe(false);
    expect(validateBinding({ ...base, actions: [{ ...base.actions[0]!, action: { kind: ActionKind.NativeDisabledActivate, subject: "control" } }] } as never).ok).toBe(false);
  });
});
