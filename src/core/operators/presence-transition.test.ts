import { describe, expect, test } from "bun:test";
import {
  CardinalityKind,
  ObservationCapability,
  OperatorId,
  OperatorVersion,
  UnverifiedReason,
  VerifierKind,
  ViewportClass,
} from "../enums";
import { resolved, snapshot, subject, element } from "../test-support";
import { OutcomeKind } from "./outcome";
import { evaluatePresenceTransition } from "./presence-transition";

const rule = (before_count: number = 0, after_count: number = 1) =>
  resolved({
    rule_id: "focus-enters-control",
    source_obligation_id: "SIS-1320:AC5",
    source_revision: "spec-0426 2026-09-17",
    operator: { id: OperatorId.PresenceTransition, version: OperatorVersion.V1 },
    applicability: {
      fixture_id: "reveal",
      transition: { from: "uncommitted", action_id: "focus-choice", to: "choice-focused" },
      viewport: ViewportClass.Both,
      consumer: "consumer",
    },
    subjects: [{ semantic_id: "focused-choice", cardinality: { kind: CardinalityKind.One } }],
    expected: { before_count, after_count },
    capability_required: ObservationCapability.Presence,
    verifier_kind: VerifierKind.Browser,
  });

const snap = (n: number) =>
  snapshot({ subjects: [subject("focused-choice", Array.from({ length: n }, () => element()))] });

describe("presence-transition", () => {
  test("passes only when the named subject changes from absent to present", () => {
    expect(evaluatePresenceTransition(rule(), snap(0), snap(1)).kind).toBe(OutcomeKind.Satisfied);
    expect(evaluatePresenceTransition(rule(), snap(1), snap(1)).kind).toBe(OutcomeKind.Violated);
    expect(evaluatePresenceTransition(rule(), snap(0), snap(0)).kind).toBe(OutcomeKind.Violated);
  });

  test("counting no matches requires an observation on each side of the action", () => {
    const missing = snapshot({ subjects: [] });
    const unavailable = { kind: OutcomeKind.Unavailable, reason: UnverifiedReason.SubjectMissing };
    expect(evaluatePresenceTransition(rule(), missing, snap(1))).toMatchObject(unavailable);
    expect(evaluatePresenceTransition(rule(1, 0), snap(1), missing)).toMatchObject(unavailable);
    expect(evaluatePresenceTransition(rule(0, 0), snap(0), snap(0)).kind).toBe(OutcomeKind.Satisfied);
  });

  test("rejects fractional or negative expected counts", () => {
    expect(evaluatePresenceTransition(rule(0.5, 1), snap(0), snap(1)).kind).toBe(OutcomeKind.Invalid);
    expect(evaluatePresenceTransition(rule(0, -1), snap(0), snap(1)).kind).toBe(OutcomeKind.Invalid);
  });
});
