import { atWidth, planSetup } from "./setup-plan";
import { batchFor } from "../core/plan/batch";
import { readInputs, type Instruction, type Program } from "../core/dvl/program";
import { viewportName } from "../core/scope/scope";
import type { MatrixPlan } from "./matrix";

const ref = (id: number) => "%" + id;
function render(op: Instruction, program: Program): string {
  switch (op.op) {
    case "select":
      return `select.${op.side} ${JSON.stringify(op.subject)}`;
    case "read":
      return "read." + op.field + " " + ref(op.input);
    case "measure":
      return `${op.measurement} ${ref(op.input)} ${op.cardinality.kind} [${op.unit}]`;
    case "assert":
      return `assert.${op.operator} ${op.inputs.map(ref).join(" ")} ${JSON.stringify(op.expected)}`;
    case "assert.range": {
      const { min, max, min_exclusive, max_exclusive, tolerance } = op.bounds;
      const source = program.instructions[op.input]!;
      if (source.op !== "measure") throw Error("range requires a measured value");
      const { unit } = source;
      const bounds = [
        min === undefined ? "" : (min_exclusive ? ">" : ">=") + String(min),
        max === undefined ? "" : (max_exclusive ? "<" : "<=") + String(max),
      ];
      return `assert.range ${ref(op.input)} ${bounds.filter(Boolean).join(" ")} ${unit} ±${tolerance}`;
    }
    case "invalid":
      return "invalid " + op.rule_id;
  }
}

export function batches(program: Program, matrix: MatrixPlan, stage: string) {
  const captures = [
    ...matrix.states.flatMap((s) => s.captures.map((k) => batchFor(program, s.state_id, k.viewport, k.text_size_px))),
    ...matrix.transitions.flatMap(({ transition, viewport, text_size_px }) => [
      batchFor(program, transition.from, viewport, text_size_px, { transition, side: "before" }),
      batchFor(program, transition.to, viewport, text_size_px, { transition, side: "after" }),
    ]),
  ];
  return captures.map((b) => {
    const phase = b.transition ? ` ${b.side} ${b.transition.action_id}` : "";
    const reads = Object.entries(b.fields).map(([id, fields]) => id + "[" + fields.join(",") + "]");
    return `${stage} ${b.state}${phase} ${viewportName(b.viewport)} @${b.text_size_px}px  ${reads.join(" ")}`;
  });
}

export function setupLines(matrix: MatrixPlan, stage: string, editing: boolean) {
  const arrival = matrix.arrival_viewport ?? matrix.viewports[0];
  if (!arrival || !matrix.setup) return [];
  const lines: string[] = [];
  for (const [id, { route, steps, resume }] of planSetup(matrix, arrival, editing)) {
    const work = resume ? `${steps.length - resume.skip}/${steps.length} steps from ${resume.state} if still confirmed` : `${steps.length} steps`;
    const listing = steps.map(s => s.kind + "@L" + s.line).join(" ");
    lines.push(`${stage} ${id} prepare ${route.name} ${route.mode} ${work} at ${viewportName(arrival)}  ${listing}`);
    for (const t of matrix.transitions.filter(t => t.transition.from === id)) {
      lines.push(`${stage} ${id} before ${t.transition.action_id} replay ${route.name} at ${viewportName(t.viewport)}  ${atWidth(route, t.viewport.w).length} steps`);
    }
  }
  return lines;
}

export function explain(program: Program, worklist: string[], setup: string[] = []): string {
  const consumers = new Map<number, Set<string>>();
  function uses(id: number, label: string) {
    const names = consumers.get(id) ?? new Set<string>();
    names.add(label);
    consumers.set(id, names);
  }
  for (const claim of program.claims) {
    const roles = claim.resolved_roles.map((r) => "$" + r.role + "@" + claim.profile_version);
    const { path, start, end, use } = claim.span;
    const definition = (path ? path + ":" : "") + "L" + start + "-" + end;
    const location = use ? definition + " via " + (use.path ? use.path + ":" : "") + "L" + use.line : definition;
    uses(claim.instruction, [claim.rule_id, claim.source_obligation_id + "@" + claim.source_revision, location, ...roles].join(" "));
    for (const read of readInputs(program, claim.instruction)) uses(read.instruction, ref(claim.instruction));
  }
  for (const item of program.evidence) uses(item.instruction, item.state + " " + item.reason);
  const count = program.instructions.filter((i) => i.op === "read").length;
  return [
    `${program.id}   ${program.claims.length} claims   ${count} unique reads   ${worklist.length} capture batches`,
    ...program.instructions.map((op, i) => {
      const labels = [...(consumers.get(i) ?? [])];
      return ref(i) + " = " + render(op, program) + (labels.length ? "   → " + labels.join(", ") : "");
    }),
    "",
    ...(setup.length ? ["Browser preparation", ...setup, ""] : []),
    "Each capture checks readiness and inventories native controls.",
    ...worklist,
  ].join("\n");
}
