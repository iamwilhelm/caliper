import { describe, expect, test } from "bun:test";
import { controlsBinding } from "../test-support";
import { ActionKind, decodeBinding } from "./binding-schema";
import { validateBinding } from "../validate/binding-validate";

const hoverAction = {
  action_id: "preview-rule",
  action: { kind: "hover", subject: "control" },
  expected_after_state: "advanced",
} as const;

describe("binding hover action — declarative pointer transition", () => {
  test("decodes and validates a hover action targeting a declared semantic subject", () => {
    const input = { ...controlsBinding(), actions: [...controlsBinding().actions, hoverAction] };
    const decoded = decodeBinding(JSON.parse(JSON.stringify(input)) as unknown);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.actions.at(-1)?.action).toEqual({ kind: ActionKind.Hover, subject: "control" });
    expect(validateBinding(decoded.value).ok).toBe(true);
  });

  test("rejects a hover action targeting an undeclared subject", () => {
    const input = {
      ...controlsBinding(),
      actions: [...controlsBinding().actions, {
        ...hoverAction,
        action: { kind: "hover", subject: "missing-rule-row" },
      }],
    };
    const decoded = decodeBinding(JSON.parse(JSON.stringify(input)) as unknown);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const validated = validateBinding(decoded.value);
    expect(validated.ok).toBe(false);
    if (!validated.ok) expect(JSON.stringify(validated.error)).toContain("missing-rule-row");
  });

  test("rejects callback or script fields instead of accepting synthetic hover state mutation", () => {
    for (const forbidden of [
      { callback: "setHovered(true)" },
      { script: "document.body.dataset.hovered = 'true'" },
    ]) {
      const decoded = decodeBinding(JSON.parse(JSON.stringify({
        ...controlsBinding(),
        actions: [...controlsBinding().actions, { ...hoverAction, action: { ...hoverAction.action, ...forbidden } }],
      })) as unknown);
      expect(decoded.ok).toBe(false);
    }
  });
});

