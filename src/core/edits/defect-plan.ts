import { CardinalityKind, Layout, OperatorId } from "../enums";
import { boundaryProbes } from "../dvl/boundaries";
import { extraChange } from "./mechanical";
import type { Change } from "../dvl/change";
import { StyleProperty } from "../operators/computed-style";
import { RectField } from "../operators/stable-geometry";
import { exampleList } from "../dvl/examples";
import type { CompiledClaim, Program } from "../dvl/program";
import { canonicalJson, sha256Hex } from "../identity";
import { Measurement } from "../operators/numeric-range";
import { Axis, RectEdge, SpatialRelationKind } from "../operators/spatial-relation";
import type { Snapshot } from "../schema/snapshot-schema";
import type { Binding } from "../schema/binding-schema";
import { MOBILE_BREAKPOINT_PX, ruleStatesOf, scopeOf } from "../scope/scope";
import { claimsOf, lineCitesOf } from "./claims";
import { decodeEdits, EditBodyKind, LoadedEditKind, type EditsFile, type RunnableEdit } from "./edits-schema";

type Target = { rule_id: string; file: string | undefined; line: number; claims: readonly string[]; states: readonly string[] };
type Proposal = { movement: boolean; id: string; cite: string; state: string; change: string; targets: Target[]; matching_edits: string[] };

export function citationName(program: Program, c: CompiledClaim) {
  const id = c.source_obligation_id;
  const name = id.startsWith(program.document_id + ":") ? id.slice(program.document_id.length + 1) : id;
  return /^[\w.-]+$/.test(c.source_revision) ? name + "@" + c.source_revision : name;
}

// Choose a counterexample once, at authoring time. The reviewed source keeps
// this literal even if someone later weakens or removes the assertion.
function size(property: string, min: unknown, max: unknown, tolerance: number) {
  const upper = typeof max === "number" ? max + tolerance : undefined;
  const lower = typeof min === "number" ? min - tolerance : 0;
  if (upper === undefined && lower <= 0) return;
  const px = upper !== undefined ? Math.ceil(upper + 8) : Math.max(0, Math.floor(lower - 8));
  return property + ": " + px + "px; min-" + property + ": 0; max-" + property + ": " + px + "px";
}

function styleFor(c: CompiledClaim, automatic: boolean) {
  const value = c.expected.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const styles = [];
  for (const [key, v] of Object.entries(value)) {
    if (automatic && key === StyleProperty.OverflowY && Array.isArray(v)) {
      const outside = ["hidden", "auto", "scroll"].find(s => !v.includes(s));
      if (outside) styles.push("overflow-y: " + outside);
    }
    if (typeof v === "object") continue; // Sets and bounds need a separate counterexample.
    const color = v === "#ff00ff" ? "#000000" : "#ff00ff";
    switch (key) {
      case StyleProperty.BackgroundColorSrgb: styles.push("background-color: " + color); break;
      case StyleProperty.ColorSrgb: styles.push("color: " + color); break;
      case StyleProperty.BorderColorSrgb: styles.push((automatic ? "border-bottom-color: " : "border-color: ") + color); break;
      case StyleProperty.BorderWidthMaxPx:
        if (!automatic) styles.push("border: 4px solid #ff00ff");
        else {
          // Width alone computes to zero under border-style: none. Keep
          // longhands separate so an explicit color or style can coexist.
          styles.push(v === 0 ? "border-width: 4px" : "border-width: 0");
          if (v === 0 && !(StyleProperty.BorderStyle in value)) styles.push("border-style: solid");
        }
        break;
      case StyleProperty.BorderTopWidthPx: styles.push("border-top-width: " + (v === 0 ? "4px" : "0")); break;
      case StyleProperty.BorderTopColorSrgb:
      case StyleProperty.BorderRightColorSrgb:
      case StyleProperty.BorderBottomColorSrgb:
      case StyleProperty.BorderLeftColorSrgb: styles.push(key.replace("_srgb", "").replaceAll("_", "-") + ": " + color); break;
      case StyleProperty.BorderStyle: styles.push("border-style: " + (v === "solid" ? "dotted" : "solid")); break;
      case StyleProperty.BorderRadiusPx: styles.push("border-radius: " + (v === 0 ? "8px" : "0")); break;
      case StyleProperty.BoxShadowKind: styles.push("box-shadow: " + (v === "none" ? "0 1px 2px #000" : "none")); break;
      case StyleProperty.OutlineStyle: styles.push("outline: " + (v === "none" ? "2px solid #000" : "none")); break;
      case StyleProperty.PointerEvents: styles.push("pointer-events: " + (v === "none" ? "auto" : "none")); break;
      case StyleProperty.MaxHeightPx: styles.push("max-height: " + (v === "none" ? "20px" : "none")); break;
      // When the other axis scrolls, visible computes to auto.
      case StyleProperty.OverflowY: styles.push("overflow-y: " + (v === "hidden" ? "auto" : "hidden")); break;
    }
  }
  return styles.join("; ");
}

function suggestion(c: CompiledClaim, binding: Binding, automatic: boolean) {
  const e = c.expected;
  const subject = c.subjects[0]?.semantic_id;
  const tolerance = e.tolerance ?? 0;
  const style = (name: unknown, body: string | undefined) => {
    if (!body || typeof name !== "string" || !/^[\w-]+$/.test(name)) return;
    const layouts = scopeOf(c.applicability).layouts;
    const phone = layouts[0] === Layout.Mobile;
    const limit = layouts.length === 1 ? (phone ? "max-width: " + (MOBILE_BREAKPOINT_PX - 1) : "min-width: " + MOBILE_BREAKPOINT_PX) : undefined;
    const block = name + " { " + body + "; }";
    return limit ? "@media (" + limit + "px) { " + block + " }" : block;
  };
  const unique = (id: unknown) => typeof id === "string" && /^[\w-]+$/.test(id) &&
    binding.subjects.some(s => s.semantic_id === id && s.expected_cardinality.kind === CardinalityKind.One);
  switch (c.operator.id) {
    case OperatorId.NumericRange:
      if (automatic && e.measurement === Measurement.DrawnMarks && typeof e.min === "number" && e.min > 0)
        return style(subject, "visibility: hidden");
      if (e.measurement === Measurement.RectHeight) return style(subject, size("height", e.min, e.max, tolerance));
      if (e.measurement === Measurement.RectWidth) return style(subject, size("width", e.min, e.max, tolerance));
      if (e.measurement === Measurement.ResolvedCount && typeof e.min === "number" && e.min > 0 && unique(subject))
        return subject + " { remove: true; }";
      return;
    case OperatorId.ComputedStyle: return style(subject, styleFor(c, automatic));
    case OperatorId.ElementState:
      return style(subject, e.actionable === true ? "pointer-events: none" : e.visible === true ? "visibility: hidden" : undefined);
    case OperatorId.NamedRegionText:
    case OperatorId.ClosedOutline: {
      const name = e.outline?.["of"] ?? subject;
      if (!unique(name) || claimsOf(c).length !== 1) return;
      const text = e.text === "Wrong" ? '"Changed"' : '"Wrong"';
      return name + " { text: " + text + "; }";
    }
    case OperatorId.SpatialRelation: {
      const r = e.relation;
      if (r?.["kind"] === SpatialRelationKind.Align) {
        const edge = r["edge"];
        const x = edge === RectEdge.Left || edge === RectEdge.Right || edge === RectEdge.CenterX;
        return style(r["of"], "position: relative; " + (x ? "left" : "top") + ": " + Math.ceil(tolerance + 8) + "px");
      }
      if (r?.["kind"] === SpatialRelationKind.Order) {
        if (typeof r["max_gap"] !== "number" || typeof r["min_gap"] !== "number") return;
        const offset = Math.ceil(r["max_gap"] - r["min_gap"] + 2 * tolerance + 8);
        return style(r["after"], "position: relative; " + (r["axis"] === Axis.X ? "left" : "top") + ": " + offset + "px");
      }
    }
  }
}

function changeKey(id: string, revision: string, state: string, change: Change) {
  return canonicalJson([id, revision, state, change]);
}

function compilePlan(program: Program, binding: Binding, file?: EditsFile,
  movement = boundaryProbes(program), examples = program.obligations.obligations.flatMap(o => exampleList(o).examples),
  captured?: ReadonlySet<string>) {
  const candidates: { cite: string; state: string; change: string; target: Target }[] = [];
  const manual: (Target & { cite: string; fields?: string[]; reason?: string })[] = [];
  const boundaries = new Map<string, string[]>();
  const choices = new Map<string, Map<string, string>>();
  const primary = new Map<string, string[]>();
  const example_issues: { kind: "unknown-example" | "duplicate-primary"; edits: string[] }[] = [];
  for (const e of examples) {
    const key = canonicalJson([e.source_obligation_id, e.source_revision]);
    const list = choices.get(key) ?? new Map<string, string>();
    list.set(e.builds, e.reference);
    choices.set(key, list);
  }
  for (const p of movement) {
    const key = canonicalJson([p.rule_id, p.clause, p.revision]);
    const changes = boundaries.get(key) ?? [];
    changes.push(p.change);
    boundaries.set(key, changes);
  }
  const matches = new Map<string, string[]>();
  const cited = new Set<string>();
  for (const entry of file?.edits ?? []) {
    if (entry.kind !== LoadedEditKind.Runnable) continue;
    const { body, state, cites, builds, edit_id } = entry.edit;

    const list = choices.get(canonicalJson([cites.id, cites.revision]));
    const ref = list?.get(builds);
    if (list && !ref) example_issues.push({ kind: "unknown-example", edits: [edit_id] });
    const sentence = canonicalJson([cites.id, cites.revision, builds]);
    cited.add(sentence);
    if (!entry.edit.boundary_rules) primary.set(sentence, [...primary.get(sentence) ?? [], edit_id]);
    if (body.kind !== EditBodyKind.Change) continue;
    const key = changeKey(cites.id, cites.revision, state, body.change);
    matches.set(key, [...matches.get(key) ?? [], edit_id]);
  }
  for (const edits of primary.values())
    if (edits.length > 1) example_issues.push({ kind: "duplicate-primary", edits });

  const clauses = new Map<string, { examples: string[]; states: Set<string> }>();
  for (const c of program.claims) {
    const cite = citationName(program, c);
    const t = c.applicability.transition;
    const states = t ? [t.to, t.from] : ruleStatesOf(c, binding);
    const state = captured && !t ? states.find(s => captured.has(s)) : states[0];
    const line = lineCitesOf(c);
    const claims = claimsOf(c).filter(name => !line?.has(name) || line.get(name)!.includes(c.source_obligation_id));
    if (!claims.length) continue;
    const list = choices.get(canonicalJson([c.source_obligation_id, c.source_revision]));
    const clause = clauses.get(cite) ?? { examples: [...list?.values() ?? []], states: new Set<string>() };
    for (const name of states) clause.states.add(name);
    clauses.set(cite, clause);
    const target = { rule_id: c.rule_id, file: c.span.path, line: c.span.start, states, claims };
    const moves = boundaries.get(canonicalJson([c.rule_id, c.source_obligation_id, c.source_revision]));
    if (moves && Array.isArray(c.expected.stable_fields)) {
      const fields = c.expected.stable_fields.filter(f => f !== RectField.X && f !== RectField.Y);
      if (fields.length) manual.push({ cite, ...target, fields });
    }
    for (const proposed of moves ?? [suggestion(c, binding, !!captured)]) {
      if (!state || !proposed || !/^[\w.:-]+$/.test(state) || !/^[\w.:-]+(?:@[\w.-]+)?$/.test(cite)) {
        manual.push({ cite, ...target });
        continue;
      }
      candidates.push({ cite, state, change: proposed, target });
    }
  }

  // Decode a single in-memory batch through the real edit reader. It checks
  // selectors, pins and competing movement tolerances. The dummy description
  // exists only for decoding and must never appear in the draft or a run.
  const inputs = new Map<string, RunnableEdit>();
  const probes = new Map<string, Proposal>();
  const source = candidates.map(({cite, state, change}, i) =>
    `@defect d${i} for ${cite} in ${state} { builds: "Draft"; ${change} }`);
  const decoded = candidates.length ? decodeEdits(`@dvl 2; @defects for ${program.id};
${source.join("\n")}`,
    "draft.dvl", { program, binding, obligations: program.obligations }) : undefined;
  for (const [i, {cite, state, change, target}] of candidates.entries()) {
    const entry = decoded?.ok ? decoded.value.edits[i] : undefined;
    if (!entry || entry.kind !== LoadedEditKind.Runnable || entry.edit.edit_id !== "d" + i ||
        entry.edit.body.kind !== EditBodyKind.Change) {
      const reason = entry?.kind === LoadedEditKind.Broken ? entry.error : "Cannot express this change in the linked contract.";
      manual.push({ cite, ...target, reason });
      continue;
    }
    const {id, revision} = entry.edit.cites;
    const applied = entry.edit.body.change;
    const key = changeKey(id, revision, state, applied);
    const property = applied.op === "style" ? applied.boundary?.axis ?? applied.declarations[0]!.property : applied.op;
    const prior = probes.get(key);
    if (prior) prior.targets.push(target);
    else {
      inputs.set(key, entry.edit);
      probes.set(key, {
        id: applied.subject + "-" + property + "-" + sha256Hex(key).slice(0, 12), cite, state, change,
        movement: !!entry.edit.boundary_rules,
        targets: [target], matching_edits: matches.get(key) ?? [],
      });
    }
  }
  const uncited_examples = examples
    .filter(e => !cited.has(canonicalJson([e.source_obligation_id, e.source_revision, e.builds]))).map(e => e.reference);
  const sentences = [...clauses].map(([cite, {examples, states}]) => ({ cite, examples, states: [...states] }));
  return { inputs, probes, plan: { probes: [...probes.values()], manual, sentences, uncited_examples, example_issues } };
}

export function defectPlan(program: Program, binding: Binding, file?: EditsFile,
  movement?: ReturnType<typeof boundaryProbes>, examples?: Parameters<typeof compilePlan>[4]) {
  return compilePlan(program, binding, file, movement, examples).plan;
}

// Only the already validated typed operations enter the browser. No draft,
// script or author-supplied example is interpreted as a mechanical change.
export function mechanicalPlan(program: Program, binding: Binding, snapshots: readonly Snapshot[]) {
  const captured = new Set(snapshots.map(s => s.state_id));
  const { inputs, probes, plan } = compilePlan(program, binding, undefined, undefined, [], captured);
  const manual = [];
  const claims = new Map(program.claims.map(c => [canonicalJson([c.rule_id, citationName(program, c)]), c]));
  for (const item of plan.manual) {
    const parts = item.claims.length > 1 ? item.claims.map(claim => ({...item, claims: [claim]})) : [item];
    for (const target of parts) {
      const c = claims.get(canonicalJson([target.rule_id, target.cite]))!;
      const state = c.applicability.transition?.to ?? target.states.find(s => captured.has(s));
      const operation = !target.fields && state && extraChange(c, binding, state, snapshots, target.claims[0]!);
      if (!state || !operation) {
        manual.push({ rule_id: target.rule_id, claims: target.claims, fields: target.fields ?? [] });
        continue;
      }
      const cites = { id: c.source_obligation_id, revision: c.source_revision };
      const key = canonicalJson([cites, state, operation]);
      const shared = probes.get(key);
      if (shared) { shared.targets.push(target); continue; }
      const id = operation.subject + "-" + operation.op + "-" + sha256Hex(key).slice(0, 12);
      const change = operation.op + " " + operation.subject;
      inputs.set(key, { edit_id: id, cites, state, builds: change, body: { kind: EditBodyKind.Mechanical, operation } });
      probes.set(key, { id, cite: target.cite, state, change, movement: false, targets: [target], matching_edits: [] });
    }
  }
  const edits = [...probes].map(([key, probe]) => {
    const edit = inputs.get(key)!;
    return { kind: LoadedEditKind.Runnable, edit: { ...edit, edit_id: probe.id, builds: probe.change } } as const;
  });
  const file: EditsFile = { path: "@mechanical", sha256: sha256Hex(canonicalJson(edits)), edits };
  return { file, probes: [...probes.values()].map(p => ({ edit_id: p.id, change: p.change, targets: p.targets.map(({rule_id, claims}) => ({rule_id, claims})) })),
    manual };
}

export function renderDraft(id: string, plan: ReturnType<typeof defectPlan>) {
  const lines = ["@dvl 2;", "@defects for " + id + ";", "",
    "// Keep one primary per approved sentence judged here. Drop out-of-scope slots and name their verifier.",
    "// All changes are rule-derived suggestions. Confirm against the brief. Never invent a sentence.",
    "// Replace choose with approved evidence. Enter movement APPROVED from the brief, including px."];
  const groups = new Map<string, Proposal[]>();
  for (const p of plan.probes) {
    const group = groups.get(p.cite) ?? [];
    group.push(p);
    groups.set(p.cite, group);
  }
  for (const {cite, states, examples} of plan.sentences) {
    if (!/^[\w.:-]+(?:@[\w.-]+)?$/.test(cite)) continue;
    const group = groups.get(cite) ?? [];
    lines.push("", "// " + cite + (examples.length ? " choices: " + examples.join(" ") : " — quote the approved sentence verbatim, or report a brief gap."));
    // No automatic association between an assertion and a prose example.
    // Offer changes as alternatives beside one primary slot per sentence.
    if (examples.length) {
      for (const p of group) if (!p.movement) lines.push("// In " + p.state + " try " + p.change);
      const state = states.length === 1 && /^[\w.:-]+$/.test(states[0]!) ? states[0] : "choose";
      for (const ref of examples) {
        lines.push("@defect example-" + ref.slice(8, -1) + " for " + cite + " in " + state + " {",
          "  builds: " + ref + ";", "  change: choose;", "}");
      }
    }
    for (const p of group) {
      if (examples.length && !p.movement) continue;
      const change = p.movement ? p.change.replace(/beyond [\d.]+px/, "beyond APPROVED") : p.change;
      lines.push("// Lines " + [...new Set(p.targets.map(t => t.line))].join(", "),
        "@defect " + p.id + " for " + cite + " in " + p.state + " {", "  builds: choose;", "  " + change, "}");
    }
  }
  for (const m of plan.manual) {
    const note = "// Manual " + m.cite + " line " + m.line + " " + m.rule_id + " in " + m.states.join(", ") +
      " (" + (m.fields ?? m.claims).join(", ") + ")" + (m.reason ? " " + m.reason : "");
    lines.push(note.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " "));
  }
  return lines.join("\n");
}
