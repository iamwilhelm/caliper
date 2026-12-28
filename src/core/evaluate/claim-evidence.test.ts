import { compileFixture } from "../test-binding";
import { expect, test } from "bun:test";
import { FreshnessDecision, InstanceState, ObservationCapability, UnverifiedReason } from "../enums";
import { SetupStepKind } from "../schema/binding-schema";
import type { Snapshot, TransitionCapture } from "../schema/snapshot-schema";
import {
  WORKER_REV, SAMPLE_REV, WORKER_OUTCOMES_STATES, controlsBinding, element, freshness,
  manifestRef, obligationsFor, profileV1, snapshot, stableCapture, subject, triggerRecord,
  workerOutcomesBinding, workerOutcomesObligations, workerOutcomesSnapshot,
} from "../test-support";
import { evaluate, type EvaluateInput } from "./evaluate";

const header = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
`;
const height = `@state default {
  @rule height C5 [mobile] { control { height: >= $touch-target-min-mobile; } }
}
`;
const answer = `@state default {
  @rule answer C18 [mobile] { answer { text: "The browser holds the token."; } }
}
`;

function rows(dvl: string, { binding, obligations, ...captures }: Omit<EvaluateInput, "program" | "run_id" | "engine_version">) {
  const program = compileFixture(dvl, { binding, obligations, profile: profileV1() });
  if (!program.ok) throw Error(program.error);
  const result = evaluate({
    run_id: "probe", engine_version: "0.1.0", program: program.value, binding, obligations, ...captures,
  });
  if (!result.ok) throw Error(result.error.message);
  return result.value.instances;
}

const controls = {
  binding: controlsBinding(), obligations: obligationsFor(["DSB-9200:C5", "DSB-9200:C18"]),
  snapshots: [snapshot()], transitions: [],
};

test("an authored capability can add a requirement but cannot replace the operation's measurement", () => {
  const judge = (source: string, ...capability_envelope: ObservationCapability[]) =>
    rows(header + source, { ...controls, snapshots: [snapshot({ capability_envelope })] })[0]!;
  const extra = height.replace("[mobile]", "[mobile visible-text]");
  const { LayoutBox, VisibleText, Presence } = ObservationCapability;
  for (const only of [VisibleText, LayoutBox]) {
    expect(judge(extra, only)).toMatchObject({ state: InstanceState.Unverified, reason: UnverifiedReason.CapabilityUnsupported });
  }
  expect(judge(extra, LayoutBox, VisibleText).state).toBe(InstanceState.Pass);
  expect(judge(height.replace("height: >= $touch-target-min-mobile", "instances: 1"), Presence).state).toBe(InstanceState.Pass);
  const text = answer.replace("[mobile]", "[mobile presence]");
  expect(rows(header + text, { ...controls, snapshots: [snapshot({ capability_envelope: [Presence] })] })[1]?.state).toBe(InstanceState.Pass);
});

function hashes(source: string) {
  return rows(header + source, controls).map(({ source_obligation_id, state, rule_sha256 }) => [source_obligation_id, state, rule_sha256]);
}

test("ledger hashes track the resolved claim independently of source position and instruction number", () => {
  // Recorded on 02e7304155 before the SSA migration.
  const expected = [
    ["DSB-9200:C5", "pass", "17f00076a11a3ad9023e4c89e212dd6209328ba56ec6645f95b83a1ffb69ed74"],
    ["DSB-9200:C18", "pass", "7b674830a38324d371fb4c4a035abb6e6089ff4f9361e9f2da0349191b9e1410"],
  ];
  expect(hashes(height + answer)).toEqual(expected);
  expect(hashes(answer + "\n" + height)).toEqual(expected);
  const changed = hashes(height + answer.replace("token.", "password."));
  expect(changed[0]).toEqual(expected[0]!);
  expect(changed[1]?.[1]).toBe("fail");
  expect(changed[1]?.[2]).not.toEqual(expected[1]![2]);
});

test("a rejected claim reports the affected DVL lines while a valid sibling still passes", () => {
  const malformed = `@state default {
  @rule height C5 [mobile] {
    @range control {
      measurement: "rect.height";
      unit: "ratio";
      min: 44;
      tolerance: 0;
    }
  }
}
`;
  const [bad, valid] = rows(header + malformed + answer, controls);
  expect(bad).toMatchObject({
    state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid,
    diagnostics: [expect.objectContaining({ message: expect.stringMatching(/lines 7–12.*height.*css-px/) })],
  });
  expect(valid?.state).toBe(InstanceState.Pass);
});

test("a repeated subject cannot hide a second cardinality, and only its claim is invalid", () => {
  const pair = (state_id: string, text: string) => snapshot({ state_id, subjects: [
    subject("control", [element({ text: { text_content: "Next", rendered_text: "Next" } })]),
    subject("answer", [element({ text: { text_content: text, rendered_text: text } })]),
  ] });
  const compare = (subjects: string, after = "First") => rows(header + height + `@state default {
  @rule compare C18 [mobile] { @same-as ${subjects} { state: advanced; } }
}`, { ...controls, snapshots: [pair("default", "First"), pair("advanced", after)] });
  const distinct = "control, answer";
  expect(compare(distinct)[1]?.state).toBe(InstanceState.Pass);
  expect(compare(distinct, "Changed")[1]?.state).toBe(InstanceState.Fail);
  for (const [first, second] of [["one", "2"], ["2", "one"], ["one", "one"]]) {
    const [valid, duplicate] = compare(`${first} control, ${second} control`);
    expect(valid?.state).toBe(InstanceState.Pass);
    expect(duplicate).toMatchObject({
      state: InstanceState.Unverified, reason: UnverifiedReason.ContractInvalid,
      diagnostics: [expect.objectContaining({ message: expect.stringMatching(/compare.*duplicate subject "control"/) })],
    });
  }
});

test("a shared claim applies to each state's document under both an explicit list and all", () => {
  const binding = controlsBinding({ states: controls.binding.states.map(state => ({
    ...state, setup: [{ kind: SetupStepKind.Navigate, fixture_id: state.state_id === "default" ? "set" : "unset" }],
  })) });
  const list = obligationsFor(["DSB-9200:C5"]);
  const obligations = { ...list, obligations: list.obligations.map(o => ({
    ...o, applicability: { ...o.applicability, state: "default,advanced" },
  })) };
  const observed = snapshot({ state_id: "advanced", manifest_ref: manifestRef({ fixture_id: "unset" }) });
  const other = snapshot({ state_id: "unrelated", manifest_ref: manifestRef({ fixture_id: "set" }) });
  const local = header + height.replace("@state default", "@state advanced");
  for (const states of ['["default","advanced"]', '"all"']) {
    const judge = (fixture: string, snapshots: Snapshot[]) => rows(local + `@rule shared {
  cite: C5;
  fixture: "${fixture}";
  in: ${states};
  where: "mobile";
  verify: measure;
  capability: layout-box;
  @range control { height: >= 60px; }
}`, { binding, obligations, requested_states: ["advanced"], snapshots, transitions: [] });
    // The local rule passes. The shared failure must survive both fixture preferences,
    // even when another capture names its original document.
    for (const snapshots of [[observed], [observed, other]]) {
      expect(judge("set", snapshots)).toMatchObject([{ state: InstanceState.Fail, rule: { rule_id: "shared" } }]);
    }
    expect(judge("unrelated", [observed])).toMatchObject([{ state: InstanceState.Pass }]);
  }
});

const stable = header + `@from default after advance {
  fixture: stable;
  @rule rows C19 [mobile measure] { @geometry sequence-row-0 { unchanged: y, height; } }
}`;

function transition(capture: TransitionCapture, dvl = stable) {
  const binding = controlsBinding({
    actions: controls.binding.actions.map(action => ({ ...action, expected_after_state: capture.after.state_id })),
  });
  return rows(dvl, {
    binding, obligations: obligationsFor(["DSB-9200:C19"]), snapshots: [], transitions: [capture],
    freshness: [freshness(FreshnessDecision.Stale, ["DSB-9200:C19"], "old")],
  })[0]!;
}

test("transition evidence requires independent observations at matching dimensions", () => {
  const capture = stableCapture();
  const { before } = capture;
  expect(transition(capture).state).toBe(InstanceState.Pass);
  // The destination follows the action binding, even on a return to the same state.
  expect(transition({ ...capture, after: { ...before } }).state).toBe(InstanceState.Pass);
  expect(transition({ ...capture, after: before })).toMatchObject({ reason: UnverifiedReason.StateUnreachable });
  for (const change of [{ viewport: { w: 360, h: 812 } }, { text_size_px: 20 }]) {
    const different = { ...before, environment: { ...before.environment, ...change } };
    expect(transition({ ...capture, before: different })).toMatchObject({ reason: UnverifiedReason.ViewportMismatch });
  }
});

test("a transition requires fresh evidence for the reads on each side", () => {
  const capture = stableCapture();
  const before = { ...capture.before, capability_envelope: [ObservationCapability.Presence] };
  expect(transition({ ...capture, before })).toMatchObject({ reason: UnverifiedReason.CapabilityUnsupported });
  const afterOnly = header + `@from default after advance {
  fixture: stable;
  @rule height C19 [measure] { sequence-row-0 { height: >= 44px; } }
}`;
  expect(transition({ ...capture, before }, afterOnly).state).toBe(InstanceState.Pass);
  const stale = { ...capture.before, manifest_ref: manifestRef({ fixture_id: "stable", manifest_id: "old" }) };
  expect(transition({ ...capture, before: stale })).toMatchObject({ reason: UnverifiedReason.StaleArtifact });
});

test("a same-as claim checks its partner's capabilities and distinguishes snapshots with equal IDs", () => {
  const dvl = header + `@state default {
  fixture: stable;
  @rule rows C19 [mobile] { @same-as sequence-row-0 { state: advanced; unchanged: y, height; } }
}`;
  const own = snapshot({ subjects: [subject("sequence-row-0", [element({ text: { text_content: "x", rendered_text: "x" } })])] });
  const partner = (changes: Partial<Snapshot>) => rows(dvl, {
    ...controls, obligations: obligationsFor(["DSB-9200:C19"]), snapshots: [own, { ...own, state_id: "advanced", ...changes }],
  })[0]!;
  expect(partner({}).state).toBe(InstanceState.Pass);
  expect(partner({ capability_envelope: [] })).toMatchObject({ reason: UnverifiedReason.CapabilityUnsupported });
  expect(partner({ capability_envelope: [ObservationCapability.LayoutBox] })).toMatchObject({ reason: UnverifiedReason.CapabilityUnsupported });
  expect(partner({ subjects: [subject("sequence-row-0", [element({ text: { text_content: "x", rendered_text: "y" } })])] }).state).toBe(InstanceState.Fail);
});

test("a missing outcome count cannot prove absence or falsely establish an absent diagnostic", () => {
  const dvl = `@dvl 2;
@contract worker-outcomes 1 {
  source: WORKER ${WORKER_REV};
  profile: test-profile 1;
}
@state healthy {
  @rule rendered T5 [measure] { rendered-face { count: 1; } }
}
@state induced-layout-rejection {
  @rule error T6 [measure] { error-face { count: 1; } }
}`;
  const { healthy, rejection } = WORKER_OUTCOMES_STATES;
  for (const [state, missing] of [[healthy, "error-face"], [rejection, "rendered-face"], [rejection, "error-p"]] as const) {
    const shot = workerOutcomesSnapshot(state);
    const judge = (sample: Snapshot) => rows(dvl, {
      binding: workerOutcomesBinding(), obligations: workerOutcomesObligations(),
      snapshots: [sample], transitions: [], trigger_records: [triggerRecord()],
    }).find(r => r.applicability.state === state);
    expect(judge(shot)?.state).toBe(InstanceState.Pass);
    expect(judge({ ...shot, subjects: shot.subjects.filter(s => s.semantic_id !== missing) }))
      .toMatchObject({ state: InstanceState.Unverified, reason: UnverifiedReason.SubjectMissing });
  }
});
