import { OperatorId } from "../enums";
import { compareNumbers, measureNumbers, type NumericValues } from "../operators/numeric-range";
import { invalid, type OperatorOutcome } from "../operators/outcome";
import { lookupOperator, primarySnapshotOf, type OperatorObservation } from "../operators/registry";
import type { Snapshot } from "../schema/snapshot-schema";
import { type CompiledClaim, type Program } from "./program";

// An execution belongs to exactly one evaluation. Snapshot object identity (including
// per-row projections) bounds the lifetime of every value. A snapshot's content hash
// is deliberately never used as an observation identity.
export function execution(program: Program) {
  const numbers = new WeakMap<Snapshot, Map<number, NumericValues>>();
  const results = new WeakMap<Snapshot, WeakMap<Snapshot, Map<number, OperatorOutcome>>>();
  const { instructions } = program;
  const evaluators = instructions.map((op) =>
    op.op === "assert" ? lookupOperator({ id: op.operator, version: op.version }, program.forms) : undefined,
  );
  function evaluate(claim: CompiledClaim, observation: OperatorObservation): OperatorOutcome {
    const op = instructions[claim.instruction]!;
    const snapshot = primarySnapshotOf(observation);
    if (op.op === "assert.range") {
      const projection = instructions[op.input]!;
      if (projection.op !== "measure") return invalid("range requires a measured value");
      const read = instructions[projection.input]!;
      if (read.op !== "read") return invalid("measure requires a read");
      const selected = instructions[read.input]!;
      if (selected.op !== "select") return invalid("read requires a selection");
      const memo = numbers.get(snapshot) ?? new Map<number, NumericValues>();
      let values = memo.get(op.input);
      if (!values) {
        const target = { semantic_id: selected.subject, cardinality: projection.cardinality };
        values = measureNumbers({ subjects: [target] }, snapshot, projection.measurement);
        memo.set(op.input, values);
        numbers.set(snapshot, memo);
      }
      return compareNumbers(projection.measurement, op.bounds, values);
    }
    const evaluator = evaluators[claim.instruction];
    if (op.op !== "assert" || !evaluator?.ok) return invalid("invalid instruction for " + claim.rule_id);
    // Domain operations receive only their declared subject inputs. Missing
    // measurements remain missing, never a synthesized zero or a borrowed peer.
    const inputs = op.inputs;
    function project(source: Snapshot, side: "single" | "before" | "after" | "other"): Snapshot {
      const names = new Set<string>();
      for (const input of inputs) {
        const read = instructions[input]!;
        if (read.op !== "read") throw Error("assert requires reads");
        const select = instructions[read.input]!;
        if (select.op !== "select") throw Error("read requires a selection");
        if (select.side === side) names.add(select.subject);
      }
      return { ...source, subjects: source.subjects.filter((subject) => names.has(subject.semantic_id)) };
    }
    const args = { ...claim, expected: op.expected, subjects: op.subjects, capability_required: op.capability };
    switch (observation.kind) {
      case "single":
        return evaluator.value(args, { ...observation, snapshot: project(snapshot, "single") });
      case "paired":
        return evaluator.value(args, { ...observation, snapshot: project(snapshot, "single"), other: project(observation.other, "other") });
      case "transition":
        return evaluator.value(args, { ...observation, after: project(snapshot, "after"), before: project(observation.before, "before") });
    }
  }
  return (claim: CompiledClaim, observation: OperatorObservation): OperatorOutcome => {
    // A line attributes individual claims to different citations. Record and
    // fixture values also introduce inputs beyond the snapshot pair.
    if (claim.operator.id === OperatorId.Line || observation.scope_presence || observation.record_values || observation.fixture_values)
      return evaluate(claim, observation);
    const one = primarySnapshotOf(observation);
    const two = observation.kind === "single" ? one : observation.kind === "paired" ? observation.other : observation.before;
    const pairs = results.get(one) ?? new WeakMap<Snapshot, Map<number, OperatorOutcome>>();
    const memo = pairs.get(two) ?? new Map<number, OperatorOutcome>();
    const previous = memo.get(claim.instruction);
    if (previous) return previous;
    const result = evaluate(claim, observation);
    memo.set(claim.instruction, result);
    pairs.set(two, memo);
    results.set(one, pairs);
    return result;
  };
}
