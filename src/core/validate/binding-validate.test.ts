// proves ADR-0094:D2 (bindings locate, never judge) / SIS-1340:AC1 / SIS-1340:AC9 / R8 / I7 / AC6 / AC26 (binding half)
// Plausible violators: a validator that rejects every binding (the faithful control catches it); a
// permissive decoder that drops `expected`/`assert` keys instead of rejecting them; a state whose
// `confirmation` is a bare label ("advanced") accepted as if it were an observation predicate.
import { describe, expect, test } from "bun:test";
import { CardinalityKind } from "../enums";
import { confirmAdvanced, controlsBinding, faultStep, faultTrigger, one, stallTrigger, without, workerOutcomesBinding } from "../test-support";
import { ActionKind } from "../schema/binding-schema";
import { validateBinding } from "./binding-validate";

describe("binding-validate — faithful binding (negative control)", () => {
  test("the calibration controls binding validates", () => {
    expect(validateBinding(controlsBinding()).ok).toBe(true);
  });
});

describe("binding-validate — no predicates, expected values, or callbacks (I7 / AC6)", () => {
  test("a subject carrying `expected` is rejected naming the path", () => {
    const b = controlsBinding();
    const bad = { ...b, subjects: [{ ...b.subjects[0]!, expected: { height: 44 } }] };
    const res = validateBinding(bad as never);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(JSON.stringify(res.error)).toContain("expected");
  });

  test("a subject carrying `assert` is rejected", () => {
    const b = controlsBinding();
    expect(validateBinding({ ...b, subjects: [{ ...b.subjects[0]!, assert: "height >= 44" }] } as never).ok).toBe(false);
  });

  test("an action carrying a `callback` / `script` is rejected", () => {
    const b = controlsBinding();
    expect(validateBinding({ ...b, actions: [{ ...b.actions[0]!, callback: "() => true" }] } as never).ok).toBe(false);
    expect(validateBinding({ ...b, actions: [{ ...b.actions[0]!, script: "document.body.classList.add('advanced')" }] } as never).ok).toBe(false);
  });

  test("a state carrying `expected_style` inference is rejected", () => {
    const b = controlsBinding();
    expect(validateBinding({ ...b, states: [{ ...b.states[0]!, expected_style: { font_size: "12px" } }, b.states[1]!] } as never).ok).toBe(false);
  });
});

describe("binding-validate — state confirmation is observed data, not a label (AC26 / R19)", () => {
  test("a state whose confirmation is the bare label `advanced` is rejected", () => {
    const b = controlsBinding();
    const bad = { ...b, states: [b.states[0]!, { ...b.states[1]!, confirmation: "advanced" }] };
    expect(validateBinding(bad as never).ok).toBe(false);
  });

  test("a state without a confirmation is rejected", () => {
    const b = controlsBinding();
    const noConfirm = without(b.states[1]!, "confirmation");
    expect(validateBinding({ ...b, states: [b.states[0]!, noConfirm] } as never).ok).toBe(false);
  });

  test("a confirmation must name a subject the binding declares", () => {
    const b = controlsBinding();
    const bad = { ...b, states: [b.states[0]!, { ...b.states[1]!, confirmation: { ...confirmAdvanced, subject: "ghost" } }] };
    expect(validateBinding(bad).ok).toBe(false);
  });

  test("an action whose expected_after_state is not a declared state is rejected", () => {
    const b = controlsBinding();
    const bad = { ...b, actions: [{ ...b.actions[0]!, expected_after_state: "done" }] };
    expect(validateBinding(bad).ok).toBe(false);
  });

  test("an action targeting an undeclared subject is rejected", () => {
    const b = controlsBinding();
    const bad = { ...b, actions: [{ ...b.actions[0]!, action: { kind: ActionKind.Click, subject: "ghost" } }] };
    expect(validateBinding(bad).ok).toBe(false);
  });

  test("capture_subject must name a declared semantic subject", () => {
    const b = controlsBinding();
    const framed = { ...b, states: b.states.map((state, index) => index === 0 ? { ...state, capture_subject: "control" } : state) };
    expect(validateBinding(framed).ok).toBe(true);
    const missing = { ...b, states: b.states.map((state, index) => index === 0 ? { ...state, capture_subject: "ghost" } : state) };
    expect(validateBinding(missing).ok).toBe(false);
  });
});

describe("binding-validate — evidence framing", () => {
  test("accepts a declared semantic capture subject and rejects an undeclared one", () => {
    const b = controlsBinding();
    const framed = { ...b, states: b.states.map((state, index) => index === 0 ? { ...state, capture_subject: "control" } : state) };
    expect(validateBinding(framed).ok).toBe(true);
    const missing = { ...b, states: b.states.map((state, index) => index === 0 ? { ...state, capture_subject: "ghost" } : state) };
    const result = validateBinding(missing);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.path).toBe("states.0.capture_subject");
  });
});

describe("binding-validate — identity invariants (§5 b)", () => {
  test("two subjects with the same semantic_id are a validation error", () => {
    const b = controlsBinding();
    const dup = { ...b, subjects: [...b.subjects, { semantic_id: "control", locator: "button", expected_cardinality: one }] };
    expect(validateBinding(dup).ok).toBe(false);
  });

  test("two states with the same state_id are a validation error", () => {
    const b = controlsBinding();
    expect(validateBinding({ ...b, states: [...b.states, b.states[0]!] }).ok).toBe(false);
  });

  test("two actions with the same action_id are a validation error naming the second declaration", () => {
    const b = controlsBinding();
    const r = validateBinding({ ...b, actions: [...b.actions, b.actions[0]!] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.path).toBe(`actions.${b.actions.length}.action_id`);
      expect(r.error.message).toContain(`duplicate action_id "${b.actions[0]!.action_id}"`);
    }
  });

  test("Exactly cardinality requires a positive integer n", () => {
    const b = controlsBinding();
    const zero = { ...b, subjects: [{ ...b.subjects[0]!, expected_cardinality: { kind: CardinalityKind.Exactly, n: 0 } }] };
    expect(validateBinding(zero as never).ok).toBe(false);
  });

  test("native_control_inventory must declare a scope locator (R21 governed surface)", () => {
    const b = controlsBinding();
    expect(validateBinding({ ...b, native_control_inventory: { scope_locator: "" } }).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC4 / R7 / R8 / R22 (pattern never the document) / IT8 (validator half) / KTD2
// A fault step must name a DECLARED trigger; a stub needs the message the engine renders; a pattern that
// would intercept the document (`**`, `*`) is the source-mutating trigger R22 forbids.
// Plausible violators: a validator that accepts an undeclared trigger id (the step then silently installs
// nothing and the fault row reads `applied: false` for the wrong reason); one that lets `**` through.
const problemText = (b: unknown) => {
  const res = validateBinding(b);
  if (res.ok) throw new Error("expected a validation failure");
  return { path: res.error.path, text: JSON.stringify(res.error) };
};

describe("binding-validate — fault triggers and fault steps (R7 / R8 / R22 / KTD2)", () => {
  test("the worker-outcomes binding (two declared triggers, fault steps naming them, one observed asset) validates — negative control", () => {
    expect(validateBinding(workerOutcomesBinding()).ok).toBe(true);
  });

  test("a fault step naming an undeclared trigger is rejected, naming the ghost id and the state path", () => {
    const b = workerOutcomesBinding();
    const bad = { ...b, states: b.states.map((s) => (s.state_id === "induced-layout-rejection" ? { ...s, setup: [s.setup[0]!, faultStep("ghost-trigger")] } : s)) };
    const problem = problemText(bad);
    expect(problem.text).toContain("ghost-trigger");
    expect(problem.path).toMatch(/^states\.1\.setup\.1/);
  });

  test("a route-fulfill-stub trigger without a message is rejected at fault_triggers.0 (the stub's diagnostic IS the message)", () => {
    const problem = problemText(workerOutcomesBinding({ fault_triggers: [without(faultTrigger(), "message"), stallTrigger()] }));
    expect(problem.path).toMatch(/^fault_triggers\.0/);
    expect(problem.text).toMatch(/message/);
  });

  test("a route-abort trigger needs no message (negative control for the rule above)", () => {
    expect(validateBinding(workerOutcomesBinding({ fault_triggers: [stallTrigger(), faultTrigger()] })).ok).toBe(true);
  });

  test("R22 / IT8: a url_pattern of `**` or `*` is rejected — it would intercept the document itself", () => {
    for (const url_pattern of ["**", "*"]) {
      const problem = problemText(workerOutcomesBinding({ fault_triggers: [faultTrigger({ url_pattern }), stallTrigger()] }));
      expect({ url_pattern, path: problem.path }).toEqual({ url_pattern, path: expect.stringMatching(/^fault_triggers\.0/) });
      expect(problem.text).toMatch(/url_pattern/);
    }
  });

  test("two triggers with the same trigger_id are rejected naming the duplicate", () => {
    const problem = problemText(workerOutcomesBinding({ fault_triggers: [faultTrigger(), faultTrigger({ mechanism: stallTrigger().mechanism, fault_kind: stallTrigger().fault_kind })] }));
    expect(problem.text).toContain("reject");
    expect(problem.path).toMatch(/^fault_triggers/);
  });

  // Regression: review TR-0159 F-5 — the CLI files trigger witnesses in the served-asset observer under
  // `trigger:<id>`; a declared asset in that namespace would be filtered out of the closing evidence.
  test("an observed_asset whose asset_id uses the reserved `trigger:` namespace is rejected naming the id", () => {
    const b = workerOutcomesBinding();
    const problem = problemText({ ...b, observed_assets: [...(b.observed_assets ?? []), { asset_id: "trigger:reject", url_pattern: "**/other.js" }] });
    expect(problem.text).toContain("trigger:reject");
    expect(problem.path).toMatch(/^observed_assets/);
  });

  test("a trigger declared but never used by any state still validates (declaring is not applying)", () => {
    const b = workerOutcomesBinding();
    const unused = { ...b, states: b.states.map((s) => ({ ...s, setup: s.setup.filter((step) => step.kind !== "fault") })) };
    expect(validateBinding(unused).ok).toBe(true);
  });

  test("a fault step in a binding that declares no triggers at all is rejected, naming the step's trigger id", () => {
    const b = workerOutcomesBinding();
    const bare = without({ ...b }, "fault_triggers");
    const problem = problemText(bare);
    expect(problem.text).toContain("reject");
  });
});

// ------------------------------------------------------------------ SIS-1818
// proves ADR-0094:D63 (a new setup step is a member of the closed `SetupStepKind` set, decoded and validated when the
//        binding loads; a free-form string step does not load) / ADR-0094:D67 (the data-change step's shape) /
//        ADR-0094:D71 (the scroll step's shape and its load refusals) · plan-0651 U1 / KTD2
// Plausible violators: a step member written as `Schema.String` or a catch-all record (the free-form, typo and
// extra-key controls); a scroll check that reads `dx ?? dy` and accepts `{ dy: 0 }`; a check that accepts a subject
// declared `at-least-one`; a schema `default` for `dx` that adds a key to the decoded step (D27's identity guard).
// Negative controls: a well-formed step of each kind loads, and `{ dy: 0, dx: 40 }` loads.
const DATA_CHANGE = "data-change";
const SCROLL = "scroll";

/** The calibration controls binding with one scrollable subject and a `list` subject declared at-least-one. */
const stepsBinding = (steps: readonly unknown[]): unknown => {
  const b = controlsBinding();
  return {
    ...b,
    subjects: [
      ...b.subjects,
      { semantic_id: "scroller", locator: '[data-subject="scroller"]', expected_cardinality: one },
      { semantic_id: "rows", locator: '[data-subject="row"]', expected_cardinality: { kind: CardinalityKind.AtLeastOne } },
    ],
    states: b.states.map((state, index) => (index === 1 ? { ...state, setup: [...state.setup, ...steps] } : state)),
  };
};

// NOTE A refusal counts only when it is for the step's own reason. Before the two members exist every such step is
// refused because its `kind` is not in the closed set, which is the wrong reason: `ownReason` is false then, so each
// refusal below stays red until the member exists and the refusal comes from the shape or the D71 check.
const KIND_UNKNOWN = /actual \\?"(scroll|data-change)\\?"/;
const refused = (steps: readonly unknown[]) => {
  const res = validateBinding(stepsBinding(steps));
  const text = res.ok ? "" : JSON.stringify(res.error);
  return { ok: res.ok, text, ownReason: !res.ok && !KIND_UNKNOWN.test(text) && (res.error.path.startsWith("states.1.setup") || res.error.path.startsWith("states.1")) };
};
const expectOwnRefusal = (steps: readonly unknown[]) => {
  const r = refused(steps);
  expect({ ok: r.ok, ownReason: r.ownReason, text: r.text }).toEqual({ ok: false, ownReason: true, text: r.text });
  return r;
};

describe("binding-validate — ADR-0094:D63, ADR-0094:D67: the data-change step is a closed member", () => {
  test("ADR-0094:D67: `{ kind: \"data-change\", change_id }` loads (negative control for refuse-all)", () => {
    expect(validateBinding(stepsBinding([{ kind: DATA_CHANGE, change_id: "row-10-result-lands" }])).ok).toBe(true);
  });

  test("ADR-0094:D67, ADR-0094:D27: a decoded data-change step is deep-equal to its JSON (no defaulted key)", () => {
    const step = { kind: DATA_CHANGE, change_id: "row-10-result-lands" };
    const res = validateBinding(stepsBinding([step]));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // NOTE: the step is the binding's raw JSON, so its `kind` is a string; widen the decoded side to compare the two values.
    expect(res.value.states[1]!.setup.at(-1) as unknown).toEqual(step);
  });

  test("ADR-0094:D63: a data-change step with no change_id does not load", () => {
    expectOwnRefusal([{ kind: DATA_CHANGE }]);
  });

  test("ADR-0094:D63: a data-change step with an empty change_id does not load", () => {
    expectOwnRefusal([{ kind: DATA_CHANGE, change_id: "" }]);
  });

  test("ADR-0094:D63: a data-change step with an extra key (the body to write) does not load — the engine never carries the change", () => {
    expectOwnRefusal([{ kind: DATA_CHANGE, change_id: "c1", writes: [{ op: "update", table: "t", row: { id: "1" } }] }]);
  });

  test("ADR-0094:D63: a step written as a free-form string does not load", () => {
    expectOwnRefusal(["data-change c1"]);
  });

  test("ADR-0094:D63: a misspelled kind (`datachange`) does not load and does not fall to an extension", () => {
    expectOwnRefusal([{ kind: "datachange", change_id: "c1" }]);
  });
});

describe("binding-validate — ADR-0094:D63, ADR-0094:D71: the scroll step is a closed member with load refusals", () => {
  test("ADR-0094:D71: `{ kind: \"scroll\", subject, dy }` on a `one` subject loads (negative control)", () => {
    expect(validateBinding(stepsBinding([{ kind: SCROLL, subject: "scroller", dy: 240 }])).ok).toBe(true);
  });

  test("ADR-0094:D71: `{ dy: 0, dx: 40 }` loads — only both-zero is refused (negative control for a `dx ?? dy` check)", () => {
    expect(validateBinding(stepsBinding([{ kind: SCROLL, subject: "scroller", dy: 0, dx: 40 }])).ok).toBe(true);
  });

  test("ADR-0094:D71: a negative distance loads (the amount is a distance from where the subject is)", () => {
    expect(validateBinding(stepsBinding([{ kind: SCROLL, subject: "scroller", dy: -120 }])).ok).toBe(true);
  });

  test("ADR-0094:D71, ADR-0094:D27: a scroll step without `dx` decodes with no `dx` key added", () => {
    const step = { kind: SCROLL, subject: "scroller", dy: 240 };
    const res = validateBinding(stepsBinding([step]));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // NOTE: the step is the binding's raw JSON, so its `kind` is a string; widen the decoded side to compare the two values.
    expect(res.value.states[1]!.setup.at(-1) as unknown).toEqual(step);
    expect(Object.keys(res.value.states[1]!.setup.at(-1)!)).not.toContain("dx");
  });

  test("ADR-0094:D71: `dy: 0` with no `dx` does not load (dx defaults to 0, so both are 0)", () => {
    expectOwnRefusal([{ kind: SCROLL, subject: "scroller", dy: 0 }]);
  });

  test("ADR-0094:D71: `dy: 0, dx: 0` does not load", () => {
    expectOwnRefusal([{ kind: SCROLL, subject: "scroller", dy: 0, dx: 0 }]);
  });

  test("ADR-0094:D71: a subject the binding does not declare does not load, naming the subject", () => {
    const r = expectOwnRefusal([{ kind: SCROLL, subject: "ghost", dy: 100 }]);
    expect(r.text).toContain("ghost");
  });

  test("ADR-0094:D71: a subject declared `at-least-one` (not `one`) does not load, naming the subject", () => {
    const r = expectOwnRefusal([{ kind: SCROLL, subject: "rows", dy: 100 }]);
    expect(r.text).toContain("rows");
  });

  test("ADR-0094:D71: a non-finite `dy` does not load", () => {
    for (const dy of [Number.POSITIVE_INFINITY, Number.NaN, "100", null]) {
      expectOwnRefusal([{ kind: SCROLL, subject: "scroller", dy }]);
    }
  });

  test("ADR-0094:D71: a non-finite `dx` does not load", () => {
    for (const dx of [Number.NEGATIVE_INFINITY, Number.NaN, "40"]) {
      expectOwnRefusal([{ kind: SCROLL, subject: "scroller", dy: 100, dx }]);
    }
  });

  test("ADR-0094:D63: a scroll step with no subject, or with no dy, does not load", () => {
    expectOwnRefusal([{ kind: SCROLL, dy: 100 }]);
    expectOwnRefusal([{ kind: SCROLL, subject: "scroller" }]);
  });

  test("ADR-0094:D63: a scroll step with an extra key (`to`, an absolute offset) does not load", () => {
    expectOwnRefusal([{ kind: SCROLL, subject: "scroller", dy: 100, to: 400 }]);
  });
});
