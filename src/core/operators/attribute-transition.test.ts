import { describe, expect, test } from "bun:test";
import {
  CardinalityKind,
  ObservationCapability,
  OperatorId,
  OperatorVersion,
  VerifierKind,
  ViewportClass,
} from "../enums";
import { resolved, snapshot, subject, element } from "../test-support";
import { evaluateAttributeTransition } from "./attribute-transition";
import { OutcomeKind } from "./outcome";

const rule = (change: "changed" | "unchanged" = "unchanged") =>
  resolved({
    rule_id: "host-state-transition",
    source_obligation_id: "DSB-9200:C14",
    source_revision: "PROPOSED r2 2026-09-08",
    operator: { id: OperatorId.AttributeTransition, version: OperatorVersion.V1 },
    applicability: {
      fixture_id: "reveal",
      transition: { from: "committed", action_id: "activate-locked", to: "committed" },
      viewport: ViewportClass.Mobile,
      consumer: "consumer",
    },
    subjects: [{ semantic_id: "host", cardinality: { kind: CardinalityKind.One } }],
    expected: { attribute_name: "data-block-state", attribute_change: change },
    capability_required: ObservationCapability.Presence,
    verifier_kind: VerifierKind.Browser,
  });
const snap = (value: string) =>
  snapshot({
    subjects: [subject("host", [element({ attributes: { "data-block-state": value } })])],
  });

describe("attribute-transition", () => {
  test.each(["constructor", "__proto__", "toString"])("only observed values count for %s", (name) => {
    const base = rule();
    const named = { ...base, expected: { ...base.expected, attribute_name: name } };
    const present = snapshot({ subjects: [subject("host", [element({ attributes: { [name]: "" } })])] });
    const missing = snap("other");
    expect(evaluateAttributeTransition(named, missing, missing).kind).toBe(OutcomeKind.Unavailable);
    expect(evaluateAttributeTransition(named, present, missing).kind).toBe(OutcomeKind.Unavailable);
    expect(evaluateAttributeTransition(named, missing, present).kind).toBe(OutcomeKind.Unavailable);
    expect(evaluateAttributeTransition(named, present, present).kind).toBe(OutcomeKind.Satisfied);
  });
  test("a change on the second of two hosts cannot pass as unchanged", () => {
    const pair = (second: string) => snapshot({
      subjects: [subject("host", ["same", second].map(value => element({ attributes: { "data-block-state": value } })))],
    });
    const plural = { ...rule(), subjects: [{ semantic_id: "host", cardinality: { kind: CardinalityKind.Exactly, n: 2 } as const }] };
    expect(evaluateAttributeTransition(plural, pair("before"), pair("after")).kind).toBe(OutcomeKind.Invalid);
  });
  test("unchanged passes only for byte-identical serialized attributes", () => {
    expect(
      evaluateAttributeTransition(rule(), snap('{"committed":"yes"}'), snap('{"committed":"yes"}'))
        .kind,
    ).toBe(OutcomeKind.Satisfied);
    expect(
      evaluateAttributeTransition(rule(), snap('{"committed":"yes"}'), snap('{"committed":"no"}'))
        .kind,
    ).toBe(OutcomeKind.Violated);
  });
  test("changed distinguishes the committing transition", () => {
    expect(
      evaluateAttributeTransition(rule("changed"), snap("{}"), snap('{"committed":"yes"}')).kind,
    ).toBe(OutcomeKind.Satisfied);
    expect(evaluateAttributeTransition(rule("changed"), snap("{}"), snap("{}")).kind).toBe(
      OutcomeKind.Violated,
    );
  });
});
