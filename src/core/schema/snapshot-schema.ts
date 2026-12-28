// NOTE spec §5(c) / ADR-0094 D4 — an observation snapshot is EVIDENCE, not truth by
// annotation. `manifest_ref` is required (no orphan observation can feed a pass —
// AC27/I9); `computed_style` is a closed struct of the raw getComputedStyle strings
// for the supported property set, so `min-height` is unrepresentable and the
// `transformed` proxy cannot be smuggled in (R13/AC11); `facts` are six independent
// booleans with no derived `visible` summary (R22); rects are finite floats with no
// integer constraint (fractional CSS px, KTD12).
import * as Schema from "effect/Schema";
import { BoxRecordKind, BoxRefusal, ContrastRecordKind, ContrastRefusal, ContrastSample, CoordinateFrame, CustomPropertyReadKind, DeliveryEvent, ObservationCapability } from "../enums";
import {
  Arr,
  decodeWith,
  FiniteNumber,
  NonEmptyString,
  NonNegativeInteger,
  PositiveInteger,
  Sha256Hex,
} from "./decode";

// NOTE SIS-1341 KTD5 / R17 — the NETWORK witness of a declared asset's delivery, placed beside the
// page-confirmed environment: what the session saw for the declared URL pattern (status, body sha256,
// size, whether a Worker started from it). A 200 alone is not delivery — only the body hash
// distinguishes the real served asset from a route-fulfilled substitute (F5). A request failure is
// recorded with null status/hash (an aborted delivery is evidence, never a dropped record).
export const ServedAssetRecordSchema = Schema.Struct({
  asset_id: NonEmptyString,
  url: NonEmptyString,
  delivery: Schema.Enums(DeliveryEvent),
  status: Schema.NullOr(Schema.Number),
  sha256: Schema.NullOr(Sha256Hex),
  size: Schema.NullOr(Schema.Number),
  worker_started: Schema.Boolean,
  failure_text: Schema.optional(Schema.String),
  // NOTE SIS-1769 KTD5 / ADR-0094:D13 — the request's resource type exactly as Playwright's
  // `request.resourceType()` reports it ("script", "fetch", "xhr", …), on response AND request-failure
  // records. Playwright's own string, not an enum: its set is Playwright's, and one new value must not
  // make every summary holding it fail decode. Optional, so a record collected before the field existed
  // still decodes; such a record never meets the module-script rule's script-load condition.
  resource_type: Schema.optional(NonEmptyString),
  // NOTE SIS-1769 / ADR-0094:D21 — on a record of a `module-script` asset only: whether the page's JS
  // coverage saw code at the record's URL run. A modulepreload or a fetch of the genuine bytes reads
  // `resource_type: "script"` / `"fetch"` but evaluates nothing; only an evaluated module is the
  // dependency boundary exercised (CRH-0035). Absent on Worker records and on records collected before
  // the field existed; absent or false never closes a module-script row.
  module_evaluated: Schema.optional(Schema.Boolean),
});
/** The `resource_type` Playwright reports for a load of the bytes as code (static or dynamic import, module or classic script) — ADR-0094:D13. */
export const SCRIPT_RESOURCE_TYPE = "script";
export type ServedAssetRecord = typeof ServedAssetRecordSchema.Type;
import { ManifestRefSchema } from "./manifest-schema";
import { ActionKind, VisiblePredicateSchema, type Confirmation } from "./binding-schema";

const BrowserTime = FiniteNumber.pipe(Schema.greaterThanOrEqualTo(0));
export const InputReceiptSchema = Schema.Struct({
  action_id: NonEmptyString,
  generation: NonEmptyString,
  input_kind: Schema.Enums(ActionKind),
  event_kind: Schema.Literal("pointerdown", "pointerover", "pointermove", "keydown"),
  input_at_ms: BrowserTime,
  trusted: Schema.Literal(true),
  viewport: Schema.Struct({ w: PositiveInteger, h: PositiveInteger }),
});
export type InputReceipt = typeof InputReceiptSchema.Type;
export const InteractionReceiptSchema = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal("visible-response"), input: InputReceiptSchema,
    response_at_ms: BrowserTime, response_ms: BrowserTime,
    ceiling_ms: Schema.Literal(150), ideal_met: Schema.Boolean,
    response_kind: Schema.Literal("terminal", "pending"), visible: VisiblePredicateSchema,
    completion_at_ms: Schema.optional(BrowserTime), completion_ms: Schema.optional(BrowserTime),
  }),
  Schema.Struct({
    kind: Schema.Literal("native-suppressed"), input: InputReceiptSchema,
    observation_ms: Schema.Literal(150), unchanged_state: NonEmptyString, disabled: Schema.Literal(true),
  }),
);
export type InteractionReceipt = typeof InteractionReceiptSchema.Type;

export const RectSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type Rect = typeof RectSchema.Type;

/** Raw computed-style strings for the supported set only (normalization is the operator's job). */
export const ComputedStyleSchema = Schema.Struct({
  font_size: Schema.optional(Schema.String),
  line_height: Schema.optional(Schema.String),
  font_weight: Schema.optional(Schema.String),
  text_transform: Schema.optional(Schema.String),
  letter_spacing: Schema.optional(Schema.String),
  font_family: Schema.optional(Schema.String),
  font_style: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  background_color: Schema.optional(Schema.String),
  border_top_width: Schema.optional(Schema.String),
  border_style: Schema.optional(Schema.String),
  pointer_events: Schema.optional(Schema.String),
  background_image: Schema.optional(Schema.String),
  border_top_style: Schema.optional(Schema.String),
  border_top_color: Schema.optional(Schema.String),
  border_left_width: Schema.optional(Schema.String),
  border_left_color: Schema.optional(Schema.String),
  box_shadow: Schema.optional(Schema.String),
  display: Schema.optional(Schema.String),
  visibility: Schema.optional(Schema.String),
  row_gap: Schema.optional(Schema.String),
  // SIS-1318 box vocabulary (optional: snapshots recorded before it exist).
  border_bottom_width: Schema.optional(Schema.String),
  border_right_width: Schema.optional(Schema.String),
  border_top_left_radius: Schema.optional(Schema.String),
  outline_width: Schema.optional(Schema.String),
  outline_style: Schema.optional(Schema.String),
  outline_color: Schema.optional(Schema.String),
  opacity: Schema.optional(Schema.String),
  position: Schema.optional(Schema.String),
  // SIS-1319 / ADR-0092 D7 — box and decoration properties (collector "2"); optional so a snapshot an
  // older collector wrote still decodes, and the operator reports the property as unrecorded.
  border_width: Schema.optional(Schema.String),
  border_right_color: Schema.optional(Schema.String),
  border_bottom_color: Schema.optional(Schema.String),
  border_left_style: Schema.optional(Schema.String),
  border_radius: Schema.optional(Schema.String),
  text_decoration_line: Schema.optional(Schema.String),
  overflow_x: Schema.optional(Schema.String),
  // SIS-1769 / ADR-0094:D15 — the raw computed SVG paint and stroke (collector "3"): `fill` and `stroke`
  // as Chromium serializes them (`rgb(…)`, `none`, `url("#g") rgb(…)`), `stroke-width` and
  // `stroke-dasharray`. Optional, so a snapshot an older collector wrote decodes and the paint keys
  // report the property as not recorded.
  fill: Schema.optional(Schema.String),
  stroke: Schema.optional(Schema.String),
  stroke_width: Schema.optional(Schema.String),
  stroke_dasharray: Schema.optional(Schema.String),
  // SIS-1815 / ADR-0094:D45 — collector "4": the raw computed text-overflow, overflow-y, max-height,
  // transform, rotate, scale, animation-name and white-space. Optional, so an older snapshot decodes and
  // every key that reads one reports it as not recorded; an empty recorded string is a value the
  // normalizer cannot read, not an absence (ADR-0094:D45).
  text_overflow: Schema.optional(Schema.String),
  overflow_y: Schema.optional(Schema.String),
  max_height: Schema.optional(Schema.String),
  transform: Schema.optional(Schema.String),
  rotate: Schema.optional(Schema.String),
  scale: Schema.optional(Schema.String),
  animation_name: Schema.optional(Schema.String),
  white_space: Schema.optional(Schema.String),
  // NOTE SIS-1819 / ADR-0094:D97 (plan-0652 KTD7) — collector "6": the raw computed `mask-image` of every observed
  // element, read by `getPropertyValue`. computed-style@1 reduces it to `mask_fade_edges` / `mask_fade_px`; the raw
  // string is never bound. Optional, so an older snapshot reads both keys as not recorded (ADR-0094:D45).
  mask_image: Schema.optional(Schema.String),
});
export type ComputedStyle = typeof ComputedStyleSchema.Type;

// A partial observation must identify itself. A truncated full snapshot still fails decoding.
export const FactsSchema = Schema.Union(Schema.Struct({
  present: Schema.Boolean,
  has_layout_box: Schema.Boolean,
  css_visible: Schema.Boolean,
  clipped_by_ancestor: Schema.Boolean,
  occluded_sample: Schema.Boolean,
  transformed: Schema.Boolean,
}), Schema.Struct({
  projected: Schema.Literal(true),
  present: Schema.Boolean,
  has_layout_box: Schema.Boolean,
  css_visible: Schema.optional(Schema.Boolean),
  clipped_by_ancestor: Schema.optional(Schema.Boolean),
  occluded_sample: Schema.optional(Schema.Boolean),
  transformed: Schema.optional(Schema.Boolean),
}));
export type Facts = typeof FactsSchema.Type;

/** SIS-1769 KTD10 / ADR-0094:D17–D18 — a requested custom property's read: its raw computed value, or missing. */
export const CustomPropertyReadSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal(CustomPropertyReadKind.Value), value: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(CustomPropertyReadKind.Missing) }),
);
export type CustomPropertyRead = typeof CustomPropertyReadSchema.Type;

// NOTE SIS-1815 / ADR-0094:D45–D51 (plan-0648 KTD2) — collector "4"'s records, each beside `facts`
// (ADR-0094:D4) and each optional, so a snapshot an older collector wrote decodes to exactly itself and
// every key or measurement that reads one reports it as not recorded. The boxes and the contrast record
// are closed unions: a record holds the measurement OR the typed reason it was refused, never both, and a
// refusal is never a number (ADR-0094:D51). The contrast record holds raw colors only; the core
// normalizes, composites and computes the ratio (KTD1), so the ratio has one place it comes from.

/** ADR-0094:D46 — the element's computed `user-select` keyword and the value its `auto` resolves to (the value in use). */
export const UserSelectRecordSchema = Schema.Struct({ computed: Schema.String, resolved: Schema.String });

/** ADR-0094:D49 — the content box (inside the padding) and the padding box (inside the border), or the reason they are not one box. */
export const BoxesRecordSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal(BoxRecordKind.Measured), content_box: RectSchema, padding_box: RectSchema }),
  Schema.Struct({ kind: Schema.Literal(BoxRecordKind.Refused), reason: Schema.Enums(BoxRefusal), detail: Schema.String }),
);
export type BoxesRecord = typeof BoxesRecordSchema.Type;

/**
 * ADR-0094:D50–D51 — the backdrop walk: the raw foreground `color`, the kept layers' raw
 * `background-color`s from the element up (the last one the layer the walk stopped at), and whether the
 * paint-stack sample ran; or the page-side reason the walk was refused.
 */
export const ContrastRecordSchema = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal(ContrastRecordKind.Walked),
    foreground: Schema.String,
    layers: Schema.NonEmptyArray(Schema.String),
    sample: Schema.Enums(ContrastSample),
  }),
  Schema.Struct({ kind: Schema.Literal(ContrastRecordKind.Refused), reason: Schema.Enums(ContrastRefusal), detail: Schema.String }),
);
export type ContrastRecord = typeof ContrastRecordSchema.Type;

/** ADR-0094:D97 (PA-30) — the seven computed mask-geometry values, each as `getPropertyValue` serializes it. */
export const MaskGeometrySchema = Schema.Struct({
  mask_size: Schema.String,
  mask_repeat: Schema.String,
  mask_position: Schema.String,
  mask_origin: Schema.String,
  mask_clip: Schema.String,
  mask_composite: Schema.String,
  mask_mode: Schema.String,
});

export const ObservedElementSchema = Schema.Struct({
  rect: RectSchema,
  frame: Schema.Enums(CoordinateFrame),
  computed_style: ComputedStyleSchema,
  text: Schema.Struct({
    text_content: Schema.optional(Schema.String),
    rendered_text: Schema.optional(Schema.String),
    visible_sequence: Schema.optional(Schema.String),
  }),
  activation: Schema.optional(Schema.Struct({
    disabled: Schema.Boolean,
    inert: Schema.Boolean,
    aria_disabled: Schema.Boolean,
    center_hit: Schema.Boolean,
  })),
  facts: FactsSchema,
  /** Raw DOM attributes captured as observation data for declared transition comparisons. */
  attributes: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.String })),
  overflow_x_excess_px: Schema.optional(Schema.Number),
  /** SIS-1367 — for SVG geometry only: how many subpaths the element draws (a `path` with N `M`/`m` commands; 1 for line/rect/…). A connection is ONE continuous path; a bounding box cannot tell two stubs from a segment. */
  svg_subpaths: Schema.optional(NonNegativeInteger),
  /**
   * SIS-1769 / ADR-0094:D11 — how many drawn marks the element's subtree holds (collector "3"). Its own
   * fact, beside `facts` and never derived from them (ADR-0094:D4). Optional: a snapshot an older
   * collector wrote holds no count, and an absent count never establishes drawing.
   */
  drawn_marks: Schema.optional(NonNegativeInteger),
  /**
   * SIS-1769 / ADR-0094:D17 — the custom properties the run's computed-style rules name for this
   * element's subject, keyed by name, each read as `getComputedStyle(el).getPropertyValue(name)`.
   * Absent when no rule names one (only requested names are read).
   */
  custom_properties: Schema.optional(Schema.Record({ key: Schema.String, value: CustomPropertyReadSchema })),
  /** SIS-1815 / ADR-0094:D46 — collector "4": the computed and resolved `user-select`. */
  user_select: Schema.optional(UserSelectRecordSchema),
  /** SIS-1815 / ADR-0094:D48 — `max(0, scrollHeight − clientHeight)`, the document's on the root, beside the horizontal excess. */
  overflow_y_excess_px: Schema.optional(Schema.Number),
  /** SIS-1815 / ADR-0094:D49 — the content and padding boxes, or why they are not recorded. */
  boxes: Schema.optional(BoxesRecordSchema),
  /** SIS-1815 / ADR-0094:D50–D51 — the backdrop walk's raw colors, or why no one solid color is known behind the text. */
  contrast: Schema.optional(ContrastRecordSchema),
  /**
   * SIS-1817 / ADR-0094:D75 (plan-0650 KTD4) — collector "5": per scope subject the run's rules name, the sorted
   * indexes (into that subject's `elements`, document order) of the scope elements containing this element in the
   * composed tree, itself included. Absent when no rule names a scope, so every earlier snapshot keeps its id.
   */
  scopes: Schema.optional(Schema.Record({ key: Schema.String, value: Arr(NonNegativeInteger) })),
  // NOTE SIS-1819 (plan-0652 KTD4 / KTD5 / KTD7) — collector "6"'s facts, each optional with no default so every
  // earlier snapshot decodes to itself and keeps its id:
  // - `document_order` (ADR-0094:D84): the element's position in one composed-tree pre-order walk, recorded only on
  //   elements of the subjects a text form names;
  // - `aria_snapshot` / `aria_snapshot_truncated` (ADR-0094:D88): `locator.ariaSnapshot()` for the element, at most
  //   65,536 UTF-16 code units, recorded only on subjects an accessibility outline names;
  // - `mask_geometry` (ADR-0094:D97 as amended by PA-30): the seven computed mask-geometry values, on every element;
  // - `scroll_left_px` (ADR-0094:D100): the browser's `scrollLeft`, read in the same observation as the excess.
  document_order: Schema.optional(NonNegativeInteger),
  aria_snapshot: Schema.optional(Schema.String),
  aria_snapshot_truncated: Schema.optional(Schema.Boolean),
  mask_geometry: Schema.optional(MaskGeometrySchema),
  scroll_left_px: Schema.optional(FiniteNumber),
});
export type ObservedElement = typeof ObservedElementSchema.Type;

export const ObservedSubjectSchema = Schema.Struct({
  semantic_id: NonEmptyString,
  resolved_count: NonNegativeInteger,
  elements: Arr(ObservedElementSchema),
});
export type ObservedSubject = typeof ObservedSubjectSchema.Type;

export const EnvironmentSchema = Schema.Struct({
  browser_build: NonEmptyString,
  viewport: Schema.Struct({ w: PositiveInteger, h: PositiveInteger }),
  device_scale: FiniteNumber,
  locale: Schema.String,
  fonts_ready: Schema.Boolean,
  font_identities: Arr(Schema.String),
  asset_identities: Arr(Schema.String),
  scroll_positions: Schema.Struct({ x: FiniteNumber, y: FiniteNumber }),
  readiness_policy: Schema.Struct({ id: NonEmptyString, timeout_ms: PositiveInteger }),
  timings: Schema.Record({ key: Schema.String, value: FiniteNumber }),
  served_assets: Schema.optional(Arr(ServedAssetRecordSchema)),
  // NOTE SIS-1816 KTD10 / ADR-0094:D54 — the text size (css px) the collector confirmed before this capture. A
  // capture is identified by (state, viewport, text size); absent reads as 16, because no earlier collector
  // changed the size. Optional with no default, so every stored snapshot decodes to itself.
  text_size_px: Schema.optional(PositiveInteger),
  // NOTE SIS-1818 KTD4 / ADR-0094:D69 — the document's `performance.timeOrigin` (ms) when this capture was taken. A
  // reload renews it, so the driver compares it with the arrival's and refuses a capture taken on another load. It
  // differs on every run, so it is stamped after the snapshot id is computed, as `timings` is (R47's shared id).
  load_identity: Schema.optional(FiniteNumber),
  // NOTE SIS-1818 KTD14 / ADR-0094:D72 — the offset (css px) of each subject a step scrolled, by semantic id. It is
  // deterministic and part of what was judged, so it is inside the hashed environment. Absent when no step scrolled.
  step_scroll_offsets: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Struct({ x: FiniteNumber, y: FiniteNumber }) })),
});
export type Environment = typeof EnvironmentSchema.Type;

export const UnboundNativeControlSchema = Schema.Struct({
  locator: NonEmptyString,
  tag: NonEmptyString,
  rect: RectSchema,
  text_content: Schema.String,
});
export type UnboundNativeControl = typeof UnboundNativeControlSchema.Type;

export const SnapshotDiagnosticSchema = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
});

export const SnapshotSchema = Schema.Struct({
  snapshot_id: NonEmptyString,
  manifest_ref: ManifestRefSchema,
  collector_version: NonEmptyString,
  capability_envelope_ref: NonEmptyString,
  capability_envelope: Arr(Schema.Enums(ObservationCapability)),
  environment: EnvironmentSchema,
  state_id: NonEmptyString,
  subjects: Arr(ObservedSubjectSchema),
  unbound_native_controls: Arr(UnboundNativeControlSchema),
  diagnostics: Arr(SnapshotDiagnosticSchema),
});
export type Snapshot = typeof SnapshotSchema.Type;

export const decodeSnapshot = decodeWith(SnapshotSchema);

/** A completed transition capture (S8→S11): both snapshots plus the OBSERVED after-state confirmation. */
export type TransitionCapture = {
  readonly action_id: string;
  readonly before: Snapshot;
  readonly after: Snapshot;
  readonly after_confirmation: { readonly confirmation: Confirmation; readonly observed: string };
  readonly interaction?: InteractionReceipt;
};
