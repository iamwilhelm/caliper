// The operator registry calls these during compilation. The planner only ever
// sees the resulting read instructions. No HTML or live values enter this phase.
import { KEY_ATTRIBUTE } from "../each/keys";
import { AssetBoundary, OperatorId, OutcomeClass } from "../enums";
import { borderColorFields, customPropertyMap, StyleProperty } from "../operators/computed-style";
import { ClaimKind, LineQuantity, parseLine } from "../operators/line-shape";
import { Measurement } from "../operators/numeric-range";
import { SpatialRelationKind } from "../operators/spatial-relation";
import type { ResolvedRule } from "../profile/profile-resolve";
import { assetBoundary, type Binding } from "../schema/binding-schema";
import type { ObligationList } from "../schema/obligations-schema";
import { ariaSubjectIdsOf, textSubjectIdsOf } from "../text/text-shape";

export type Fields = Readonly<Record<string, readonly string[]>>;
type Dependencies = (rule: ResolvedRule) => Fields;

const attributeRead = (name: string) => "attribute:" + name;
const styleProperties = new Set<string>(Object.values(StyleProperty));

// Several normalized values can depend on one raw fact. Some, such as rotation,
// require multiple raw properties to be interpretable at all.
function styleReads(property: string): string[] {
  if (!styleProperties.has(property)) return [];
  if (property.startsWith("box_shadow") || property.startsWith("ring_")) return ["box_shadow"];
  if (property.startsWith("mask_fade")) return ["mask_image", "mask_geometry"];
  switch (property) {
    case "font_family_first": return ["font_family"];
    case "letter_spacing_em": return ["font_size", "letter_spacing"];
    case "border_color_srgb": return Object.values(borderColorFields);
    case "border_width_max_px": return ["border_width"];
    case "border_radius_min_px": return ["border_radius"];
    case "stroke_dasharray_kind": return ["stroke_dasharray"];
    case "rotation_deg": return ["rotate", "scale", "transform"];
    case "scroll_position_x": return ["scroll_left_px", "overflow_x_excess_px"];
    default: return [property.replace(/_(px|srgb)$/, "")];
  }
}

type Read = (subject: string, ...fields: string[]) => void;

function project(emit: (rule: ResolvedRule, read: Read) => void): Dependencies {
  return rule => {
    const index = new Map<string, Set<string>>();
    const read: Read = (id, ...fields) => {
      const set = index.get(id) ?? new Set<string>();
      for (const field of fields) set.add(field);
      index.set(id, set);
    };
    // NOTE SIS-1817 KTD4 — scope membership comes from a claim, never from the binding.
    if (rule.for_each) read(rule.for_each.subject, "scope");
    emit(rule, read);
    return Object.fromEntries([...index].map(([id, fields]) => [id, [...fields].sort()]));
  };
}

const subjects = (...fields: string[]) => project((rule, read) => {
  for (const s of rule.subjects) read(s.semantic_id, ...fields);
});

// NOTE SIS-1819 KTD4, KTD5 — marked parts can be absent. When present they still participate in the
// containment, order and rendered text checks.
const text = project((rule, read) => {
  for (const id of textSubjectIdsOf(rule)) read(id, "document_order", "rendered_text", "scope", "show");
});

export const dependencies: Readonly<Record<OperatorId, Dependencies>> = {
  [OperatorId.ComputedStyle]: project((rule, read) => {
    const fields = Object.keys(rule.expected.value ?? {}).flatMap(styleReads);
    // NOTE SIS-1769 KTD9 — ordinary properties must never reach the custom property reader.
    fields.push(...Object.keys(customPropertyMap(rule.expected.value) ?? {}).filter(name => name.startsWith("--")));
    for (const s of rule.subjects) read(s.semantic_id, ...fields);
  }),
  [OperatorId.NumericRange]: project((rule, read) => {
    const metric = rule.expected.measurement;
    if (!metric) return;
    const field = metric === Measurement.RectWidth || metric === Measurement.RectHeight ? "rect" : metric;
    for (const s of rule.subjects) read(s.semantic_id, field);
  }),
  [OperatorId.PresenceTransition]: subjects("resolved_count"),
  [OperatorId.AttributeTransition]: project((rule, read) => {
    const name = rule.expected.attribute_name;
    if (name) for (const s of rule.subjects) read(s.semantic_id, attributeRead(name));
  }),
  [OperatorId.SameAs]: subjects("rendered_text", "show", "rect"),
  [OperatorId.Line]: project((rule, read) => {
    const line = parseLine(rule.expected.line);
    if (!line.ok) return;
    for (const part of line.value.parts) read(part.subject, "rect", "show");
    const { starts_at: start, hides_only_when_not_fit: fit, gives_way: give, equal } = line.value.claims;
    // Both the leading edge and the fit container may be the row itself.
    if (start.kind === ClaimKind.Claimed) read(start.params.part, "rect");
    if (fit.kind === ClaimKind.Claimed) read(fit.params.within, "content_box.width");
    if (give.kind === ClaimKind.Claimed) for (const id of give.params.order) read(id, "overflow_x_excess_px");
    if (equal.kind === ClaimKind.Claimed && equal.params.of === LineQuantity.FontSize)
      for (const id of equal.params.parts) read(id, "font_size");
  }),
  [OperatorId.ClosedOutline]: text,
  [OperatorId.RegionEquality]: text,
  [OperatorId.AccessibilityOutline]: project((rule, read) => {
    for (const id of ariaSubjectIdsOf(rule)) read(id, "aria");
  }),
  [OperatorId.StableGeometry]: subjects("rect"),
  [OperatorId.SpatialRelation]: project((rule, read) => {
    for (const s of rule.subjects) read(s.semantic_id, "rect");
    const relation = rule.expected.relation;
    if (relation?.kind === SpatialRelationKind.Connects && typeof relation.edge === "string") read(relation.edge, "svg_subpaths");
  }),
  [OperatorId.ElementState]: project((rule, read) => {
    for (const { semantic_id } of rule.subjects) {
      read(semantic_id, "css_visible");
      if (rule.expected.actionable !== undefined) read(semantic_id, "activation");
      if (rule.expected.sequence) read(semantic_id, "visible_sequence");
    }
  }),
  [OperatorId.NamedRegionText]: subjects("text"),
};

type Evidence = { state: string; reason: string; subject: string; field: string };

/** Evidence with consumers outside the assertions survives rule focus and edit specialization. */
export function mandatory(binding: Binding, obligations: ObligationList): Evidence[] {
  const inputs: Evidence[] = [];
  const keyed = binding.subjects.filter(subject => subject.key !== undefined);
  for (const { state_id: state, confirmation } of binding.states) {
    for (const { semantic_id: subject } of keyed) {
      inputs.push({ state, reason: "key", subject, field: attributeRead(KEY_ATTRIBUTE) });
    }
    const field = "count" in confirmation ? "resolved_count" : "text" in confirmation ? "text_content" : attributeRead(confirmation.attribute);
    inputs.push({ state, reason: "confirmation", subject: confirmation.subject, field });
  }
  for (const { outcome, source_obligation_id } of obligations.obligations) {
    if (!outcome) continue;
    const { state, faces, absent } = outcome.expected_outcome;
    const record = (subject: string, field: string) => inputs.push({ state, reason: "outcome " + source_obligation_id, subject, field });
    if (faces && outcome.outcome_class === OutcomeClass.Healthy) {
      record(faces.rendered, "show");
      const asset = binding.observed_assets?.find(a => a.asset_id === outcome.closing_asset?.asset_id);
      if (asset && assetBoundary(asset) === AssetBoundary.ModuleScript) record(faces.rendered, "drawn_marks");
      record(faces.error, "resolved_count");
      record(faces.diagnostic, "rendered_text");
    } else if (faces) {
      record(faces.rendered, "resolved_count");
      record(faces.error, "show");
      record(faces.diagnostic, "resolved_count");
    }
    for (const subject of absent ?? []) record(subject, "resolved_count");
  }
  return inputs;
}
