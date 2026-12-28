// proves SIS-1341:AC1 (R1: the outcome class is a CLOSED declared set) / SIS-1341:AC4 (R7: fault kinds are exactly two)
//        SIS-1341:AC3 (R19: the five supporting families) / ADR-0094:D5 (typed unverified reasons; amended by ADR-0092:D1)
//        R13 / R15 / R19 (the three new UnverifiedReason members) / KTD1 / KTD2 / KTD4
// Every closed set the outcome matrix reasons about is an enum in enums.ts (the D3 rule), never a string
// union: the classifier's switch statements are exhaustiveness-checked and a member cannot be added in the
// schema and forgotten in the evaluator. `SetupStepKind` MOVES here (F3) and binding-schema re-exports it.
// Plausible violators: `layout-crash` smuggled in as a fault kind; a fourth outcome class; a free-string
// failure tag; two `SetupStepKind` objects that drift.
import { describe, expect, test } from "bun:test";
import {
  DeliveryEvent,
  EvidenceClass,
  FailureTag,
  FaultKind,
  FaultMechanism,
  OutcomeClass,
  SetupStepKind,
  SupportingFamily,
  UnverifiedReason,
} from "./enums";
import { SetupStepKind as BindingSetupStepKind } from "./schema/binding-schema";

// NOTE bun's `toBe` is typed against the received enum member, so the literal-pinning assertions
// widen the RECEIVED side to string: the point of this file is the literal value each member carries.
const str = (v: unknown) => v as string;
const values = (e: Record<string, string>) => Object.values(e) as string[];

describe("enums — the outcome-matrix vocabulary is closed (R1 / R7 / R19 / KTD1)", () => {
  test("OutcomeClass is exactly healthy | induced-fault | invalid-input", () => {
    expect(values(OutcomeClass).sort()).toEqual(["healthy", "induced-fault", "invalid-input"]);
    expect(str(OutcomeClass.Healthy)).toBe("healthy");
    expect(str(OutcomeClass.InducedFault)).toBe("induced-fault");
    expect(str(OutcomeClass.InvalidInput)).toBe("invalid-input");
  });

  test("FaultKind is exactly layout-rejection | layout-timeout (R7's closed set)", () => {
    expect(values(FaultKind).sort()).toEqual(["layout-rejection", "layout-timeout"]);
    expect(str(FaultKind.LayoutRejection)).toBe("layout-rejection");
    expect(str(FaultKind.LayoutTimeout)).toBe("layout-timeout");
  });

  test("FaultMechanism is exactly route-fulfill-stub | route-abort — init-script-worker-throw is deliberately NOT declarable (KTD2)", () => {
    expect(values(FaultMechanism).sort()).toEqual(["route-abort", "route-fulfill-stub"]);
    expect(str(FaultMechanism.RouteFulfillStub)).toBe("route-fulfill-stub");
    expect(str(FaultMechanism.RouteAbort)).toBe("route-abort");
    expect(values(FaultMechanism).join(" ")).not.toMatch(/init-script|worker-throw|constructor/);
  });

  test("FailureTag is exactly ambient | trigger-ineffective | rule-violation (§6 d)", () => {
    expect(values(FailureTag).sort()).toEqual(["ambient", "rule-violation", "trigger-ineffective"]);
    expect(str(FailureTag.Ambient)).toBe("ambient");
    expect(str(FailureTag.TriggerIneffective)).toBe("trigger-ineffective");
    expect(str(FailureTag.RuleViolation)).toBe("rule-violation");
  });

  test("EvidenceClass is exactly closing | supporting (R19)", () => {
    expect(values(EvidenceClass).sort()).toEqual(["closing", "supporting"]);
    expect(str(EvidenceClass.Closing)).toBe("closing");
    expect(str(EvidenceClass.Supporting)).toBe("supporting");
  });

  test("SupportingFamily is exactly the five R19 substitutes", () => {
    expect(values(SupportingFamily).sort()).toEqual(["asset-url-assertion", "build-completion", "fake-worker", "injected-result", "source-compile"]);
    expect(str(SupportingFamily.InjectedResult)).toBe("injected-result");
    expect(str(SupportingFamily.FakeWorker)).toBe("fake-worker");
    expect(str(SupportingFamily.SourceCompile)).toBe("source-compile");
    expect(str(SupportingFamily.BuildCompletion)).toBe("build-completion");
    expect(str(SupportingFamily.AssetUrlAssertion)).toBe("asset-url-assertion");
  });

  test("DeliveryEvent names the two session events a delivery observation can be (KTD5: response | requestfailed)", () => {
    expect(str(DeliveryEvent.Response)).toBe("response");
    expect(str(DeliveryEvent.RequestFailed)).toBe("requestfailed");
    expect(values(DeliveryEvent)).toHaveLength(2);
  });
});

describe("enums — extensions of existing closed sets", () => {
  test("UnverifiedReason gains trigger-unrecorded, contaminated-state, closing-evidence-missing and keeps every prior member (R13 / R15 / R19)", () => {
    expect(str(UnverifiedReason.TriggerUnrecorded)).toBe("trigger-unrecorded");
    expect(str(UnverifiedReason.ContaminatedState)).toBe("contaminated-state");
    expect(str(UnverifiedReason.ClosingEvidenceMissing)).toBe("closing-evidence-missing");
    expect(values(UnverifiedReason)).toEqual(
      expect.arrayContaining(["subject-missing", "subject-ambiguous", "state-unreachable", "readiness-timeout", "viewport-mismatch", "capability-unsupported", "unknown-operator", "contract-invalid", "conflicting-expectations", "stale-artifact", "producer-unavailable", "reviewer-unavailable"]),
    );
  });

  test("SetupStepKind gains Fault = \"fault\" beside navigate/viewport/harness (R8: the same setup vocabulary), and the closed set is exactly those plus data-change and scroll (ADR-0094:D63, ADR-0094:D67, ADR-0094:D71)", () => {
    expect(str(SetupStepKind.Fault)).toBe("fault");
    expect(values(SetupStepKind).sort()).toEqual(["data-change", "fault", "harness", "navigate", "scroll", "viewport"]);
  });

  test("binding-schema re-exports the SAME SetupStepKind object (F3: one source, no drift)", () => {
    expect(BindingSetupStepKind as unknown).toBe(SetupStepKind);
    expect(str(BindingSetupStepKind.Fault)).toBe("fault");
  });
});

// ------------------------------------------------------------------ SIS-1815
// proves ADR-0094:D49 (one boxes refusal per condition) / ADR-0094:D51 (one contrast refusal per page-side condition;
//        whether the sample ran) / ADR-0094:D5 (typed terminal reasons, never free strings) / plan-0648 KTD2 (the five
//        closed sets are enums in enums.ts)
// NOTE the enums are read through a namespace import, so this file links and its earlier tests run before plan U2
// exports them. The values are STYLE_RECORD's (test-support.ts), the one place the tests fix the wire values.
// Plausible violators: a free-string reason (a misspelled reason decodes and no switch is exhaustiveness-checked);
// gradient and image split from the one D51 condition while compositing merges with the text-fill condition.
import * as Enums from "./enums";
import { STYLE_RECORD } from "./test-support";

const enumNamed = (name: string): Record<string, string> => (Enums as unknown as Record<string, Record<string, string> | undefined>)[name] ?? {};

describe("enums — the SIS-1815 record vocabulary is closed (ADR-0094:D49 / ADR-0094:D51 / plan-0648 KTD2)", () => {
  test("BoxRecordKind is exactly measured | refused and ContrastRecordKind exactly walked | refused", () => {
    expect(values(enumNamed("BoxRecordKind")).sort()).toEqual(Object.values(STYLE_RECORD.boxKind).sort());
    expect(values(enumNamed("ContrastRecordKind")).sort()).toEqual(Object.values(STYLE_RECORD.contrastKind).sort());
  });

  test("BoxRefusal has one member per ADR-0094:D49 condition: not one fragment, a scrollbar reserved, a non-identity transform or zoom", () => {
    expect(values(enumNamed("BoxRefusal")).sort()).toEqual(["non-identity-transform", "not-one-fragment", "scrollbar-reserved"]);
    expect(values(enumNamed("BoxRefusal")).sort()).toEqual(Object.values(STYLE_RECORD.boxRefusal).sort());
  });

  test("ContrastRefusal has one member per ADR-0094:D51 page-side condition and sample outcome; ContrastSample is exactly ran | not-run", () => {
    expect(values(enumNamed("ContrastRefusal")).sort()).toEqual(
      ["background-image", "compositing", "foreign-painter", "no-opaque-layer", "not-painted", "painting-pseudo-element", "positioned-unsampled", "svg-element", "text-clip-or-fill"],
    );
    expect(values(enumNamed("ContrastRefusal")).sort()).toEqual(Object.values(STYLE_RECORD.contrastRefusal).sort());
    expect(values(enumNamed("ContrastSample")).sort()).toEqual(["not-run", "ran"]);
  });
});
