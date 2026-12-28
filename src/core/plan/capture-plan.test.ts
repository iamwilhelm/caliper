// proves ADR-0094:D32 (the engine derives each state's captures: every listed width in range when a rule judged
//        there cites a `by-width` clause, one width per layout otherwise) / ADR-0094:D55 (a state is captured at the
//        union of what the citations of the rules judged in it need, at every listed size for a `by-size` one) /
//        ADR-0094:D59 and ADR-0094:D53 (a contract with no lists is captured, as today, at the requested viewports at 16)
//        / ADR-0094:D58 (a listed width at its layout's default height) / ADR-0094:G8 · plan-0649 U7 / KTD9
// `planCaptures` is pure: (compiled program, obligations, binding, requested states and viewports) → per
// state, the capture keys to take. The CLI's matrix loop captures exactly these.
// Plausible violators: capturing every state at every listed width (a budget blow-up, and master's plan changes);
// the default widths added to a contract that lists none (master's captures change — ADR-0094:D27); a `by-size`
// state's sizes leaking into a state no `by-size` rule is judged in; a plan that drops the requested viewports.
//
// NOTE test_writer (SIS-1816): compare the transition list to a fixed reference as well
// as the CLI's `plannedTransitions` to catch bugs shared by both planning steps.
import { describe, expect, test } from "bun:test";
import type { ClaimSpec, Declaration, Dimensions } from "../dvl/operands";
import { decodeObligationList, type ObligationList } from "../schema/obligations-schema";
import { controlHeightRule, controlsBinding, controlsClaims, controlsObligations, programFor, type TestClaim, law as citedLaw, obligation, obligationsFor, rowsStableRule } from "../test-support";
import { CardinalityKind, CoordinateFrame, SetupStepKind, VerifierKind } from "../enums";
import { planCaptures, plannedTransitions, type CapturePlan } from "./capture-plan";

type Raw = Record<string, unknown>;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const MOBILE = { w: 375, h: 812 };
const DESKTOP = { w: 1280, h: 720 };
const DEFAULT_RUN = [MOBILE, DESKTOP];
const WIDTHS = [320, 375, 767, 768, 1280];

function list(...obligations: readonly unknown[]): ObligationList {
  const res = decodeObligationList(json({ ...obligationsFor([]), obligations }));
  if (!res.ok) throw new Error(`obligation list does not decode: ${JSON.stringify(res.error)}`);
  return res.value;
}
/** A declaration citing `id`, evaluated in the requested state and range. */
const law = (id: string, words: Raw, state = "default", base: ClaimSpec = controlHeightRule({ rule_id: `law-${id}-${state}` })): Declaration =>
  citedLaw([id], { ...(base.applicability.state === undefined ? {} : { state }), ...words }, base);
const clause = (id: string, words: Raw, state = "default") => ({ ...obligation(id, [VerifierKind.Measure]), applicability: { surface: "controls", state, consumer: "calibration", ...words } });

const keysOf = (plan: CapturePlan, state: string) => (plan.states.find((s) => s.state_id === state)?.captures ?? []).map((k) => `${k.viewport.w}x${k.viewport.h}@${k.text_size_px}`).sort();
const listed = (claims: readonly TestClaim[], dimensions: Dimensions = { widths: WIDTHS }) => ({ claims, dimensions });
const controls = () => listed(controlsClaims(), {});
function plan({ claims, dimensions }: ReturnType<typeof listed>, obligations: ObligationList, requested_states = ["default", "advanced"], requested_viewports = DEFAULT_RUN) {
  const binding = controlsBinding();
  const program = programFor(claims, { binding, obligations }, dimensions);
  expect(program.refusals).toEqual([]);
  expect(program.problems).toEqual([]);
  return planCaptures({ program, obligations, binding, requested_states, requested_viewports });
}

describe("capture-plan — a contract with no lists is captured exactly as today (ADR-0094:D59 / ADR-0094:D53 / ADR-0094:D27)", () => {
  test("every requested state at every requested viewport, at 16, in the requested order — and nothing else", () => {
    const p = plan(controls(), controlsObligations());
    expect(p.states.map((s) => s.state_id)).toEqual(["default", "advanced"]);
    for (const state of ["default", "advanced"]) expect({ state, keys: keysOf(p, state) }).toEqual({ state, keys: ["1280x720@16", "375x812@16"] });
    const reversed = plan(controls(), controlsObligations(), ["advanced", "default"]);
    expect(reversed.states.map((s) => s.state_id)).toEqual(["advanced", "default"]);
  });

  test("a requested viewport that is no layout's default (360x740) is kept as requested — no default width is derived", () => {
    const p = plan(controls(), controlsObligations(), ["default"], [{ w: 360, h: 740 }, DESKTOP]);
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "360x740@16"]);
  });

  test("an unrequested state is not planned", () => {
    expect(plan(controls(), controlsObligations(), ["default"]).states.map((s) => s.state_id)).toEqual(["default"]);
  });

  test("without size lists the advance transition is driven at the requested mobile width at 16", () => {
    const p = plan(controls(), controlsObligations());
    const today = [...plannedTransitions(controlsClaims(), controlsObligations(), ["default", "advanced"], DEFAULT_RUN).values()].map((t) => `${t.transition.from}|${t.transition.action_id}|${t.transition.to}@${t.viewport.w}x${t.viewport.h}@16`).sort();
    const planned = p.transitions.flatMap((t) => t.captures.map((k) => `${t.transition.from}|${t.transition.action_id}|${t.transition.to}@${k.viewport.w}x${k.viewport.h}@${k.text_size_px}`)).sort();
    expect(today).toEqual(["default|advance|advanced@375x812@16"]);
    expect(planned).toEqual(today);
  });
});

describe("capture-plan — widths are derived per state from the rules judged there (ADR-0094:D32 / ADR-0094:D58)", () => {
  const obligations = () => list(clause("DSB-9200:C5", { where: "all", width: "by-width" }), clause("DSB-9200:C7", { where: "all" }, "advanced"));

  test("a state where a by-width instance is judged gets every listed width (each at its layout's default height); another state gets one width per layout", () => {
    const p = plan(listed([law("DSB-9200:C5", { where: "all", width: "by-width" }), law("DSB-9200:C7", { where: "all" }, "advanced")]), obligations());
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "320x812@16", "375x812@16", "767x812@16", "768x720@16"]);
    expect(keysOf(p, "advanced")).toEqual(["1280x720@16", "375x812@16"]);
  });

  test("negative control: the same contract with the by-width instance removed plans today's captures in every state", () => {
    const p = plan(listed([law("DSB-9200:C7", { where: "all" }, "advanced")]), list(clause("DSB-9200:C7", { where: "all" }, "advanced")));
    for (const state of ["default", "advanced"]) expect({ state, keys: keysOf(p, state) }).toEqual({ state, keys: ["1280x720@16", "375x812@16"] });
  });

  test("a by-width clause whose range is mobile (C53) adds only the listed mobile widths — never 768", () => {
    const p = plan(listed([law("DSB-9202:C53", { where: "all", width: "by-width" })]), list(clause("DSB-9202:C53", { where: "mobile", width: "by-width" })));
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "320x812@16", "375x812@16", "767x812@16"]);
  });

  test("the requested viewports stay in every state's plan beside the derived widths", () => {
    const p = plan(listed([law("DSB-9200:C5", { where: "all", width: "by-width" })]), list(clause("DSB-9200:C5", { where: "all", width: "by-width" })), ["default"], [{ w: 360, h: 740 }, DESKTOP]);
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "320x812@16", "360x740@16", "375x812@16", "767x812@16", "768x720@16"]);
  });

  test("a transition whose rule cites a by-width clause is planned at every listed width of its range, over its `from` state", () => {
    const stable = law("DSB-9200:C19", { where: "mobile", width: "by-width" }, "default", { ...rowsStableRule() });
    const p = plan(listed([stable]), list(clause("DSB-9200:C19", { where: "mobile", width: "by-width" })));
    const t = p.transitions.find((x) => x.transition.action_id === "advance");
    expect((t?.captures ?? []).map((k) => `${k.viewport.w}x${k.viewport.h}@${k.text_size_px}`).sort()).toEqual(["320x812@16", "375x812@16", "767x812@16"]);
  });

  test("a transition adding a layout needs a source screenshot there, even with only mobile requested", () => {
    const stable = law("DSB-9200:C19", { where: "all" }, "default", rowsStableRule());
    const p = plan(listed([stable]), list(clause("DSB-9200:C19", { where: "all" })), ["default"], [MOBILE]);
    expect(p.transitions.flatMap(t => t.captures.map(k => k.viewport))).toEqual(DEFAULT_RUN);
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "375x812@16"]);
    expect(p.states.map(s => s.state_id)).toEqual(["default"]);
  });
});

describe("capture-plan — text sizes are derived the same way (ADR-0094:D55 / ADR-0094:G8)", () => {
  const sized = (claims: readonly Declaration[]) => listed(claims, { text_sizes: [16, 20] });

  test("a state where a by-size instance is judged gets its widths at every listed size; another state stays at 16", () => {
    const p = plan(sized([law("DSB-9200:C5", { where: "all", text_size: "by-size" }), law("DSB-9200:C7", { where: "all" }, "advanced")]), list(clause("DSB-9200:C5", { where: "all", text_size: "by-size" }), clause("DSB-9200:C7", { where: "all" }, "advanced")));
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "1280x720@20", "375x812@16", "375x812@20"]);
    expect(keysOf(p, "advanced")).toEqual(["1280x720@16", "375x812@16"]);
  });

  test("the plan is the UNION of the instances judged in a state: a desktop by-size rule beside a mobile independent-size rule adds 20 at 1280 only", () => {
    const p = plan(sized([law("DSB-9200:C5", { where: "desktop", text_size: "by-size" }), law("DSB-9200:C18", { where: "mobile" })]), list(clause("DSB-9200:C5", { where: "desktop", text_size: "by-size" }), clause("DSB-9200:C18", { where: "mobile" })), ["default"]);
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "1280x720@20", "375x812@16"]);
  });

  test("a contract that lists sizes but whose rules ask for none captures every state at 16 only", () => {
    const p = plan(sized([law("DSB-9200:C5", { where: "all" })]), list(clause("DSB-9200:C5", { where: "all" })));
    for (const state of ["default", "advanced"]) expect({ state, keys: keysOf(p, state) }).toEqual({ state, keys: ["1280x720@16", "375x812@16"] });
  });
});

// ================================================================ SIS-1818: same-as captures its other state too
// proves ADR-0094:D74 (for ADR-0094:D32's and ADR-0094:D55's capture derivation a `same-as` rule counts as judged in
//        the other state too, so the other state is captured at every width and text size where the rule is judged)
//        / ADR-0094:D27 (a contract with no same-as plans as today) · plan-0651 U6 / KTD13
// Plausible violators: the other state captured at the default widths only (the dropped width: the rule's 320 and
// 767 captures have no partner); the other state's keys added to every state; a requested state list that leaves the
// other state out being widened silently (it must give a missing capture, not an unrequested one).
describe("capture-plan — ADR-0094:D74: a same-as rule's keys are planned in its other state", () => {
  const sameAsLaw = (id: string, words: Raw, other = "advanced"): Declaration => ({
    ...law(id, words, "default"),
    rule_id: `same-as-${id}`,
    operator: { id: "same-as", version: "1" },
    subjects: [{ semantic_id: "answer", cardinality: { kind: CardinalityKind.One } }],
    expected: { same_as: { state: other }, coordinate_frame: CoordinateFrame.Viewport, tolerance: 0 },
  });

  test("ADR-0094:D74: a by-width same-as judged in `default` plans `advanced` at every listed width too", () => {
    const words = { where: "all", width: "by-width" };
    const p = plan(listed([sameAsLaw("DSB-9200:C5", words)]), list(clause("DSB-9200:C5", words)));
    const all = ["1280x720@16", "320x812@16", "375x812@16", "767x812@16", "768x720@16"];
    expect(keysOf(p, "default")).toEqual(all);
    expect(keysOf(p, "advanced")).toEqual(all);
  });

  test("ADR-0094:D74: a mobile by-width same-as adds only the mobile widths to the other state — exactly the rule's keys", () => {
    const words = { where: "mobile", width: "by-width" };
    const p = plan(listed([sameAsLaw("DSB-9202:C53", words)]), list(clause("DSB-9202:C53", words)));
    expect(keysOf(p, "advanced")).toEqual(["1280x720@16", "320x812@16", "375x812@16", "767x812@16"]);
  });

  test("ADR-0094:D74: a by-size same-as plans the other state at every listed text size", () => {
    const words = { where: "all", text_size: "by-size" };
    const p = plan(listed([sameAsLaw("DSB-9200:C5", words)], { text_sizes: [16, 20] }), list(clause("DSB-9200:C5", words)));
    expect(keysOf(p, "advanced")).toEqual(keysOf(p, "default"));
    expect(keysOf(p, "advanced")).toContain("375x812@20");
  });

  test("ADR-0094:D74: when the other state is not requested it is not planned (the missing capture is the evaluator's to report)", () => {
    const words = { where: "all", width: "by-width" };
    const p = plan(listed([sameAsLaw("DSB-9200:C5", words)]), list(clause("DSB-9200:C5", words)), ["default"]);
    expect(p.states.map((s) => s.state_id)).toEqual(["default"]);
  });

  // NOTE test_writer (SIS-1818 review i-5jar): ADR-0094:D32 and ADR-0094:D55 judge a rule "in every capture of its state
  // in its range, at every text size captured there", so the same-as rule below — itself `independent` — is judged at
  // the 320/767/768 widths (or the 20 px size) that ANOTHER rule judged in `default` adds. ADR-0094:D74 then asks for
  // the other state "at every width and text size where the rule is judged", not only at the same-as rule's own needs.
  // Violator: an other state given only the same-as rule's own need keys, so those captures have no partner.
  test("ADR-0094:D74: a width another rule adds to the same-as rule's state is planned in the other state too (i-5jar)", () => {
    const sameAs = sameAsLaw("DSB-9200:C7", { where: "all" });
    const byWidth = law("DSB-9200:C5", { where: "all", width: "by-width" });
    const p = plan(listed([sameAs, byWidth]), list(clause("DSB-9200:C7", { where: "all" }), clause("DSB-9200:C5", { where: "all", width: "by-width" })));
    const all = ["1280x720@16", "320x812@16", "375x812@16", "767x812@16", "768x720@16"];
    expect(keysOf(p, "default")).toEqual(all);
    expect(keysOf(p, "advanced")).toEqual(all);
  });

  test("ADR-0094:D74: a text size another rule adds to the same-as rule's state is planned in the other state too (i-5jar)", () => {
    const sameAs = sameAsLaw("DSB-9200:C7", { where: "all" });
    const bySize = law("DSB-9200:C5", { where: "all", text_size: "by-size" });
    const p = plan(listed([sameAs, bySize], { text_sizes: [16, 20] }), list(clause("DSB-9200:C7", { where: "all" }), clause("DSB-9200:C5", { where: "all", text_size: "by-size" })));
    expect(keysOf(p, "default")).toEqual(["1280x720@16", "1280x720@20", "375x812@16", "375x812@20"]);
    expect(keysOf(p, "advanced")).toEqual(["1280x720@16", "1280x720@20", "375x812@16", "375x812@20"]);
  });

  test("ADR-0094:D27: the same contract with a by-width numeric rule instead of same-as leaves `advanced` at today's two keys (negative control)", () => {
    const words = { where: "all", width: "by-width" };
    const p = plan(listed([law("DSB-9200:C5", words)]), list(clause("DSB-9200:C5", words)));
    expect(keysOf(p, "advanced")).toEqual(["1280x720@16", "375x812@16"]);
  });
});

test("per-layout setup does not request desktop screenshots of a mobile-only state or suppress other required reads", () => {
  const base = controlsBinding();
  const binding = { ...base, state_entry: "per-layout" as const,
    states: base.states.map(s => ({ ...s, setup: [{ kind: SetupStepKind.Viewport as const, ...(s.state_id === "default" ? MOBILE : DESKTOP) }, ...s.setup] })) };
  const obligations = list(clause("C", { viewport: "mobile" }));
  const derive = (ledger: ObligationList) => planCaptures({
    program: programFor([law("C", { viewport: "both" })], {binding, obligations:ledger}), obligations:ledger, binding,
    requested_states: ["default","advanced"], requested_viewports: DEFAULT_RUN,
  });
  const result = derive(obligations);
  expect(keysOf(result,"default")).toEqual(["375x812@16"]);
  expect(keysOf(result,"advanced")).toEqual(["1280x720@16"]);
  expect(keysOf(derive(list(clause("C", { viewport: "both" }))),"default")).toEqual(["1280x720@16","375x812@16"]);
});

describe("per-layout review evidence", () => {
  const base = controlsBinding();
  const review = { ...clause("review", { viewport: "desktop" }), verifier_kinds: [VerifierKind.Rendered] };
  const independent = { ...review, applicability: { ...review.applicability, viewport: "any" } };
  const derive = (row: unknown, route?: string[], requested_states = ["default", "advanced"], advanced = MOBILE, compare_across_layouts?: string[]) => {
    const binding = {
      ...base,
      state_entry: "per-layout" as const,
      states: base.states.map(s => ({
        ...s, setup: [{ kind: SetupStepKind.Viewport as const, ...(s.state_id === "default" ? MOBILE : advanced) }, ...s.setup],
      })),
    };
    const obligations: ObligationList = {
      ...list(clause("height", { viewport: "mobile" }), row),
      ...(route ? { review_evidence_routes: [{ obligation_id: "review", fixture_id: "faithful", binding_states: route, compare_across_layouts }] } : {}),
    };
    const program = programFor([law("height", { viewport: "mobile" })], { binding, obligations });
    return planCaptures({
      program, obligations, binding, requested_states,
      requested_viewports: [MOBILE, { w: 768, h: 720 }, DESKTOP],
    });
  };
  const allWidths = ["1280x720@16", "375x812@16", "768x720@16"];

  test("a rendered comparison needs both layouts for the independently entered state", () => {
    const both = { ...review, applicability: { ...review.applicability, viewport: "both" } };
    const result = derive(both, ["default"], undefined, DESKTOP, ["advanced", "default"]);
    expect(keysOf(result, "default")).toEqual(allWidths);
    expect(keysOf(result, "advanced")).toEqual(allWidths);
  });

  test("rendered evidence retains each requested width on the required layout without a mechanical claim there", () => {
    const plan = derive(review);
    expect(keysOf(plan, "default")).toEqual(allWidths);
    expect(keysOf(plan, "advanced")).toEqual(["375x812@16"]);
  });

  test("perceptual routes replace the source state and cover every requested binding state", () => {
    const row = { ...review, verifier_kinds: [VerifierKind.Perceptual] };
    const routed = derive(row, ["advanced"]);
    expect(keysOf(routed, "advanced")).toEqual(allWidths);
    expect(keysOf(routed, "default")).toEqual(["375x812@16"]);
    const compound = derive(row, ["default", "advanced"]);
    for (const state of ["default", "advanced"]) expect(keysOf(compound, state)).toEqual(allWidths);
    expect(derive(row, ["default", "advanced"], ["default"]).states.map(s => s.state_id)).toEqual(["default"]);
  });

  test("excluded reviews and layout-independent reviews with a shared viewport need no additional screenshots", () => {
    const excluded = { ...review, not_applicable: { authority: "brief", rationale: "outside the scope" } };
    for (const row of [excluded, independent]) expect(keysOf(derive(row), "default")).toEqual(["375x812@16"]);
    const route = derive(independent, ["default", "advanced"]);
    for (const state of ["default", "advanced"]) expect(keysOf(route, state)).toEqual(["375x812@16"]);
  });

  test("an independent route crossing layouts needs one common viewport", () => {
    const witnesses = ["default", "advanced"];
    const route = derive(independent, witnesses, witnesses, DESKTOP);
    expect(keysOf(route, "default")).toEqual(["375x812@16"]);
    expect(keysOf(route, "advanced")).toEqual(allWidths);
  });
});
