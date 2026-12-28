import type { CompiledClaim } from "../dvl/program";
import { OperatorId } from "../enums";
import { Measurement } from "../operators/numeric-range";
import { SpatialRelationKind, Axis } from "../operators/spatial-relation";
import type { Snapshot } from "../schema/snapshot-schema";
import type { Binding } from "../schema/binding-schema";
import { selectorProblem } from "../validate/locator-tests";
import { OutlinePartKind, parseOutline } from "../text/text-shape";
import { NOTHING_ELSE, ariaCountClaim, claimsOf } from "./claims";

// Internal only. Neither the DVL nor JSON reader accepts these operations.
// Attach data, never a fragment of JavaScript, to the browser command.
export type Operation = { subject: string; selector: string } & (
  | { op: "change-text" | "append-text" | "hide-text" | "add-button" | "rename-buttons" | "overflow-x" | "blur" }
  | { op: "add-hook"; hook: string }
  | { op: "reverse-order" | "outside"; offset: number; axis: Axis }
);

export function extraChange(c: CompiledClaim, binding: Binding, state: string, snapshots: readonly Snapshot[], claim: string): Operation | undefined {
  const target = (id: unknown) => {
    if (typeof id !== "string") return;
    const selector = binding.subjects.find(s => s.semantic_id === id)?.locator;
    if (selector && !selectorProblem(selector, "mutation")) return { subject: id, selector };
  };
  const e = c.expected;
  const id = c.subjects[0]?.semantic_id;
  const selector = binding.subjects.find(s => s.semantic_id === id)?.locator;
  switch (c.operator.id) {
    case OperatorId.ElementState: {
      const region = target(id);
      if (region && e.sequence) return { ...region, op: "append-text" };
      break;
    }
    case OperatorId.ClosedOutline: {
      const region = target(e.outline?.["of"]);
      if (!region) return;
      if (claimsOf(c).length === 1) return { ...region, op: "change-text" };
      const parsed = parseOutline(e.outline);
      if (!parsed.ok || !parsed.value.body.parts.every(p => p.kind === OutlinePartKind.Element)) return;
      if (claim === NOTHING_ELSE) return { ...region, op: "append-text" };
      const part = target(claim);
      if (part) return { ...part, op: "hide-text" };
      break;
    }
    case OperatorId.AccessibilityOutline: {
      const region = target(e.aria_outline?.["of"]);
      const nodes = e.aria_outline?.["nodes"];
      if (region && claim === ariaCountClaim([])) return { ...region, op: "add-button" };
      if (region && Array.isArray(nodes) && nodes.length && nodes.every(n => n?.role === "button" && !n.children))
        return { ...region, op: "rename-buttons" };
      break;
    }
    case OperatorId.SpatialRelation: {
      const r = e.relation;
      if (!r) return;
      const contains = r["kind"] === SpatialRelationKind.Contains;
      if (!contains && r["kind"] !== SpatialRelationKind.Order) return;
      const before = target(r[contains ? "outer" : "before"]);
      const after = target(r[contains ? "inner" : "after"]);
      const axis = r["axis"] ?? (contains ? Axis.X : undefined);
      if (!before || !after || (axis !== Axis.X && axis !== Axis.Y)) return;
      // Arrival can have the opposite layout. Size the intervention from all
      // measured layouts, but always judge it on a fresh browser observation.
      let distance: number | undefined;
      for (const snapshot of snapshots) {
        if (snapshot.state_id !== state) continue;
        const a = snapshot.subjects.find(s => s.semantic_id === before.subject)?.elements;
        const b = snapshot.subjects.find(s => s.semantic_id === after.subject)?.elements;
        if (!a?.length || !b?.length) continue;
        const start = Math.min(...a.map(el => el.rect[axis]));
        for (const el of b) distance = Math.max(distance ?? 0, el.rect[axis] - start);
      }
      if (distance !== undefined) return { ...after, op: contains ? "outside" : "reverse-order", offset: -Math.ceil(distance + (e.tolerance ?? 0) + 8), axis };
      break;
    }
    case OperatorId.PresenceTransition:
      if (id && selector?.endsWith(":focus") && e.after_count === 1 &&
          !selectorProblem(selector.slice(0, -6), "mutation")) return { subject: id, selector, op: "blur" };
      break;
    case OperatorId.NumericRange: {
      if (!id || !selector || e.max !== 0) return;
      if (e.measurement === Measurement.OverflowXExcessPx &&
          selector.split(",").every(part => !selectorProblem(part.trim(), "mutation")))
        return { subject: id, selector, op: "overflow-x" };
      // Only synthesize a missing child if its parent and exact hook are
      // explicit. A zero count alone doesn't identify where a node belongs.
      const parent = selector.split(" :is(button,");
      if (e.measurement === Measurement.ResolvedCount && parent.length === 2 && parent[0] &&
          !selectorProblem(parent[0], "mutation")) return { subject: id, selector: parent[0], op: "add-button" };
      const child = /^(.+) \[data-design-subject="([\w.-]+)"\]$/.exec(selector);
      if (e.measurement === Measurement.ResolvedCount && child && !selectorProblem(child[1]!, "mutation"))
        return { subject: id, selector: child[1]!, op: "add-hook", hook: child[2]! };
    }
  }
}

type Probe = { edit_id: string; targets: readonly { rule_id: string; claims: readonly string[] }[] };
type ResultEntry = { edit_id: string | null; failing?: readonly { rule_id: string; failed_claims: readonly string[] }[] | undefined };

// One failed sibling or another probe's catch cannot stand in for this claim.
export function missingTargets(probes: readonly Probe[], entries: readonly ResultEntry[]) {
  return probes.flatMap(({edit_id, targets}, i) => {
    const entry = entries[i];
    return targets.flatMap(({rule_id, claims}) => claims.flatMap(claim =>
      entry?.edit_id === edit_id && entry.failing?.some(f => f.rule_id === rule_id && f.failed_claims.includes(claim))
        ? [] : [{ edit_id, rule_id, claim }]));
  });
}
