import type { Binding } from "../schema/binding-schema";
import type { Viewport } from "../scope/scope";
import { words } from "./binding";
import type { Block } from "./source";
import { fail } from "./style";

export const DEFAULT_VIEWPORTS: readonly Viewport[] = [{ w: 375, h: 812 }, { w: 1280, h: 720 }];

export type ExecutionMatrix = {
  readonly states: readonly string[];
  readonly transition_only: readonly string[];
  readonly viewports: readonly Viewport[];
  /** A recommendation to the trusted host, never permission to execute code. */
  readonly defects?: string;
};

export function viewportSize(input: string): Viewport | undefined {
  const size = /^([1-9]\d*)x([1-9]\d*)$/.exec(input);
  if (!size) return undefined;
  const [w, h] = [Number(size[1]), Number(size[2])] as const;
  return Number.isSafeInteger(w) && Number.isSafeInteger(h) ? { w, h } : undefined;
}

/** Only the entry file selects a run. Repeated enter lines preserve keyboard/pointer setup order.
 * With no enter lines each state is an entry unless reserved for transition captures. */
export function executionMatrix({ head, body }: Block, binding: Binding, hasInline: boolean): ExecutionMatrix {
  if (head.path) fail(head, "declare the matrix in the entry file");
  if (head.text !== "matrix" || !body.length) fail(head, "expected matrix with one or more options");
  const declared = binding.states.map(s => s.state_id);
  const entries: string[] = [];
  const destinations: string[] = [];
  let viewports: Viewport[] | undefined;
  let defects: string | undefined;
  for (const line of body) {
    const [kind, ...values] = words(line);
    if (!values.length) fail(line, "use an @matrix option such as enter: NAME;");
    if (kind === "enter" || kind === "transition-only") {
      for (const state of values) {
        if (!declared.includes(state)) fail(line, "unknown state " + state);
        if (entries.includes(state) || destinations.includes(state)) fail(line, "duplicate matrix state " + state);
        if (kind === "transition-only") {
          if (!binding.actions.some(a => a.expected_after_state === state)) fail(line, state + " is not an action destination");
          destinations.push(state);
        } else entries.push(state);
      }
    } else if (kind === "viewports") {
      if (viewports || new Set(values).size !== values.length) fail(line, "duplicate matrix viewport");
      viewports = values.map(v => viewportSize(v) ?? fail(line, "expected a positive viewport WxH"));
    } else if (kind === "defects") {
      if (defects) fail(line, "duplicate matrix defects");
      const value = values[0]!;
      if (values.length !== 1 || (value !== "inline" && !/^[\w-]+\.(?:json|dvl)$/.test(value)))
        fail(line, "expected defects: inline; or a sibling defects file");
      if (value === "inline" && !hasInline) fail(line, "no inline defects in this file");
      if (value !== "inline" && hasInline) fail(line, "choose one source of defects");
      defects = value;
    } else fail(line, "unknown matrix option " + kind);
  }
  const states = entries.length ? entries : declared.filter(id => !destinations.includes(id));
  if (!states.length) fail(head, "matrix needs at least one entry state");
  if (states.some(id => id.trim() !== id || id.includes(",") || id.startsWith("--")))
    fail(head, "entry state cannot contain commas, start with -- or have surrounding whitespace");
  return { states, transition_only: destinations, viewports: viewports ?? DEFAULT_VIEWPORTS, ...(defects && { defects }) };
}
