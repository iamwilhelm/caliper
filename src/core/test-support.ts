// NOTE test_writer (SIS-1340) — shared fixture BUILDERS for the core test suites.
// Every shape here transcribes spec-0403 §5 (a)–(g) with snake_case field names
// (CLAUDE.md boundary convention) and the enums from ./enums. This file is data
// only: no browser, fs, clock, or network (the boundary scan walks it). The
// implementer should reconcile the schema modules against THESE shapes — they
// are the single place the tests' assumptions about field layout live.
//
// knip: this module is imported only by *.test.ts files; add it to knip.json
// `ignore` (or treat test-support as an entry) — flagged as a convention gap in
// the test_writer return.
import {
  CardinalityKind,
  CoordinateFrame,
  EvidenceState,
  ObservationCapability,
  OperatorId,
  OperatorVersion,
  ProvenanceKind,
  VerifierKind,
  ViewportClass,
} from "./enums";
import type { Binding, Confirmation, SetupStep } from "./schema/binding-schema";
import { ActionKind, SetupStepKind } from "./schema/binding-schema";
import type { Cardinality, ClaimSpec, Declaration, Dimensions } from "./dvl/operands";
import { declarationOf } from "./dvl/parse-operands";
import { assemble } from "./dvl/program";
import type { FreshnessDecision as FreshnessDecisionRecord, ManifestRef } from "./schema/manifest-schema";
import type { Obligation, ObligationList } from "./schema/obligations-schema";
import type { Profile } from "./schema/profile-schema";
import { decodeSnapshot } from "./schema/snapshot-schema";
import type {
  ComputedStyle,
  Environment,
  Facts,
  ObservedElement,
  ObservedSubject,
  Rect,
  Snapshot,
  TransitionCapture,
} from "./schema/snapshot-schema";
import { RectField } from "./operators/stable-geometry";

export const SAMPLE_REV = "sample-v1";
export const PAGING_REV = "pages-v1";
export const ANSWER_TEXT = "The browser holds the token.";

// ---------------------------------------------------------------- cardinality

export const one: Cardinality = { kind: CardinalityKind.One };
export const atLeastOne: Cardinality = { kind: CardinalityKind.AtLeastOne };
export const exactly = (n: number): Cardinality => ({ kind: CardinalityKind.Exactly, n });
export const absent: Cardinality = { kind: CardinalityKind.Absent };

// ------------------------------------------------------------------- profile

function role(
  value: number | string | Record<string, number | string>,
  unit: string | undefined,
  kind: ProvenanceKind,
  document_id: string,
  document_revision: string,
  section: string,
) {
  const base = {
    value,
    source: { kind, document_id, document_revision, section, content_hash: "0".repeat(64) },
  };
  return unit === undefined ? base : { ...base, unit };
}

const DS_ID = "Test design system";
const DS_REV = "sample-v1";

/** Profile v1: the KTD9 transcription (subset sufficient for the tests). */
export function profileV1(): Profile {
  return {
    schema_version: "1",
    profile_id: "test-profile",
    profile_version: "1",
    source: { document_id: DS_ID, document_revision: DS_REV },
    roles: {
      "touch-target-min-mobile": role(44, "css-px", ProvenanceKind.DesignSystem, DS_ID, DS_REV, "Controls"),
      "control-height-xs": role(24, "css-px", ProvenanceKind.DesignBrief, "DSB-9200", SAMPLE_REV, "Controls"),
      "breakpoint-mobile-max": role(768, "css-px", ProvenanceKind.DesignSystem, DS_ID, DS_REV, "Layout"),
      overline: role(
        { font_size_px: 12, font_weight: 600, text_transform: "uppercase", letter_spacing_em: 0.04 },
        undefined,
        ProvenanceKind.DesignSystem,
        DS_ID,
        DS_REV,
        "Typography",
      ),
      "control-mono": role(
        { font_size_px: 12, font_weight: 400 },
        undefined,
        ProvenanceKind.DesignBrief,
        "DSB-9200",
        SAMPLE_REV,
        "Controls",
      ),
      answer: role({ font_size_px: 19 }, undefined, ProvenanceKind.DesignBrief, "DSB-9200", SAMPLE_REV, "Typography"),
      ink: role({ color_srgb: "#402900" }, undefined, ProvenanceKind.DesignSystem, DS_ID, DS_REV, "Color"),
      "ink-muted": role({ color_srgb: "#987b49" }, undefined, ProvenanceKind.DesignSystem, DS_ID, DS_REV, "Color"),
      "ink-muted-strong": role(
        { color_srgb: "#634813" },
        undefined,
        ProvenanceKind.DesignBrief,
        "DSB-9201",
        PAGING_REV,
        "Amendment 2026-08-04",
      ),
    },
    transcriptions: [],
  };
}

/** Profile v2 differs from v1 in exactly one role value (AC21). */
export function profileV2(): Profile {
  const p = profileV1();
  return {
    ...p,
    profile_version: "2",
    roles: {
      ...p.roles,
      "touch-target-min-mobile": role(48, "css-px", ProvenanceKind.DesignSystem, DS_ID, DS_REV, "Controls"),
    },
  };
}

// ----------------------------------------------------------- compiler inputs

export const CALIBRATION_CONSUMER = "calibration";

// NOTE SIS-1816 U1 — the compiler consumes one declaration per authored assertion.
// Operator tests can provide a single claimed obligation as shorthand.
export type TestClaim = ClaimSpec | Declaration;
export function declarationsOf(...specs: readonly TestClaim[]): Declaration[] {
  return specs.map(spec => {
    if ("cites" in spec) return spec;
    const { source_obligation_id: id, source_revision: revision, ...args } = spec;
    return { ...args, cites: [{ id, revision }] };
  });
}

/** Scope tests use literal DVL words. Parse them before planning or evaluating. */
export function law(clauses: readonly string[], words: Record<string, unknown>, base: ClaimSpec = controlHeightRule()): Declaration {
  const { source_obligation_id: _id, source_revision: revision, applicability, ...rest } = base;
  const { viewport: _v, ...app } = applicability;
  return declarationOf({
    ...rest,
    cites: clauses.map(id => ({ id, revision })),
    applicability: { ...app, ...words },
  }, { number: 1, text: base.rule_id });
}

/** Assemble after all fixture overrides, so scope checks see the exact binding and ledger being judged. */
export function programFor(
  specs: readonly TestClaim[],
  inputs: Partial<Parameters<typeof assemble>[1]> = {},
  dimensions?: Dimensions,
) {
  return assemble(declarationsOf(...specs), {
    binding: inputs.binding ?? controlsBinding(), obligations: inputs.obligations ?? controlsObligations(),
    profile: inputs.profile ?? profileV1(),
    ...(inputs.forms === undefined ? {} : { forms: inputs.forms }),
  }, dimensions);
}

export function applicabilityMobile(fixture_id = "faithful", state = "default") {
  return { fixture_id, state, viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER };
}

/** DSB-9200:C5 — control height ≥ the shared mobile touch-target role, on rendered bounds. */
export function controlHeightRule(overrides: Partial<ClaimSpec> = {}): ClaimSpec {
  return {
    rule_id: "control-height-min",
    source_obligation_id: "DSB-9200:C5",
    source_revision: SAMPLE_REV,
    operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 },
    applicability: applicabilityMobile(),
    subjects: [{ semantic_id: "control", cardinality: one }],
    expected: {
      measurement: "rect.height",
      unit: "css-px",
      tolerance: 0,
      min: { role_ref: "touch-target-min-mobile" },
    },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}

/** DSB-9200:C2 — control label typography reads computed style against the role. */
export function controlStyleRule(overrides: Partial<ClaimSpec> = {}): ClaimSpec {
  return {
    rule_id: "control-style",
    source_obligation_id: "DSB-9200:C2",
    source_revision: SAMPLE_REV,
    operator: { id: OperatorId.ComputedStyle, version: OperatorVersion.V1 },
    applicability: applicabilityMobile(),
    subjects: [{ semantic_id: "control", cardinality: one }],
    expected: { role_ref: "control-mono", tolerance: 0 },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}

/** DSB-9200:C18 — the answer is in the named answer region, visibly. */
export function answerTextRule(overrides: Partial<ClaimSpec> = {}): ClaimSpec {
  return {
    rule_id: "answer-region-text",
    source_obligation_id: "DSB-9200:C18",
    source_revision: SAMPLE_REV,
    operator: { id: OperatorId.NamedRegionText, version: OperatorVersion.V1 },
    applicability: applicabilityMobile(),
    subjects: [{ semantic_id: "answer", cardinality: one }],
    expected: { text: ANSWER_TEXT, normalize_whitespace: true },
    capability_required: ObservationCapability.VisibleText,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}

export const SEQUENCE_ROWS = ["sequence-row-0", "sequence-row-1", "sequence-row-2", "sequence-row-3"];

/** DSB-9200:C19 — sequence rows keep top/height across the default→advanced transition. */
export function rowsStableRule(overrides: Partial<ClaimSpec> = {}): ClaimSpec {
  return {
    rule_id: "rows-stable-across-advance",
    source_obligation_id: "DSB-9200:C19",
    source_revision: SAMPLE_REV,
    operator: { id: OperatorId.StableGeometry, version: OperatorVersion.V1 },
    applicability: {
      fixture_id: "stable",
      transition: { from: "default", action_id: "advance", to: "advanced" },
      viewport: ViewportClass.Mobile,
      consumer: CALIBRATION_CONSUMER,
    },
    subjects: SEQUENCE_ROWS.map((semantic_id) => ({ semantic_id, cardinality: one })),
    expected: {
      stable_fields: [RectField.Y, RectField.Height],
      unit: "css-px",
      tolerance: 0,
      coordinate_frame: CoordinateFrame.Viewport,
    },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}

export function controlsClaims(): ClaimSpec[] {
  return [controlHeightRule(), controlStyleRule(), answerTextRule(), rowsStableRule()];
}

// ------------------------------------------------------------------- binding

export const confirmDefault: Confirmation = { subject: "control", count: 1 };
export const confirmAdvanced: Confirmation = { subject: "body", attribute: "class", equals: "advanced" };

export function controlsBinding(overrides: Partial<Binding> = {}): Binding {
  return {
    schema_version: "1",
    binding_id: "calibration-controls-binding",
    contract_id: "calibration-controls",
    consumer_id: CALIBRATION_CONSUMER,
    subjects: [
      { semantic_id: "control", locator: 'button[data-subject="control"]', expected_cardinality: one },
      { semantic_id: "answer", locator: '[data-subject="answer"]', expected_cardinality: one },
      { semantic_id: "body", locator: "body", expected_cardinality: one },
      ...SEQUENCE_ROWS.map((id) => ({
        semantic_id: id,
        locator: `[data-subject="${id}"]`,
        expected_cardinality: one,
      })),
    ],
    states: [
      {
        state_id: "default",
        setup: [{ kind: SetupStepKind.Navigate, fixture_id: "faithful" }],
        readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 },
        confirmation: confirmDefault,
      },
      {
        state_id: "advanced",
        setup: [],
        readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 },
        confirmation: confirmAdvanced,
      },
    ],
    actions: [
      { action_id: "advance", action: { kind: ActionKind.Click, subject: "control" }, expected_after_state: "advanced" },
    ],
    native_control_inventory: { scope_locator: "main" },
    ...overrides,
  };
}

// --------------------------------------------------------------- obligations

export function obligation(
  source_obligation_id: string,
  verifier_kinds: VerifierKind[] = [VerifierKind.Measure],
  extra: Record<string, unknown> = {},
) {
  return {
    source_obligation_id,
    source_revision: SAMPLE_REV,
    complete_meaning: `${source_obligation_id} complete meaning (fixture-based operator evidence; not product conformance)`,
    applicability: { surface: "controls", state: "default", viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER },
    verifier_kinds,
    ...extra,
  };
}

/** The obligation list the controls contract addresses — one entry per distinct source id its rules cite. */
export function controlsObligations(): ObligationList {
  return obligationsFor([...new Set(controlsClaims().map(r => r.source_obligation_id))]);
}

export function obligationsFor(ids: string[]): ObligationList {
  return {
    schema_version: "1",
    ledger_ref: "sample-controls",
    obligations: ids.map((id) => obligation(id)) as ObligationList["obligations"],
  };
}

// ------------------------------------------------------------------ manifest

export function manifestRef(overrides: Partial<ManifestRef> = {}): ManifestRef {
  return {
    manifest_id: "m-" + "a".repeat(62),
    build_sha: "c94a82bf4c94a82bf4c94a82bf4c94a82bf4c94a",
    document_id: "DSB-9200",
    document_revision: SAMPLE_REV,
    fixture_id: "faithful",
    fixture_hash: "1d059d7f610d73dd09b646014eec088b68e8409922491e64e0499f8273edfd52",
    viewport: { w: 375, h: 812 },
    state: "default",
    capture_time: "2026-09-12T00:00:00.000Z",
    producer: { name: "caliper-dev", version: "0.1.0" },
    ...overrides,
  };
}

export function freshness(decision: FreshnessDecisionRecord["decision"], affected: string[], manifest_id = manifestRef().manifest_id): FreshnessDecisionRecord {
  return {
    manifest_id,
    decision,
    reason: "test-supplied SIS-1344 declared input",
    affected_obligation_ids: affected,
    decided_at: "2026-09-12T00:00:01.000Z",
  };
}

// ------------------------------------------------------------------ snapshot

export const ENVELOPE_V1: ObservationCapability[] = [
  ObservationCapability.Presence,
  ObservationCapability.LayoutBox,
  ObservationCapability.CssVisible,
  ObservationCapability.VisibleText,
  ObservationCapability.ClippingSimple,
  ObservationCapability.OcclusionSample,
];

export function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

export function style(overrides: Partial<ComputedStyle> = {}): ComputedStyle {
  return {
    font_size: "12px",
    line_height: "20px",
    font_weight: "400",
    text_transform: "none",
    letter_spacing: "normal",
    font_family: "Arial",
    font_style: "normal",
    color: "rgb(73, 52, 0)",
    background_color: "rgb(255, 248, 221)",
    border_top_width: "0px",
    border_top_style: "none",
    border_top_color: "rgb(73, 52, 0)",
    border_left_width: "0px",
    border_left_color: "rgb(73, 52, 0)",
    box_shadow: "none",
    display: "inline-block",
    visibility: "visible",
    row_gap: "0px",
    border_bottom_width: "0px",
    border_right_width: "0px",
    border_top_left_radius: "0px",
    outline_width: "0px",
    outline_style: "none",
    outline_color: "rgb(0, 0, 0)",
    opacity: "1",
    position: "static",
    border_width: "0px 0px 0px 0px",
    border_right_color: "rgb(73, 52, 0)",
    border_bottom_color: "rgb(73, 52, 0)",
    border_left_style: "none",
    border_radius: "0px 0px 0px 0px",
    text_decoration_line: "none",
    overflow_x: "visible",
    ...overrides,
  };
}

export function facts(overrides: Partial<Facts> = {}): Facts {
  return {
    present: overrides.present ?? true,
    has_layout_box: overrides.has_layout_box ?? true,
    css_visible: overrides.css_visible ?? true,
    clipped_by_ancestor: overrides.clipped_by_ancestor ?? false,
    occluded_sample: overrides.occluded_sample ?? false,
    transformed: overrides.transformed ?? false,
  };
}

/** Replay one projected element through the decoder, without the full fixture's visibility defaults. */
export function projectedVisibility(snap: Snapshot, id: string, fields: Partial<Pick<Facts, "css_visible" | "clipped_by_ancestor" | "occluded_sample">>, index = 0): Snapshot {
  const target = snap.subjects.find(s => s.semantic_id === id)?.elements[index];
  if (!target) throw Error(`missing fixture element ${id}[${index}]`);
  const { present, has_layout_box } = target.facts;
  const subjects = snap.subjects.map(s => ({
    ...s,
    elements: s.elements.map(el => el === target ? { ...el, facts: { projected: true, present, has_layout_box, ...fields } } : el),
  }));
  const decoded = decodeSnapshot({ ...snap, subjects });
  if (!decoded.ok) throw Error(decoded.error.message);
  return decoded.value;
}

export function element(overrides: Partial<ObservedElement> = {}): ObservedElement {
  return {
    rect: rect(16, 16, 64, 44),
    frame: CoordinateFrame.Viewport,
    computed_style: style(),
    text: { text_content: "Next" },
    facts: facts(),
    overflow_x_excess_px: 0,
    ...overrides,
  };
}

export function subject(semantic_id: string, elements: ObservedElement[]): ObservedSubject {
  return { semantic_id, resolved_count: elements.length, elements };
}

export function environment(overrides: Partial<Environment> = {}): Environment {
  return {
    browser_build: "145.0.7632.6",
    viewport: { w: 375, h: 812 },
    device_scale: 1,
    locale: "en-US",
    fonts_ready: true,
    font_identities: ["Arial", "Georgia"],
    asset_identities: [],
    scroll_positions: { x: 0, y: 0 },
    readiness_policy: { id: "fonts-raf2-stable:v1", timeout_ms: 5000 },
    timings: {},
    ...overrides,
  };
}

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    snapshot_id: "s-" + "b".repeat(62),
    manifest_ref: manifestRef(),
    collector_version: "1",
    capability_envelope_ref: "dv-envelope-1",
    capability_envelope: ENVELOPE_V1,
    environment: environment(),
    state_id: "default",
    subjects: [
      subject("control", [element()]),
      subject("answer", [
        element({
          rect: rect(16, 300, 343, 24),
          computed_style: style({ font_size: "19px", font_family: "Georgia", display: "block" }),
          text: { text_content: ANSWER_TEXT },
        }),
      ]),
      subject("body", [element({ rect: rect(0, 0, 375, 812), text: { text_content: "" } })]),
      ...SEQUENCE_ROWS.map((id, i) =>
        subject(id, [element({ rect: rect(16, 100 + i * 44, 343, 44), text: { text_content: `${i + 1}. row` } })]),
      ),
    ],
    unbound_native_controls: [],
    diagnostics: [],
    ...overrides,
  };
}

/** The `stable` transition: rows unchanged after `advance`. */
export function stableCapture(): TransitionCapture {
  const before = snapshot({ state_id: "default", manifest_ref: manifestRef({ fixture_id: "stable", state: "default" }) });
  const after = snapshot({
    snapshot_id: "s-" + "c".repeat(62),
    state_id: "advanced",
    manifest_ref: manifestRef({ fixture_id: "stable", state: "default" }),
  });
  return {
    action_id: "advance",
    before,
    after,
    after_confirmation: { confirmation: confirmAdvanced, observed: "advanced" },
  };
}

/** The `shifting` transition: sequence-row-1 grows 44 → 64 and pushes rows 2–3 down. */
export function shiftingCapture(): TransitionCapture {
  const cap = stableCapture();
  const shifted = cap.after.subjects.map((s) => {
    const i = SEQUENCE_ROWS.indexOf(s.semantic_id);
    if (i < 1) return s;
    const el = s.elements[0]!;
    const y = i === 1 ? el.rect.y : el.rect.y + 20;
    const height = i === 1 ? 64 : el.rect.height;
    return subject(s.semantic_id, [element({ ...el, rect: rect(el.rect.x, y, el.rect.width, height) })]);
  });
  return { ...cap, after: { ...cap.after, subjects: shifted } };
}

export const CURRENT = EvidenceState.Current;

// -------------------------------------------------------------- resolved rule

import type { ResolvedRule } from "./profile/profile-resolve";

/** A rule whose expected values are already literals (operator tests bypass the profile). */
export function resolved(rule: ClaimSpec, profile_version = "1"): ResolvedRule {
  return { ...rule, profile_version, resolved_roles: [] };
}

// ---------------------------------------------------------------- utilities

/** Drop one key — used to build "field missing" negative inputs without unused-var noise. */
export function without<T extends object, K extends keyof T>(o: T, key: K): Omit<T, K> {
  const copy: Partial<T> = { ...o };
  delete copy[key];
  return copy as Omit<T, K>;
}

// ======================================================= SIS-1341 outcome matrix
//
// NOTE test_writer (SIS-1341 / CRPS-0409) — builders for the outcome-matrix suites. The closed
// sets below are the enum VALUES the plan fixes (KTD1/KTD2/KTD4: `OutcomeClass`, `FaultKind`,
// `FaultMechanism`, `EvidenceClass`, `SupportingFamily`, `DeliveryEvent`, `SetupStepKind.Fault`).
// They are written as string literals cast through `unknown` on purpose: this module is imported
// by EVERY core test file, and a runtime import of a not-yet-exported enum member fails the whole
// suite at link time ("Export named … not found"), not just the red SIS-1341 files. The tests that
// assert on the enums import them at runtime and are red until U1 lands; the builders stay
// link-clean. Once the enums exist these literals ARE the enum members (string enums compare by
// value), so nothing here needs to change for the suite to go green.
import type { DeliveryEvent, EvidenceClass, FaultKind, FaultMechanism, OutcomeClass, SupportingFamily } from "./enums";
import type { ServedAssetRecord } from "./schema/snapshot-schema";
import type { TriggerRecord } from "./evaluate/evaluate";

const enumValue = <E>(value: string): E => value as unknown as E;

export const OUTCOME_CLASS = {
  healthy: enumValue<OutcomeClass>("healthy"),
  inducedFault: enumValue<OutcomeClass>("induced-fault"),
  invalidInput: enumValue<OutcomeClass>("invalid-input"),
};
export const FAULT_KIND = {
  layoutRejection: enumValue<FaultKind>("layout-rejection"),
  layoutTimeout: enumValue<FaultKind>("layout-timeout"),
};
export const FAULT_MECHANISM = {
  routeFulfillStub: enumValue<FaultMechanism>("route-fulfill-stub"),
  routeAbort: enumValue<FaultMechanism>("route-abort"),
};
export const SUPPORTING_FAMILIES: SupportingFamily[] = ["injected-result", "fake-worker", "source-compile", "build-completion", "asset-url-assertion"].map((f) => enumValue<SupportingFamily>(f));
const DELIVERY_RESPONSE = enumValue<DeliveryEvent>("response");
const FAULT_STEP_KIND = enumValue<SetupStepKind.Fault>("fault");
export const EVIDENCE_CLASS = { closing: enumValue<EvidenceClass>("closing"), supporting: enumValue<EvidenceClass>("supporting") };

/** The product promise ids the outcome rows CITE (spec §10 "Cited, not obligations"; KTD3). */
export const WORKER_REV = "worker-v1";
export const D2_HEALTHY_ID = "WORKER:T5";
export const D2_FAULT_ID = "WORKER:T6";
export const D2_TIMEOUT_ID = "WORKER:S7";
export const D2_INVALID_ID = "WORKER:AC7";

export const WORKER_OUTCOMES_CONSUMER = "worker-outcomes";
export const WORKER_OUTCOMES_SURFACE = "diagram-block";
export const WORKER_ASSET_ID = "layout-worker";
export const WORKER_URL_PATTERN = "**/layout-worker.js";
export const INDUCED_MESSAGE = "induced layout rejection";
export const LAYOUT_TIMEOUT_MESSAGE = "layout timeout";
/** A sha256-shaped placeholder standing in for the served Worker script's hash in the pure suites. */
export const WORKER_SHA_TEST = "d2".repeat(32);
export const INVALID_FIXTURE_HASH_TEST = "1e".repeat(32);

export const WORKER_OUTCOMES_STATES = {
  healthy: "healthy",
  rejection: "induced-layout-rejection",
  timeout: "induced-layout-timeout",
  invalid: "invalid-source",
};
export const WORKER_OUTCOMES_FIXTURES = {
  faithful: "worker-outcomes-faithful",
  invalidSource: "worker-outcomes-invalid-source",
  brokenErrorFace: "worker-outcomes-broken-error-face",
  missingAsset: "worker-outcomes-missing-asset",
  fakeWorker: "worker-outcomes-fake-worker",
  unlabeledNodes: "worker-outcomes-unlabeled-nodes",
  disconnectedEdges: "worker-outcomes-disconnected-edges",
  stubEdges: "worker-outcomes-stub-edges",
};

/** The authored D2 source (spec §2.2): three nodes, six directed edges, direction right. */
export const D2_NODES = ["browser", "backend", "sync"];
/** The authored node labels (`browser: Browser` …) — what a reader sees, which `data-id` alone never establishes (SIS-1367 #8). */
export const D2_NODE_LABELS: Readonly<Record<string, string>> = { browser: "Browser", backend: "Backend", sync: "Sync service" };
/** Each authored edge's endpoints, by node id, in D2_EDGES order. */
export const D2_EDGE_ENDPOINTS: readonly (readonly [string, string])[] = [["browser", "backend"], ["backend", "browser"], ["browser", "backend"], ["backend", "browser"], ["browser", "sync"], ["sync", "backend"]];
export const D2_EDGES = ["browser -> backend", "backend -> browser", "browser -> backend#2", "backend -> browser#2", "browser -> sync", "sync -> backend"];
export const D2_EDGE_SUBJECTS = ["edge-browser-backend", "edge-backend-browser", "edge-browser-backend-2", "edge-backend-browser-2", "edge-browser-sync", "edge-sync-backend"];
export const D2_SOURCE_LINES = [
  "direction: right",
  "browser -> backend: search",
  'backend -> browser: "matching items"',
  "browser -> backend: selection",
  'backend -> browser: "updated basket"',
  "browser -> sync: changes",
  "sync -> backend: refresh",
];
export const D2_SOURCE = D2_SOURCE_LINES.join("\n");

// ---------------------------------------------------------- fault trigger

export function faultTrigger(overrides: Partial<NonNullable<Binding["fault_triggers"]>[number]> = {}) {
  return {
    trigger_id: "reject",
    fault_kind: FAULT_KIND.layoutRejection,
    mechanism: FAULT_MECHANISM.routeFulfillStub,
    url_pattern: WORKER_URL_PATTERN,
    message: INDUCED_MESSAGE,
    ...overrides,
  };
}

export function stallTrigger() {
  return faultTrigger({ trigger_id: "stall", fault_kind: FAULT_KIND.layoutTimeout, mechanism: FAULT_MECHANISM.routeAbort, message: undefined });
}

// ---------------------------------------------------------- trigger record

export function triggerRecord(overrides: Partial<TriggerRecord> = {}): TriggerRecord {
  return {
    state_id: WORKER_OUTCOMES_STATES.rejection,
    trigger_id: "reject",
    fault_kind: FAULT_KIND.layoutRejection,
    mechanism: FAULT_MECHANISM.routeFulfillStub,
    applied: true,
    observation: "route invoked 1×; response sha256 matches the generated stub",
    route_invocations: 1,
    ...overrides,
  };
}

// ---------------------------------------------------------- served asset

export function servedAsset(overrides: Partial<ServedAssetRecord> = {}): ServedAssetRecord {
  return {
    asset_id: WORKER_ASSET_ID,
    url: "http://127.0.0.1:4321/layout-worker.js",
    delivery: DELIVERY_RESPONSE,
    status: 200,
    sha256: WORKER_SHA_TEST,
    size: 1024,
    worker_started: true,
    ...overrides,
  };
}

// --------------------------------------------------------- outcome entries

type OutcomeBlock = NonNullable<Obligation["outcome"]>;
type ObligationOverrides = Partial<Omit<Obligation, "outcome">> & { readonly outcome?: Partial<OutcomeBlock> };

const FACES = { rendered: "rendered-face", error: "error-face", diagnostic: "error-p" };

function outcomeEntry(id: string, state: string, outcome: OutcomeBlock, overrides: ObligationOverrides = {}): Obligation {
  const { outcome: outcomeOverrides, ...rest } = overrides;
  return {
    source_obligation_id: id,
    source_revision: WORKER_REV,
    complete_meaning: `${id} — cited product promise classified by the outcome matrix (SIS-1341; not product acceptance)`,
    applicability: { surface: WORKER_OUTCOMES_SURFACE, state, viewport: ViewportClass.Mobile, consumer: WORKER_OUTCOMES_CONSUMER },
    verifier_kinds: [VerifierKind.Measure],
    metadata_origin: "sample outcomes specified before the run",
    outcome: { ...outcome, ...(outcomeOverrides ?? {}) },
    ...rest,
  };
}

/**
 * One matrix entry per class. `healthy` declares its closing asset and the five supporting
 * families; `induced-fault` names its trigger and healthy control; `invalid-input` names the
 * invalid fixture identity. `faces` are the binding semantic ids the classifier keys on (KTD1).
 */
export function outcomeObligation(kind: "healthy" | "induced-fault" | "induced-timeout" | "invalid-input", overrides: ObligationOverrides = {}, ids: { worker_sha256?: string; invalid_fixture_hash?: string } = {}): Obligation {
  const worker = ids.worker_sha256 ?? WORKER_SHA_TEST;
  switch (kind) {
    case "healthy":
      return outcomeEntry(
        D2_HEALTHY_ID,
        WORKER_OUTCOMES_STATES.healthy,
        {
          outcome_class: OUTCOME_CLASS.healthy,
          expected_outcome: { state: WORKER_OUTCOMES_STATES.healthy, faces: FACES },
          closing_asset: { asset_id: WORKER_ASSET_ID, expected_sha256: worker },
          supporting_evidence: SUPPORTING_FAMILIES.map((family) => ({ family, ref: `supporting:${family}` })),
        },
        overrides,
      );
    case "induced-fault":
      return outcomeEntry(
        D2_FAULT_ID,
        WORKER_OUTCOMES_STATES.rejection,
        {
          outcome_class: OUTCOME_CLASS.inducedFault,
          expected_outcome: { state: WORKER_OUTCOMES_STATES.rejection, faces: FACES },
          fault_trigger_ref: "reject",
          healthy_control_ref: D2_HEALTHY_ID,
        },
        overrides,
      );
    case "induced-timeout":
      return outcomeEntry(
        D2_TIMEOUT_ID,
        WORKER_OUTCOMES_STATES.timeout,
        {
          outcome_class: OUTCOME_CLASS.inducedFault,
          expected_outcome: { state: WORKER_OUTCOMES_STATES.timeout, faces: FACES },
          fault_trigger_ref: "stall",
          healthy_control_ref: D2_HEALTHY_ID,
        },
        overrides,
      );
    case "invalid-input":
      return outcomeEntry(
        D2_INVALID_ID,
        WORKER_OUTCOMES_STATES.invalid,
        {
          outcome_class: OUTCOME_CLASS.invalidInput,
          expected_outcome: { state: WORKER_OUTCOMES_STATES.invalid, absent: ["diagram-face", "error-face"] },
          invalid_fixture_ref: { fixture_id: WORKER_OUTCOMES_FIXTURES.invalidSource, fixture_hash: ids.invalid_fixture_hash ?? INVALID_FIXTURE_HASH_TEST },
        },
        overrides,
      );
  }
}

/** The four-entry outcome matrix of the worker-outcomes fixture family (KTD8): T5, T6, S7, AC7. */
export function workerOutcomesObligations(ids: { worker_sha256?: string; invalid_fixture_hash?: string } = {}, entries?: Obligation[]): ObligationList {
  return {
    schema_version: "1",
    ledger_ref: "sample-worker",
    obligations: entries ?? [outcomeObligation("healthy", {}, ids), outcomeObligation("induced-fault", {}, ids), outcomeObligation("induced-timeout", {}, ids), outcomeObligation("invalid-input", {}, ids)],
  };
}

// ------------------------------------------------------------------ binding

const BLOCK = 'section[data-component-block-id="component-fixture-0"]';
const FIGURE = `${BLOCK} figure[data-diagram-face="rendered"]`;
const ERROR = `${BLOCK} div[data-diagram-face="error"]`;

export function workerOutcomesSubjects(): Binding["subjects"] {
  return [
    { semantic_id: "block-host", locator: BLOCK, expected_cardinality: one },
    { semantic_id: "rendered-face", locator: FIGURE, expected_cardinality: one },
    { semantic_id: "error-face", locator: ERROR, expected_cardinality: one },
    { semantic_id: "error-pre", locator: `${ERROR} > pre`, expected_cardinality: one },
    { semantic_id: "error-p", locator: `${ERROR} > p`, expected_cardinality: one },
    { semantic_id: "nodes", locator: `${FIGURE} svg > g[data-id] > rect`, expected_cardinality: exactly(3) },
    { semantic_id: "edges", locator: `${FIGURE} svg > g[data-id] > path`, expected_cardinality: exactly(6) },
    ...D2_NODES.map((n) => ({ semantic_id: `node-${n}`, locator: `${FIGURE} svg > g[data-id="${n}"] > rect`, expected_cardinality: one })),
    ...D2_NODES.map((n) => ({ semantic_id: `node-${n}-label`, locator: `${FIGURE} svg > g[data-id="${n}"] > text`, expected_cardinality: one })),
    ...D2_EDGES.map((e, i) => ({ semantic_id: D2_EDGE_SUBJECTS[i]!, locator: `${FIGURE} svg > g[data-id="${e}"] > path`, expected_cardinality: one })),
    { semantic_id: "diagram-face", locator: "[data-diagram-face]", expected_cardinality: atLeastOne },
    { semantic_id: "lint-marker", locator: ".cm-content .cm-lintRange-error", expected_cardinality: atLeastOne },
    { semantic_id: "editor", locator: ".cm-content", expected_cardinality: one },
  ];
}

const WORKER_READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };
export const confirmRendered: Confirmation = { subject: "block-host", attribute: "data-diagram-face", equals: "rendered" };
export const confirmErrorFace: Confirmation = { subject: "block-host", attribute: "data-diagram-face", equals: "error" };
export const confirmLint: Confirmation = { subject: "lint-marker", count: 1 };

export const faultStep = (trigger_id: string): SetupStep => ({ kind: FAULT_STEP_KIND, trigger_id });

export function workerOutcomesStates(): Binding["states"] {
  return [
    { state_id: WORKER_OUTCOMES_STATES.healthy, setup: [{ kind: SetupStepKind.Navigate, fixture_id: WORKER_OUTCOMES_FIXTURES.faithful }], readiness: WORKER_READINESS, confirmation: confirmRendered },
    { state_id: WORKER_OUTCOMES_STATES.rejection, setup: [{ kind: SetupStepKind.Navigate, fixture_id: WORKER_OUTCOMES_FIXTURES.faithful }, faultStep("reject")], readiness: WORKER_READINESS, confirmation: confirmErrorFace },
    { state_id: WORKER_OUTCOMES_STATES.timeout, setup: [{ kind: SetupStepKind.Navigate, fixture_id: WORKER_OUTCOMES_FIXTURES.faithful }, faultStep("stall")], readiness: WORKER_READINESS, confirmation: confirmErrorFace },
    { state_id: WORKER_OUTCOMES_STATES.invalid, setup: [{ kind: SetupStepKind.Navigate, fixture_id: WORKER_OUTCOMES_FIXTURES.invalidSource }], readiness: WORKER_READINESS, confirmation: confirmLint },
  ];
}

export function workerOutcomesBinding(overrides: Partial<Binding> = {}): Binding {
  return {
    schema_version: "1",
    binding_id: "worker-outcomes-binding",
    contract_id: "worker-outcomes",
    consumer_id: WORKER_OUTCOMES_CONSUMER,
    subjects: workerOutcomesSubjects(),
    states: workerOutcomesStates(),
    actions: [],
    native_control_inventory: { scope_locator: BLOCK },
    observed_assets: [{ asset_id: WORKER_ASSET_ID, url_pattern: WORKER_URL_PATTERN }],
    fault_triggers: [faultTrigger(), stallTrigger()],
    ...overrides,
  };
}

// ----------------------------------------------------------------- contract

const workerApplicability = (state: string, fixture_id = WORKER_OUTCOMES_FIXTURES.faithful) => ({ fixture_id, state, viewport: ViewportClass.Mobile, consumer: WORKER_OUTCOMES_CONSUMER });

function countRule(rule_id: string, source_obligation_id: string, state: string, semantic_id: string, cardinality: Cardinality, range: { min?: number; max?: number }, fixture_id?: string): ClaimSpec {
  return {
    rule_id,
    source_obligation_id,
    source_revision: WORKER_REV,
    operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 },
    applicability: workerApplicability(state, fixture_id),
    subjects: [{ semantic_id, cardinality }],
    expected: { measurement: "resolved_count", unit: "count", tolerance: 0, ...range },
    capability_required: ObservationCapability.Presence,
    verifier_kind: VerifierKind.Measure,
  };
}

function textRule(rule_id: string, source_obligation_id: string, state: string, semantic_id: string, text: string): ClaimSpec {
  return {
    rule_id,
    source_obligation_id,
    source_revision: WORKER_REV,
    operator: { id: OperatorId.NamedRegionText, version: OperatorVersion.V1 },
    applicability: workerApplicability(state),
    subjects: [{ semantic_id, cardinality: one }],
    expected: { text, normalize_whitespace: true },
    capability_required: ObservationCapability.CssVisible,
    verifier_kind: VerifierKind.Measure,
  };
}

/** SIS-1367 #8 — an edge's drawn path must reach both of its endpoint nodes; `data-id` names them, geometry proves them. */
function connectsRule(rule_id: string, source_obligation_id: string, state: string, edge: string, from: string, to: string): ClaimSpec {
  return {
    rule_id,
    source_obligation_id,
    source_revision: WORKER_REV,
    operator: { id: OperatorId.SpatialRelation, version: OperatorVersion.V1 },
    applicability: workerApplicability(state),
    subjects: [{ semantic_id: edge, cardinality: one }, { semantic_id: from, cardinality: one }, { semantic_id: to, cardinality: one }],
    expected: { relation: { kind: "connects", edge, from, to }, unit: "css-px", tolerance: 4, coordinate_frame: CoordinateFrame.Viewport },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
  };
}

/**
 * T5 @ healthy: the authored relationships (R18) + the error face declared ABSENT (the only path by which
 * presence fails, F2) + (SIS-1367 #8) every node's LABEL text and every edge path CONNECTING its endpoints —
 * counts and ids alone let a figure with no labels, or six identical stray segments, pass as faithful.
 */
export function healthyRules(): ClaimSpec[] {
  const s = WORKER_OUTCOMES_STATES.healthy;
  return [
    countRule("t5-rendered-face", D2_HEALTHY_ID, s, "rendered-face", one, { min: 1, max: 1 }),
    countRule("t5-error-face-absent", D2_HEALTHY_ID, s, "error-face", absent, { max: 0 }),
    countRule("t5-nodes-3", D2_HEALTHY_ID, s, "nodes", exactly(3), { min: 3, max: 3 }),
    countRule("t5-edges-6", D2_HEALTHY_ID, s, "edges", exactly(6), { min: 6, max: 6 }),
    ...D2_NODES.map((n) => countRule(`t5-node-${n}`, D2_HEALTHY_ID, s, `node-${n}`, one, { min: 1, max: 1 })),
    ...D2_NODES.map((n) => textRule(`t5-node-${n}-label`, D2_HEALTHY_ID, s, `node-${n}-label`, D2_NODE_LABELS[n]!)),
    ...D2_EDGE_SUBJECTS.map((e) => countRule(`t5-${e}`, D2_HEALTHY_ID, s, e, one, { min: 1, max: 1 })),
    ...D2_EDGE_SUBJECTS.map((e, i) => connectsRule(`t5-${e}-connects`, D2_HEALTHY_ID, s, e, `node-${D2_EDGE_ENDPOINTS[i]![0]}`, `node-${D2_EDGE_ENDPOINTS[i]![1]}`)),
  ];
}

/** T6 @ induced-layout-rejection: error face present, rendered face ABSENT, diagnostic = the declared message, source retained. */
export function faultRules(id = D2_FAULT_ID, state = WORKER_OUTCOMES_STATES.rejection, diagnostic = INDUCED_MESSAGE): ClaimSpec[] {
  return [
    countRule(`${state}-error-face`, id, state, "error-face", one, { min: 1, max: 1 }),
    countRule(`${state}-rendered-face-absent`, id, state, "rendered-face", absent, { max: 0 }),
    textRule(`${state}-error-p`, id, state, "error-p", diagnostic),
    textRule(`${state}-error-pre`, id, state, "error-pre", D2_SOURCE),
  ];
}

/** AC7 @ invalid-source: raw editable text stays, lint marker present, the diagram widget (any face) and the error face declared ABSENT. */
export function invalidRules(): ClaimSpec[] {
  const s = WORKER_OUTCOMES_STATES.invalid;
  const f = WORKER_OUTCOMES_FIXTURES.invalidSource;
  return [
    countRule("ac7-diagram-face-absent", D2_INVALID_ID, s, "diagram-face", absent, { max: 0 }, f),
    countRule("ac7-error-face-absent", D2_INVALID_ID, s, "error-face", absent, { max: 0 }, f),
    countRule("ac7-lint-marker", D2_INVALID_ID, s, "lint-marker", atLeastOne, { min: 1 }, f),
    countRule("ac7-editor", D2_INVALID_ID, s, "editor", one, { min: 1, max: 1 }, f),
  ];
}

export function workerOutcomesClaims(): ClaimSpec[] {
  return [...healthyRules(), ...faultRules(), ...faultRules(D2_TIMEOUT_ID, WORKER_OUTCOMES_STATES.timeout, LAYOUT_TIMEOUT_MESSAGE), ...invalidRules()];
}

// ---------------------------------------------------------------- snapshots

type WorkerFace = "rendered" | "error" | "invalid";

const blank = (semantic_id: string) => subject(semantic_id, []);
const present = (semantic_id: string, text = "", n = 1) => subject(semantic_id, Array.from({ length: n }, (_, i) => element({ rect: rect(16, 100 + i * 40, 120, 32), text: { text_content: text } })));

/** Observed subjects for one face of the diagram block (the DOM the fixture family and the product share, F9). */
export function workerOutcomesSubjectsObserved(face: WorkerFace, opts: { diagnostic?: string; source?: string } = {}): ObservedSubject[] {
  const diagnostic = opts.diagnostic ?? INDUCED_MESSAGE;
  const source = opts.source ?? D2_SOURCE;
  if (face === "invalid") {
    return [blank("block-host"), blank("rendered-face"), blank("error-face"), blank("error-pre"), blank("error-p"), blank("nodes"), blank("edges"), ...D2_NODES.map((n) => blank(`node-${n}`)), ...D2_NODES.map((n) => blank(`node-${n}-label`)), ...D2_EDGE_SUBJECTS.map(blank), blank("diagram-face"), present("lint-marker"), present("editor", source)];
  }
  const rendered = face === "rendered";
  return [
    present("block-host"),
    rendered ? present("rendered-face") : blank("rendered-face"),
    rendered ? blank("error-face") : present("error-face"),
    rendered ? blank("error-pre") : present("error-pre", source),
    rendered ? blank("error-p") : present("error-p", diagnostic),
    rendered ? present("nodes", "", 3) : blank("nodes"),
    rendered ? present("edges", "", 6) : blank("edges"),
    ...D2_NODES.map((n) => (rendered ? present(`node-${n}`, n) : blank(`node-${n}`))),
    ...D2_NODES.map((n) => (rendered ? present(`node-${n}-label`, D2_NODE_LABELS[n]!) : blank(`node-${n}-label`))),
    // An edge is one continuous SVG path (the collector records its subpath count; `connects` requires 1).
    ...D2_EDGE_SUBJECTS.map((e) => (rendered ? subject(e, [element({ rect: rect(16, 100, 120, 32), text: { text_content: "" }, svg_subpaths: 1 })]) : blank(e))),
    present("diagram-face", "", 2),
    blank("lint-marker"),
    blank("editor"),
  ];
}

export type WorkerSnapshotOptions = {
  readonly face?: WorkerFace;
  readonly diagnostic?: string;
  readonly source?: string;
  readonly served_assets?: ServedAssetRecord[] | undefined;
  readonly snapshot_id?: string;
  readonly build_sha?: string;
};

/** A snapshot of the worker-outcomes surface under one binding state. The face defaults to what the state promises. */
export function workerOutcomesSnapshot(state_id: string, opts: WorkerSnapshotOptions = {}): Snapshot {
  const face: WorkerFace = opts.face ?? (state_id === WORKER_OUTCOMES_STATES.healthy ? "rendered" : state_id === WORKER_OUTCOMES_STATES.invalid ? "invalid" : "error");
  const fixture_id = state_id === WORKER_OUTCOMES_STATES.invalid ? WORKER_OUTCOMES_FIXTURES.invalidSource : WORKER_OUTCOMES_FIXTURES.faithful;
  const fixture_hash = state_id === WORKER_OUTCOMES_STATES.invalid ? INVALID_FIXTURE_HASH_TEST : manifestRef().fixture_hash;
  const served = "served_assets" in opts ? opts.served_assets : face === "invalid" ? [] : [servedAsset()];
  const env = environment(served === undefined ? {} : { served_assets: served });
  const diagnostic = opts.diagnostic ?? (state_id === WORKER_OUTCOMES_STATES.timeout ? LAYOUT_TIMEOUT_MESSAGE : INDUCED_MESSAGE);
  return snapshot({
    snapshot_id: opts.snapshot_id ?? "s-" + state_id.replace(/[^a-z]/g, "").padEnd(62, "d").slice(0, 62),
    manifest_ref: manifestRef({ fixture_id, fixture_hash, state: state_id, ...(opts.build_sha === undefined ? {} : { build_sha: opts.build_sha }) }),
    environment: env,
    state_id,
    subjects: workerOutcomesSubjectsObserved(face, { diagnostic, ...(opts.source === undefined ? {} : { source: opts.source }) }),
  });
}

// ======================================================= SIS-1769 module-script outcome family
//
// NOTE test_writer (SIS-1769 / MODULE) — builders for the module-script suites (ADR-0094:D9–D19).
// The family mirrors the worker-outcomes semantic DOM so one contract shape binds both (plan KTD12),
// and these builders are the single place the tests' assumptions about the NEW fixture family live.
// The fixture pages (fixtures/module-script-outcomes.ts, U1) must render exactly this:
//
//   section[data-component-block-id="component-fixture-0"]   ← `block-host`; `data-diagram-face` is
//       "rendered" or "error" once settled (as the worker family), and the host carries the inline
//       custom properties of MODULE_FIGURE_TOKENS (`--dv-accent`, `--dv-ink`, `--dv-surface`).
//     figure[data-diagram-face="rendered"]                    ← `rendered-face`, the figure subject (faces.rendered)
//       > svg  (non-zero width and height)                    ← `figure-svg`
//         [data-mark="accent"]   an SVG geometry element filled with var(--dv-accent)
//         [data-mark="gradient"] an SVG geometry element filled `url(#…) var(--dv-accent)` (paint server + fallback)
//         [data-mark="dashed"]   stroke var(--dv-ink), stroke-width 2px, a positive stroke-dasharray
//         [data-mark="solid"]    stroke var(--dv-ink), stroke-width 1px, stroke-dasharray none
//     div[data-diagram-face="error"] > p                       ← `error-face` / `error-p` (the thrown message)
//
// The empty-figure page shows the rendered face with a sized `svg` holding no mark; the stub and
// fetched-bytes pages draw a canned figure of their own (at least one drawn mark inside figure > svg)
// so that they stay open for the hash / resource-type reason, never for the drawn-mark reason.
// New enum members and fields are reached by string value cast through `unknown` (the SIS-1341
// convention above): this module is imported by every core test file, and a runtime import of a
// not-yet-exported member would fail every suite at link time, not only the red SIS-1769 ones.
import type { AssetBoundary } from "./enums";
import type { ObservedAsset } from "./schema/binding-schema";

export const ASSET_BOUNDARY = {
  worker: enumValue<AssetBoundary>("worker"),
  moduleScript: enumValue<AssetBoundary>("module-script"),
};

export const MODULE_REV = "module-v1";
/** The healthy matrix entry the module-script family closes (or holds open) — a cited fixture promise, not a product row. */
export const MODULE_HEALTHY_ID = "MODULE:MS-HEALTHY";
/** Ordinary (non-outcome) rows on the faithful page: paint and set custom properties pass. */
export const MODULE_PAINT_ID = "MODULE:MS-PAINT";
/** An unset custom property fails as missing (ADR-0094:D18 / D19). */
export const MODULE_UNSET_ID = "MODULE:MS-UNSET";
/** A paint-server fill with a fallback is capability-unsupported, never its fallback (ADR-0094:D16 / D19). */
export const MODULE_PAINT_SERVER_ID = "MODULE:MS-PAINT-SERVER";
/** A malformed custom_property map terminates only its own row as contract-invalid (plan KTD6). */
export const MODULE_MALFORMED_ID = "MODULE:MS-MALFORMED";

export const MODULE_SCRIPT_CONSUMER = "module-script-outcomes";
export const MODULE_SCRIPT_SURFACE = "figure-block";
export const MODULE_ASSET_ID = "figure-module";
export const MODULE_URL_PATTERN = "**/figure-module.js";
/** A sha256-shaped placeholder standing in for the served figure module's hash in the pure suites. */
export const MODULE_SHA_TEST = "3d".repeat(32);
export const MODULE_SCRIPT_STATES = { healthy: "healthy" };
export const MODULE_SCRIPT_FIXTURES = {
  faithful: "module-script-faithful",
  emptyFigure: "module-script-empty-figure",
  stubOtherHash: "module-script-stub-other-hash",
  stubErrorFace: "module-script-stub-error-face",
  fetchedBytes: "module-script-fetched-bytes",
  /** ADR-0094:D22 — the genuine module preloaded (`<link rel="modulepreload">`), never imported, beside a canned figure. */
  preloadOnly: "module-script-preload-only",
  /** ADR-0094:D21 — the module is imported only by a click: a transition action is what evaluates it. */
  onClick: "module-script-on-click",
};
/** The custom properties the faithful page sets on its block host, and the paint its marks resolve to. */
export const MODULE_FIGURE_TOKENS = { "--dv-accent": "#356233", "--dv-ink": "#402900", "--dv-surface": "#fff8dd" } as const;

const MS_BLOCK = 'section[data-component-block-id="component-fixture-0"]';
const MS_FIGURE = `${MS_BLOCK} figure[data-diagram-face="rendered"]`;
const MS_ERROR = `${MS_BLOCK} div[data-diagram-face="error"]`;
export const MODULE_MARKS = ["accent", "gradient", "dashed", "solid"] as const;

export function moduleScriptSubjects(): Binding["subjects"] {
  return [
    { semantic_id: "block-host", locator: MS_BLOCK, expected_cardinality: one },
    { semantic_id: "rendered-face", locator: MS_FIGURE, expected_cardinality: one },
    { semantic_id: "error-face", locator: MS_ERROR, expected_cardinality: one },
    { semantic_id: "error-p", locator: `${MS_ERROR} > p`, expected_cardinality: one },
    { semantic_id: "figure-svg", locator: `${MS_FIGURE} > svg`, expected_cardinality: one },
    ...MODULE_MARKS.map((m) => ({ semantic_id: `mark-${m}`, locator: `${MS_FIGURE} svg [data-mark="${m}"]`, expected_cardinality: one })),
  ];
}

/** The binding's observed module asset, declaring `boundary` (module-script unless another is named). */
export function moduleObservedAsset(boundary: AssetBoundary = ASSET_BOUNDARY.moduleScript): ObservedAsset {
  return { asset_id: MODULE_ASSET_ID, url_pattern: MODULE_URL_PATTERN, boundary } as ObservedAsset;
}

/**
 * The same asset with NO `boundary` key — a Worker asset by omission (ADR-0094:D9).
 * NOTE a separate builder, not `moduleObservedAsset(undefined)`: an explicit `undefined` argument
 * takes the default parameter, so that call silently built a module-script asset.
 */
export function moduleObservedAssetWithoutBoundary(): ObservedAsset {
  return { asset_id: MODULE_ASSET_ID, url_pattern: MODULE_URL_PATTERN };
}

export function moduleScriptBinding(overrides: Partial<Binding> = {}): Binding {
  return {
    schema_version: "1",
    binding_id: "module-script-outcomes-binding",
    contract_id: "module-script-outcomes",
    consumer_id: MODULE_SCRIPT_CONSUMER,
    subjects: moduleScriptSubjects(),
    states: [
      {
        state_id: MODULE_SCRIPT_STATES.healthy,
        setup: [{ kind: SetupStepKind.Navigate, fixture_id: MODULE_SCRIPT_FIXTURES.faithful }],
        readiness: WORKER_READINESS,
        confirmation: confirmRendered,
      },
    ],
    actions: [],
    native_control_inventory: { scope_locator: MS_BLOCK },
    observed_assets: [moduleObservedAsset()],
    ...overrides,
  };
}

const moduleApplicability = (state = MODULE_SCRIPT_STATES.healthy) => ({ fixture_id: MODULE_SCRIPT_FIXTURES.faithful, state, viewport: ViewportClass.Mobile, consumer: MODULE_SCRIPT_CONSUMER });

function moduleCountRule(rule_id: string, semantic_id: string, cardinality: Cardinality, range: { min?: number; max?: number }): ClaimSpec {
  return {
    rule_id,
    source_obligation_id: MODULE_HEALTHY_ID,
    source_revision: MODULE_REV,
    operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 },
    applicability: moduleApplicability(),
    subjects: [{ semantic_id, cardinality }],
    expected: { measurement: "resolved_count", unit: "count", tolerance: 0, ...range },
    capability_required: ObservationCapability.Presence,
    verifier_kind: VerifierKind.Measure,
  };
}

/** A computed-style rule on one module-family subject. `value` is the literal expectation bag (no role_ref). */
export function moduleStyleRule(rule_id: string, source_obligation_id: string, semantic_id: string, value: unknown, cardinality: Cardinality = one): ClaimSpec {
  return {
    rule_id,
    source_obligation_id,
    source_revision: MODULE_REV,
    operator: { id: OperatorId.ComputedStyle, version: OperatorVersion.V1 },
    applicability: moduleApplicability(),
    subjects: [{ semantic_id, cardinality }],
    expected: { value, tolerance: 0 } as ClaimSpec["expected"],
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
  };
}

/**
 * MS-HEALTHY @ healthy: the figure is present (the ONE rule that lists `rendered-face`, ADR-0094:D10 (b)),
 * the error face absent, and the figure holds its svg. None of them counts marks: the drawn-mark fact,
 * not a rule, is what establishes that the module drew — so the empty-figure control passes every rule
 * and reaches the closing check, where it must stay open for the drawn-mark reason.
 */
export function moduleHealthyRules(): ClaimSpec[] {
  return [
    moduleCountRule("ms-rendered-face", "rendered-face", one, { min: 1, max: 1 }),
    moduleCountRule("ms-error-face-absent", "error-face", absent, { max: 0 }),
    moduleCountRule("ms-figure-svg", "figure-svg", one, { min: 1, max: 1 }),
  ];
}

/** MS-PAINT / MS-UNSET / MS-PAINT-SERVER / MS-MALFORMED on the faithful page (ordinary rows; never on the healthy entry, plan U7 pitfall). */
export function modulePaintRules(): ClaimSpec[] {
  return [
    moduleStyleRule("ms-tokens", MODULE_PAINT_ID, "block-host", { custom_property: { "--dv-accent": "#356233", "--dv-surface": ["#ffffff", "rgb(255, 248, 221)"] } }),
    moduleStyleRule("ms-accent-fill", MODULE_PAINT_ID, "mark-accent", { fill_srgb: "#356233" }),
    moduleStyleRule("ms-dashed-stroke", MODULE_PAINT_ID, "mark-dashed", { stroke_srgb: "#402900", stroke_width_px: 2, stroke_dasharray_kind: "dashed" }),
    moduleStyleRule("ms-solid-stroke", MODULE_PAINT_ID, "mark-solid", { stroke_srgb: "#402900", stroke_width_px: 1, stroke_dasharray_kind: "none" }),
    moduleStyleRule("ms-unset-token", MODULE_UNSET_ID, "block-host", { custom_property: { "--dv-unset": "#402900" } }),
    moduleStyleRule("ms-gradient-fill", MODULE_PAINT_SERVER_ID, "mark-gradient", { fill_srgb: "#356233" }),
    moduleStyleRule("ms-malformed", MODULE_MALFORMED_ID, "block-host", { custom_property: {} }),
  ];
}

/** The healthy matrix entry: faces are the binding semantic ids; the closing asset is the module (ADR-0094:D10). */
export function moduleHealthyObligation(overrides: ObligationOverrides = {}, module_sha256 = MODULE_SHA_TEST): Obligation {
  const { outcome: outcomeOverrides, ...rest } = overrides;
  return {
    source_obligation_id: MODULE_HEALTHY_ID,
    source_revision: MODULE_REV,
    complete_meaning: `${MODULE_HEALTHY_ID} — a figure computed by a served main-thread module (ADR-0094:D10; fixture promise, not product acceptance)`,
    applicability: { surface: MODULE_SCRIPT_SURFACE, state: MODULE_SCRIPT_STATES.healthy, viewport: ViewportClass.Mobile, consumer: MODULE_SCRIPT_CONSUMER },
    verifier_kinds: [VerifierKind.Measure],
    metadata_origin: "outcome-matrix authored before any run (SIS-1769 test_writer)",
    outcome: {
      outcome_class: OUTCOME_CLASS.healthy,
      expected_outcome: { state: MODULE_SCRIPT_STATES.healthy, faces: FACES },
      closing_asset: { asset_id: MODULE_ASSET_ID, expected_sha256: module_sha256 },
      supporting_evidence: SUPPORTING_FAMILIES.map((family) => ({ family, ref: `supporting:${family}` })),
      ...(outcomeOverrides ?? {}),
    },
    ...rest,
  };
}

/** An ordinary obligation on the module family's healthy state (paint / custom-property rows). */
export function moduleOrdinaryObligation(source_obligation_id: string): Obligation {
  return {
    source_obligation_id,
    source_revision: MODULE_REV,
    complete_meaning: `${source_obligation_id} — computed-style vocabulary control on the module figure (ADR-0094:D15–D19)`,
    applicability: { surface: MODULE_SCRIPT_SURFACE, state: MODULE_SCRIPT_STATES.healthy, viewport: ViewportClass.Mobile, consumer: MODULE_SCRIPT_CONSUMER },
    verifier_kinds: [VerifierKind.Measure],
  };
}

export function moduleScriptObligations(ids: { module_sha256?: string } = {}, entries?: Obligation[]): ObligationList {
  return {
    schema_version: "1",
    ledger_ref: "sample-module",
    obligations: entries ?? [moduleHealthyObligation({}, ids.module_sha256 ?? MODULE_SHA_TEST)],
  };
}

/**
 * The served-asset record of the figure module: a script load, 200, the declared hash, evaluated (the session's JS
 * coverage saw its code run, ADR-0094:D21); no Worker (ADR-0094:D13). Override `module_evaluated` to build the
 * modulepreload / never-evaluated controls.
 */
export function moduleAsset(overrides: Record<string, unknown> = {}): ServedAssetRecord {
  return {
    asset_id: MODULE_ASSET_ID,
    url: "http://127.0.0.1:4321/figure-module.js",
    delivery: DELIVERY_RESPONSE,
    status: 200,
    sha256: MODULE_SHA_TEST,
    size: 2048,
    worker_started: false,
    resource_type: "script",
    module_evaluated: true,
    ...overrides,
  } as ServedAssetRecord;
}

type CustomPropertyRead = NonNullable<ObservedElement["custom_properties"]>[string];
/** The collector's read of a set custom property (ADR-0094:D17). */
export const customValue = (value: string): CustomPropertyRead => ({ kind: "value", value }) as unknown as CustomPropertyRead;
/** The collector's read of a custom property the browser reported empty (ADR-0094:D18). */
export const customMissing = (): CustomPropertyRead => ({ kind: "missing" }) as unknown as CustomPropertyRead;

/** An observed element carrying a drawn-mark count (omitted when `marks` is undefined: an older collector). */
export function markedElement(marks: number | undefined, overrides: Partial<ObservedElement> = {}): ObservedElement {
  const el = element({ rect: rect(16, 100, 320, 160), text: { text_content: "" }, ...overrides });
  return (marks === undefined ? el : { ...el, drawn_marks: marks }) as ObservedElement;
}

export type ModuleSnapshotOptions = {
  readonly face?: "rendered" | "error";
  readonly diagnostic?: string;
  readonly served_assets?: ServedAssetRecord[] | undefined;
  /** One drawn-mark count per resolved figure element (`undefined` = the element holds no count). Default `[4]`. */
  readonly figure_marks?: readonly (number | undefined)[];
  /** Custom-property reads recorded on the block host (absent = the run read none). */
  readonly host_custom_properties?: Readonly<Record<string, CustomPropertyRead>>;
  readonly snapshot_id?: string;
};

/** A snapshot of the module-script surface under its healthy state. */
export function moduleScriptSnapshot(opts: ModuleSnapshotOptions = {}): Snapshot {
  const face = opts.face ?? "rendered";
  const rendered = face === "rendered";
  const served = "served_assets" in opts ? opts.served_assets : [moduleAsset()];
  const env = environment(served === undefined ? {} : { served_assets: served });
  const hostEl = element({ rect: rect(0, 80, 375, 220), text: { text_content: "" } });
  const host = opts.host_custom_properties === undefined ? hostEl : ({ ...hostEl, custom_properties: opts.host_custom_properties } as ObservedElement);
  const marks = opts.figure_marks ?? [4];
  const markStyle: Record<(typeof MODULE_MARKS)[number], Record<string, string>> = {
    accent: { fill: "rgb(53, 98, 51)", stroke: "none", stroke_width: "1px", stroke_dasharray: "none" },
    gradient: { fill: 'url("#dv-gradient") rgb(53, 98, 51)', stroke: "none", stroke_width: "1px", stroke_dasharray: "none" },
    dashed: { fill: "none", stroke: "rgb(64, 41, 0)", stroke_width: "2px", stroke_dasharray: "4px, 2px" },
    solid: { fill: "none", stroke: "rgb(64, 41, 0)", stroke_width: "1px", stroke_dasharray: "none" },
  };
  return snapshot({
    snapshot_id: opts.snapshot_id ?? "s-" + "9".repeat(62),
    manifest_ref: manifestRef({ fixture_id: MODULE_SCRIPT_FIXTURES.faithful, state: MODULE_SCRIPT_STATES.healthy }),
    environment: env,
    state_id: MODULE_SCRIPT_STATES.healthy,
    subjects: [
      subject("block-host", [host]),
      rendered ? subject("rendered-face", marks.map((n) => markedElement(n))) : blank("rendered-face"),
      rendered ? blank("error-face") : present("error-face"),
      rendered ? blank("error-p") : present("error-p", opts.diagnostic ?? "figure module exports no renderer"),
      rendered ? subject("figure-svg", [element({ rect: rect(16, 100, 320, 160), text: { text_content: "" } })]) : blank("figure-svg"),
      ...MODULE_MARKS.map((m) => (rendered ? subject(`mark-${m}`, [markedElement(1, { computed_style: style(markStyle[m] as Partial<ComputedStyle>) })]) : blank(`mark-${m}`))),
    ],
  });
}

// ======================================================= SIS-1816 extension-protocol toys
//
// NOTE test_writer (SIS-1816, CRPS-0649 U4 / ADR-0094:D64) — a toy rule form and a toy setup step that go through
// every point of ADR-0094:D62 and ADR-0094:D63. They live HERE (test data, knip-ignored), never in production
// code: the CLI passes no form set, so the vocabulary a contract sees stays closed (ADR-0094:D3). Both are
// exercised by `extension-protocol.test.ts` and the consumer’s binding checks in `master-corpus.test.ts`.
import * as ToySchema from "effect/Schema";
import { NonEmptyString as ToyNonEmptyString } from "./schema/decode";
import { satisfied as toySatisfied, violated as toyViolated } from "./operators/outcome";
import { primarySnapshotOf, type OperatorEvaluator, type RuleFormDefinition } from "./operators/registry";
import { RefusalScope } from "./validate/load-refusals";
import type { SetupStepExtension } from "./validate/binding-validate";

export const TOY_OPERATOR_ID = "toy-count";

const toyEvaluate: OperatorEvaluator = (rule, observation) => {
  const snap = primarySnapshotOf(observation);
  const want = (rule.expected as unknown as { readonly toy_at_least?: number }).toy_at_least ?? 1;
  const got = snap.subjects.find((s) => s.semantic_id === rule.subjects[0]?.semantic_id)?.resolved_count ?? 0;
  return got >= want ? toySatisfied({ toy_at_least: want }, { count: got }) : toyViolated({ toy_at_least: want }, { count: got });
};

/** The toy form: operator `toy-count` at version "1", and one load-time refusal (a claim of zero claims nothing). */
export const TOY_FORM: RuleFormDefinition = {
  form_id: TOY_OPERATOR_ID,
  operator: { id: TOY_OPERATOR_ID, version: "1", evaluate: toyEvaluate },
  refuse: (rule) => {
    if (rule.operator.id !== TOY_OPERATOR_ID) return [];
    const want = (rule.expected as unknown as { readonly toy_at_least?: number }).toy_at_least;
    return want === 0 ? [{ scope: RefusalScope.Rule, rule_id: rule.rule_id, code: "toy-count:vacuous", message: `rule ${rule.rule_id}: toy_at_least 0 claims nothing` }] : [];
  },
};

/** Only the test compiler installs this form. The builtin vocabulary stays closed. */
export function toyRule(overrides: Partial<ClaimSpec> = {}, n = 2): ClaimSpec {
  return {
    rule_id: "toy-control-count",
    source_obligation_id: "DSB-9200:C5",
    source_revision: SAMPLE_REV,
    operator: { id: TOY_OPERATOR_ID, version: "1" },
    applicability: applicabilityMobile(),
    subjects: [{ semantic_id: "control", cardinality: atLeastOne }],
    expected: { toy_at_least: n } as ClaimSpec["expected"],
    capability_required: ObservationCapability.Presence,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}

export const TOY_STEP_KIND = "toy";
export const TOY_STEP_REFUSED_LABEL = "refused";
/** The toy setup step: `{ kind: "toy", label }`, refused by its own per-kind check when the label is `refused`. */
export const TOY_STEP: SetupStepExtension = {
  kind: TOY_STEP_KIND,
  schema: ToySchema.Struct({ kind: ToySchema.Literal(TOY_STEP_KIND), label: ToyNonEmptyString }),
  check: (step) =>
    (step as { readonly label?: string }).label === TOY_STEP_REFUSED_LABEL ? { path: "setup", message: `toy step: the label \`${TOY_STEP_REFUSED_LABEL}\` is refused by the toy's own check` } : undefined,
};
/** The toy binding subject field: an optional hint on a subject. */
export const TOY_SUBJECT_FIELDS = { toy_hint: ToySchema.optional(ToyNonEmptyString) };

// ======================================================= SIS-1815 style values, overflow, boxes, contrast
//
// NOTE test_writer (SIS-1815 / STYLE) — builders and CLI control inputs for ADR-0094:PA-7 (D45–D52).
// The plan names the new closed sets (`BoxRecordKind`, `BoxRefusal`, `ContrastRecordKind`, `ContrastRefusal`,
// `ContrastSample`, plan-0648 KTD2) but not their wire values. STYLE_RECORD fixes them, one member per
// ADR-0094:D49 / ADR-0094:D51 condition. They are string literals on purpose, as in the SIS-1341 block above: this
// module is imported by every core test, and a runtime import of a not-yet-exported enum member fails every
// suite at link time. The enums the implementer declares must carry exactly these values (enums.test.ts pins
// them); renaming one is a naming change made here and in enums.ts together, never a behavior change.
// Records sit beside `facts` (ADR-0094:D4), never inside it. `element()` and `style()` keep their defaults, so
// every default synthetic snapshot stays an older-collector snapshot (plan U2 pitfall).
export const STYLE_RECORD = {
  boxKind: { measured: "measured", refused: "refused" },
  /** ADR-0094:D49's three conditions, in its order (a zoom other than 1 scales the box like a scale does). */
  boxRefusal: { notOneFragment: "not-one-fragment", scrollbarReserved: "scrollbar-reserved", nonIdentityTransform: "non-identity-transform" },
  contrastKind: { walked: "walked", refused: "refused" },
  contrastSample: { ran: "ran", notRun: "not-run" },
  /** ADR-0094:D51's page-side conditions (an unreadable color is the core's, ADR-0094:D50) and its two sample outcomes. */
  contrastRefusal: {
    backgroundImage: "background-image",
    paintingPseudoElement: "painting-pseudo-element",
    noOpaqueLayer: "no-opaque-layer",
    compositing: "compositing",
    textClipOrFill: "text-clip-or-fill",
    svgElement: "svg-element",
    notPainted: "not-painted",
    foreignPainter: "foreign-painter",
    positionedUnsampled: "positioned-unsampled",
  },
} as const;

/** ADR-0094:D46 — the computed `user-select` keyword and the value its `auto` resolves to. */
export const userSelectRecord = (computed: string, resolved: string) => ({ computed, resolved });
/** ADR-0094:D49 — both boxes, in the viewport frame, fractional px. */
export const measuredBoxes = (content_box: Rect, padding_box: Rect) => ({ kind: STYLE_RECORD.boxKind.measured, content_box, padding_box });
// NOTE the default refusal detail does not spell the reason, so a test can tell that the operator itself
// surfaces the recorded reason (ADR-0094:D51 "with the recorded reason"), not merely the collector's prose.
export const refusedBoxes = (reason: string, detail = "collector probe detail") => ({ kind: STYLE_RECORD.boxKind.refused, reason, detail });
/** ADR-0094:D50 — the raw foreground and the kept layers' raw colors, element first and the opaque layer last. */
export const walkedContrast = (foreground: string, layers: readonly string[], sample: string = STYLE_RECORD.contrastSample.ran) => ({ kind: STYLE_RECORD.contrastKind.walked, foreground, layers: [...layers], sample });
export const refusedContrast = (reason: string, detail = "collector probe detail") => ({ kind: STYLE_RECORD.contrastKind.refused, reason, detail });

export type StyleRecords = {
  readonly user_select?: unknown;
  readonly overflow_y_excess_px?: number;
  readonly boxes?: unknown;
  readonly contrast?: unknown;
};
/** An observed element carrying collector-4 records beside its facts (cast: the schema types gain them in plan U2). */
export function recordedElement(records: StyleRecords, overrides: Partial<ObservedElement> = {}): ObservedElement {
  return { ...element(overrides), ...records } as unknown as ObservedElement;
}
/** A snapshot whose one `control` subject holds these elements. */
export function controlSnapshot(...elements: ObservedElement[]): Snapshot {
  return snapshot({ subjects: [subject("control", elements)] });
}
/** The eight collector-4 raw computed strings, in forms Chromium 145 serializes (plan-0648 KTD5 / KTD6 probe). */
export const COLLECTOR_4_RAW = { text_overflow: "ellipsis", overflow_y: "auto", max_height: "288px", transform: "none", rotate: "90deg", scale: "none", animation_name: "pulse", white_space: "nowrap" } as const;

// ---------------------------------------------------------------- SIS-1815 CLI controls (ADR-0094:D52)
//
// NOTE the two control pages (plan U1 / KTD12, built in fixtures/style-measurements.ts). Each page carries every
// subject in STYLE_MEASUREMENT_SUBJECTS exactly once, as `data-subject="<id>"`, with the same hooks on both
// pages: the pages differ only in each subject's value. Both pages use `margin: 0`, fixed sizes, no network
// reference and no native control, and neither html nor body paints a background — the default canvas is not
// one known color (ADR-0094:D51) — so every subject a contrast rule names sits in its own wrapper. On the faithful
// page that wrapper is an opaque hex surface with ink at ≥ 4.5:1. No subject runs an animation (no @keyframes
// rule matches its name): ADR-0094:D46 reads the name, not whether it runs, and a running animation holds
// readiness. The CLI runs at 375×812, so keep `positioned-sibling`'s border-box center inside that viewport
// (first on the page), or the sample never runs (ADR-0094:D51).
//
//   subject               faithful page                                     violating page
//   positioned-sibling    #1a1a1a over a #ffffff wrapper, beside an           the same sibling paints a background
//                         absolutely positioned sibling that paints nothing   behind the subject's center
//   text-overflow         overflow: hidden; text-overflow: ellipsis           text-overflow: clip
//   white-space           white-space: nowrap                                 white-space: normal
//   overflow-y            overflow-y: auto                                    overflow-y: visible
//   max-height            max-height: 288px                                   max-height: none (fails the cap, D46)
//   max-height-infinite   max-height: 192px                                   max-height: calc(infinity * 1px)
//   user-select           user-select: auto inside a user-select: none parent user-select: auto, no none/all ancestor
//   rotation              rotate: 90deg                                       rotate: 0deg
//   animation-name        animation-name: pulse                               animation-name: Pulse (case differs)
//   overflow-y-excess     a 100px-tall overflow-y: auto box whose content     the same box holding 50px more content
//                         fits
//   boxes                 box-sizing: content-box; 200×40; padding: 10px;     any other padding or border, so all four
//                         border: 2px solid (padding box 220×60)              box rules fail
//   contrast-pair         #1a1a1a on #ffffff                                  #999999 on #ffffff
//   contrast-translucent  rgba(0, 0, 0, 0.87) on #ffffff                      rgba(0, 0, 0, 0.3) on #ffffff
//   over-gradient         #1a1a1a on a #ffffff wrapper                        the wrapper also has a linear-gradient()
//   over-image            #1a1a1a on a #ffffff wrapper                        the wrapper also has a url(data:…) image
//   translucent-stack     #1a1a1a on a #ffffff wrapper                        rgba() wrappers only, up to the root
//   opacity-ancestor      #1a1a1a on a #ffffff wrapper                        an ancestor ABOVE the wrapper: opacity 0.5
//   zero-size             120×24, #1a1a1a on a #ffffff wrapper                width: 0; height: 0; overflow: hidden
//   color-mix-foreground  color: #1a1a1a on #ffffff                           color: color-mix(in srgb, #1a1a1a 50%, #000)
//   color-mix-backdrop    #1a1a1a on a #ffffff wrapper                        the wrapper's background-color is a color-mix()
export const STYLE_REV = "style-v1";
export const STYLE_MEASUREMENT_CONSUMER = "style-measurements";
export const STYLE_MEASUREMENT_STATE = "default";
export const STYLE_MEASUREMENT_FIXTURES = { faithful: "style-measurements-faithful", violating: "style-measurements-violating" } as const;

type StyleMeasurementRule = { readonly rule_id: string; readonly subject: string; readonly dvl: string };
const keyRule = (rule_id: string, subject: string, css: string): StyleMeasurementRule =>
  ({ rule_id, subject, dvl: `@appearance ${subject} { ${css}; }` });
const rangeRule = (rule_id: string, subject: string, measurement: string): StyleMeasurementRule =>
  ({ rule_id, subject, dvl: `@range ${subject} { ${measurement}; }` });
/** ADR-0094:D50's floor shape. */
export const CONTRAST_FLOOR = { measurement: "contrast_ratio", unit: "ratio", tolerance: 0, min: 4.5 } as const;
const contrastFloor = `contrast: >= ${CONTRAST_FLOOR.min}`;

/** One rule per new computed-style key (ADR-0094:D46 / D47). */
export const STYLE_MEASUREMENT_KEY_RULES: readonly StyleMeasurementRule[] = [
  keyRule("sm-text-overflow", "text-overflow", "text-overflow: ellipsis"),
  keyRule("sm-white-space", "white-space", "white-space: nowrap"),
  keyRule("sm-overflow-y", "overflow-y", "overflow-y: auto"),
  keyRule("sm-max-height", "max-height", "max-height: <= 288px"),
  keyRule("sm-max-height-infinite", "max-height-infinite", "max-height: <= 288px"),
  keyRule("sm-user-select", "user-select", "user-select: none"),
  keyRule("sm-rotation", "rotation", "rotate: 90deg"),
  keyRule("sm-animation-name", "animation-name", "animation-name: pulse"),
];
/** One rule per new numeric-range measurement (ADR-0094:D48 / D49 / D50), plus the translucent-foreground pair. */
export const STYLE_MEASUREMENT_RANGE_RULES: readonly StyleMeasurementRule[] = [
  rangeRule("sm-overflow-y-excess", "overflow-y-excess", "overflow-y: <= 0px"),
  rangeRule("sm-content-width", "boxes", "content-width: 200px; tolerance: 0.5px"),
  rangeRule("sm-content-height", "boxes", "content-height: 40px; tolerance: 0.5px"),
  rangeRule("sm-padding-width", "boxes", "padding-width: 220px; tolerance: 0.5px"),
  rangeRule("sm-padding-height", "boxes", "padding-height: 60px; tolerance: 0.5px"),
  rangeRule("sm-contrast-pair", "contrast-pair", contrastFloor),
  rangeRule("sm-contrast-translucent", "contrast-translucent", contrastFloor),
];
/** One contrast floor per refusal shape (ADR-0094:D51 / D52): passes on the faithful page, unverified on the violating one. */
export const STYLE_MEASUREMENT_REFUSAL_RULES: readonly StyleMeasurementRule[] = [
  rangeRule("sm-over-gradient", "over-gradient", contrastFloor),
  rangeRule("sm-over-image", "over-image", contrastFloor),
  rangeRule("sm-translucent-stack", "translucent-stack", contrastFloor),
  rangeRule("sm-opacity-ancestor", "opacity-ancestor", contrastFloor),
  rangeRule("sm-positioned-sibling", "positioned-sibling", contrastFloor),
  rangeRule("sm-zero-size-contrast", "zero-size", contrastFloor),
  rangeRule("sm-color-mix-foreground", "color-mix-foreground", contrastFloor),
  rangeRule("sm-color-mix-backdrop", "color-mix-backdrop", contrastFloor),
];
/** ADR-0094:D52 — the zero-size subject's boxes measure zero: a `min 1` rule fails on it, never unverified. */
export const STYLE_MEASUREMENT_ZERO_BOX_RULE: StyleMeasurementRule = rangeRule("sm-zero-size-box", "zero-size", "content-width: >= 1px");
const ALL_STYLE_MEASUREMENT_RULES = [...STYLE_MEASUREMENT_KEY_RULES, ...STYLE_MEASUREMENT_RANGE_RULES, ...STYLE_MEASUREMENT_REFUSAL_RULES, STYLE_MEASUREMENT_ZERO_BOX_RULE];

/** Every subject hook the two pages carry, in page order (positioned-sibling first, see the NOTE above). */
export const STYLE_MEASUREMENT_SUBJECTS: readonly string[] = [
  "positioned-sibling",
  ...[...new Set(ALL_STYLE_MEASUREMENT_RULES.map((r) => r.subject))].filter((s) => s !== "positioned-sibling"),
];
/** Each rule is its own obligation, so each row is one rule's verdict (plan KTD12). */
export const styleMeasurementObligationId = (rule_id: string) => `STYLE:${rule_id.toUpperCase()}`;

export function styleMeasurementsBinding(overrides: Partial<Binding> = {}): Binding {
  return {
    schema_version: "1",
    binding_id: "style-measurements-binding",
    contract_id: "style-measurements",
    consumer_id: STYLE_MEASUREMENT_CONSUMER,
    subjects: STYLE_MEASUREMENT_SUBJECTS.map((id) => ({ semantic_id: id, locator: `[data-subject="${id}"]`, expected_cardinality: one })),
    states: [
      {
        state_id: STYLE_MEASUREMENT_STATE,
        setup: [{ kind: SetupStepKind.Navigate, fixture_id: STYLE_MEASUREMENT_FIXTURES.faithful }],
        readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 },
        confirmation: { subject: "contrast-pair", count: 1 },
      },
    ],
    actions: [],
    native_control_inventory: { scope_locator: "body" },
    ...overrides,
  };
}

export function styleMeasurementsObligations(): ObligationList {
  return {
    schema_version: "1",
    ledger_ref: "sample-style",
    obligations: ALL_STYLE_MEASUREMENT_RULES.map((r) => ({
      source_obligation_id: styleMeasurementObligationId(r.rule_id),
      source_revision: STYLE_REV,
      complete_meaning: `${styleMeasurementObligationId(r.rule_id)} — ${r.rule_id} on the style-measurements control pages (ADR-0094:D52 control; fixture promise, not product acceptance)`,
      applicability: { surface: STYLE_MEASUREMENT_CONSUMER, state: STYLE_MEASUREMENT_STATE, viewport: ViewportClass.Mobile, consumer: STYLE_MEASUREMENT_CONSUMER },
      verifier_kinds: [VerifierKind.Measure],
    })) as ObligationList["obligations"],
  };
}

// ======================================================= SIS-1817 for_each scopes, the line rule, element keys
//
// NOTE test_writer (SIS-1817 / CRPS-0650) — builders for ADR-0094:PA-19–PA-23 (D75–D83) and D27–D31, D40, D44.
// Wire shapes transcribe plan-0650 KTD2 / KTD9 / KTD10, and they are this leaf's signatures:
// - a rule's `for_each: { subject, count }` (KTD2);
// - `expected.line` = { parts, <eight claims>, … }: a part is a subject id, or
//   `{ subject, floor?, where_it_shows?: { count } }`; each claim is "unclaimed" or `{ cites, …parameters }`;
//   the tolerance is `expected.tolerance` (KTD10);
// - claim parameters: `starts_at.part`, `gives_way.order`, `equal.parts` + `equal.of`, `nearer_than.nearer` +
//   `nearer_than.than`, `hides_only_when_not_fit.within` + `.parts` (ADR-0094:D79 / ADR-0094:D80);
// - a binding subject's `key: { table, field: string[] }` (KTD9); a snapshot element's
//   `scopes: { <scope id>: number[] }`, indexes into the scope subject's `elements` (KTD4);
// - `EvaluateInput.fixture_tables: { <fixture id>: { <table>: rows[] } }` (KTD8), and a form's
//   `record_reads(rule)` with the resolved values on the scoped observation as `record_values`, keyed by the
//   path joined with "." (KTD9).
// The operator id is the literal "line" (not `OperatorId.Line`): a runtime import of a not-yet-declared enum member
// fails every suite that imports this module at link time (the SIS-1815 block above does the same).
// Synthetic inputs include malformed operands for the per-claim refusal tests.
import { evaluate as scopedEvaluate, type EvaluateInput as ScopedEvaluateInput } from "./evaluate/evaluate";
import { validateBinding as scopedValidateBinding } from "./validate/binding-validate";
import type { LoadRefusal as ScopedLoadRefusal } from "./validate/load-refusals";
import { unavailable as toyUnavailable } from "./operators/outcome";
import { UnverifiedReason as ScopedUnverifiedReason } from "./enums";

export const SCOPE = "row";
export const LINE_BOX = "line-box";
export const OVERLAY = "overlay";
export const LINE_PARTS = ["icon", "name", "range", "status"] as const;
export type LinePart = (typeof LINE_PARTS)[number];
export const KEY_ATTRIBUTE = "data-design-key";
export const LINE_OPERATOR = { id: "line", version: "1" } as const;
/** ADR-0094:D30's eight claims, in the member names plan-0650 KTD10 fixes. */
export const LINE_CLAIMS = ["in_order", "on_one_line", "even_gaps", "starts_at", "gives_way", "equal", "nearer_than", "hides_only_when_not_fit"] as const;
export type LineClaim = (typeof LINE_CLAIMS)[number];
/** The messages table a keyed scope reads: the key is the `call_id` column; a read descends into the JSON body. */
export const MESSAGES_KEY = { table: "messages", field: ["call_id"] } as const;
export const RECORD_PATH = ["body", "arguments", "path"] as const;

type Json = Record<string, unknown>;
export const plainJson = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The controls binding plus the row scope, its four parts, the line box and an overlay; `key` goes on the scope. */
export function scopeBinding(opts: { readonly key?: unknown; readonly extra?: readonly Json[] } = {}): Binding {
  const base = controlsBinding();
  const row = { semantic_id: SCOPE, locator: '[data-subject="row"]', expected_cardinality: atLeastOne, ...(opts.key === undefined ? {} : { key: opts.key }) };
  const parts = [...LINE_PARTS, LINE_BOX, OVERLAY].map((id) => ({ semantic_id: id, locator: `[data-subject="${id}"]`, expected_cardinality: atLeastOne }));
  return { ...base, subjects: [...base.subjects, row, ...parts, ...(opts.extra ?? [])] } as unknown as Binding;
}

/** One part's geometry inside its row: x and width; y/height default to the row's line (row top + 6, 20 tall). */
export type PartSpec = {
  readonly x: number;
  readonly width: number;
  readonly y?: number;
  readonly height?: number;
  readonly facts?: Partial<Facts>;
  readonly font_size?: string;
  readonly overflow_x_excess_px?: number;
  readonly text?: string;
  readonly boxes?: unknown;
};
/**
 * The faithful row: icon 16..32, name 40..140, range 148..208, status 216..256 — three gaps of 8, one line.
 * Every claim holds on it at tolerance 0 (nearer_than excepted: its two gaps are equal).
 */
export const FAITHFUL_PARTS: Readonly<Record<LinePart, PartSpec>> = {
  icon: { x: 16, width: 16 },
  name: { x: 40, width: 100, text: "src/a.ts" },
  range: { x: 148, width: 60 },
  status: { x: 216, width: 40 },
};
export type RowSpec = {
  /** The row's `data-design-key`; absent = no attribute. */
  readonly key?: string;
  /** Per part: a spec, a list (two elements in one row), or null (no element in this row). Unlisted = faithful. */
  readonly parts?: Partial<Record<LinePart | typeof LINE_BOX | typeof OVERLAY, PartSpec | readonly PartSpec[] | null>>;
  /** The row's own `scopes` entry (default [its index]); a nested row lists its ancestor too. */
  readonly own_scopes?: readonly number[];
  /** The row's boxes record (default: content box inset 4 from a 8..367 border box). */
  readonly boxes?: unknown;
  readonly x?: number;
};
const rowTop = (i: number) => 100 + i * 40;

function partElement(spec: PartSpec, top: number, scopes: readonly number[] | undefined): ObservedElement {
  const base = element({
    rect: rect(spec.x, spec.y ?? top + 6, spec.width, spec.height ?? 20),
    computed_style: style(spec.font_size === undefined ? {} : { font_size: spec.font_size }),
    text: { text_content: spec.text ?? "part" },
    facts: facts(spec.facts ?? {}),
    overflow_x_excess_px: spec.overflow_x_excess_px ?? 0,
  });
  return { ...base, ...(spec.boxes === undefined ? {} : { boxes: spec.boxes }), ...(scopes === undefined ? {} : { scopes: { [SCOPE]: [...scopes] } }) } as unknown as ObservedElement;
}

/**
 * A capture of `rows` (each row index i its scope element, in document order) with the scope membership recorded,
 * plus `outside` elements that no row contains (`scopes: { row: [] }`). `scopes: false` writes no membership at all
 * (an older collector, or a run whose rules named no scope).
 */
export function scopedSnapshot(rows: readonly RowSpec[], opts: { readonly outside?: Partial<Record<string, readonly PartSpec[]>>; readonly scopes?: boolean; readonly viewport?: { readonly w: number; readonly h: number }; readonly snapshot_id?: string; readonly state_id?: string; readonly fixture_id?: string } = {}): Snapshot {
  const recorded = opts.scopes ?? true;
  const ids = [SCOPE, ...LINE_PARTS, LINE_BOX, OVERLAY];
  const els: Record<string, ObservedElement[]> = Object.fromEntries(ids.map((id) => [id, []]));
  rows.forEach((r, i) => {
    const top = rowTop(i);
    const own = r.own_scopes ?? [i];
    const rowEl = element({ rect: rect(r.x ?? 8, top, 359, 32), text: { text_content: "" }, ...(r.key === undefined ? {} : { attributes: { [KEY_ATTRIBUTE]: r.key } }) });
    els[SCOPE]!.push({ ...rowEl, boxes: r.boxes ?? measuredBoxes(rect((r.x ?? 8) + 4, top + 4, 351, 24), rect(r.x ?? 8, top, 359, 32)), ...(recorded ? { scopes: { [SCOPE]: [...own] } } : {}) } as unknown as ObservedElement);
    const specs: Record<string, PartSpec | readonly PartSpec[] | null | undefined> = { ...FAITHFUL_PARTS, ...(r.parts ?? {}) };
    for (const id of [...LINE_PARTS, LINE_BOX, OVERLAY]) {
      const s = specs[id];
      if (s === undefined || s === null) continue;
      for (const one of Array.isArray(s) ? (s as readonly PartSpec[]) : [s as PartSpec]) els[id]!.push(partElement(one, top, recorded ? [i] : undefined));
    }
  });
  for (const [id, specs] of Object.entries(opts.outside ?? {})) for (const s of specs ?? []) (els[id] ??= []).push(partElement(s, 20, recorded ? [] : undefined));
  const viewport = opts.viewport ?? { w: 375, h: 812 };
  return snapshot({
    snapshot_id: opts.snapshot_id ?? `s-${viewport.w}-${"e".repeat(56)}`,
    state_id: opts.state_id ?? "default",
    manifest_ref: manifestRef({ viewport, fixture_id: opts.fixture_id ?? "faithful", state: opts.state_id ?? "default" }),
    environment: environment({ viewport }),
    subjects: Object.entries(els).map(([id, list]) => subject(id, list)),
  });
}
/** Three faithful rows keyed k1, k2, k3 (the default scope of every SIS-1817 test). */
export const threeRows = (patch: Partial<Record<0 | 1 | 2, Partial<RowSpec>>> = {}): RowSpec[] => [0, 1, 2].map((i) => ({ key: `k${i + 1}`, ...(patch[i as 0 | 1 | 2] ?? {}) }));

/** Every claim `unclaimed`, then `claims` over it. */
export function lineOf(parts: readonly unknown[], claims: Partial<Record<LineClaim, unknown>> = {}, extra: Json = {}): Json {
  return { parts, ...Object.fromEntries(LINE_CLAIMS.map((c) => [c, "unclaimed"])), ...claims, ...extra };
}
/** A line rule (operator `line`, `subjects: []`) over the row scope, citing L:C1 in the single form. */
export function lineRule(line: Json, overrides: Json = {}, tolerance: number | undefined = 0): Json {
  return {
    rule_id: "row-line",
    source_obligation_id: "L:C1",
    source_revision: SAMPLE_REV,
    operator: LINE_OPERATOR,
    applicability: applicabilityMobile(),
    subjects: [],
    for_each: { subject: SCOPE, count: 3 },
    expected: { ...(tolerance === undefined ? {} : { tolerance }), line },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}
/** The default faithful line: four unmarked parts, only `in_order` cited. */
export const faithfulLine = (claims: Partial<Record<LineClaim, unknown>> = { in_order: { cites: ["L:C1"] } }) => lineOf([...LINE_PARTS], claims);
/** A numeric-range rule judged once per row: its `name` is at least `min` px tall (any form may carry for_each, ADR-0094:D75). */
export function forEachRule(overrides: Json = {}, min = 20): Json {
  return {
    rule_id: "name-tall",
    source_obligation_id: "S:C1",
    source_revision: SAMPLE_REV,
    operator: { id: OperatorId.NumericRange, version: OperatorVersion.V1 },
    applicability: applicabilityMobile(),
    subjects: [{ semantic_id: "name", cardinality: one }],
    for_each: { subject: SCOPE, count: 3 },
    expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min },
    capability_required: ObservationCapability.LayoutBox,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}
/** A rule that says when `part` must show (ADR-0094:D78's basis for a mark): it names the part with cardinality one. */
export const mustShowRule = (part: LinePart, id = "L:C9"): Json => forEachRule({ rule_id: `${part}-must-show`, source_obligation_id: id, subjects: [{ semantic_id: part, cardinality: one }], expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 0 } });

const citedIds = (rules: readonly TestClaim[]): string[] => [...new Set(rules.flatMap(
  r => "cites" in r ? r.cites.map(c => c.id) : [r.source_obligation_id],
))];

export type ScopedJudgeOptions = {
  readonly snapshots?: readonly Snapshot[];
  readonly transitions?: readonly TransitionCapture[];
  readonly binding?: unknown;
  readonly obligations?: ObligationList;
  readonly fixture_tables?: Readonly<Record<string, Readonly<Record<string, readonly unknown[]>>>>;
  readonly forms?: readonly RuleFormDefinition[];
};
export type ScopedJudgement = {
  readonly instances: ReturnType<typeof scopedRun>["instances"];
  readonly diagnostics: readonly { readonly code: string; readonly message: string }[];
  readonly refusals: readonly ScopedLoadRefusal[];
  /** Each rule instance's verdict per row cell, a fail with the claims it failed (ADR-0094:D111). */
  readonly rule_verdicts: ReturnType<typeof scopedRun>["rule_verdicts"];
};
function scopedRun(input: ScopedEvaluateInput) {
  const out = scopedEvaluate(input);
  if (!out.ok) throw new Error(`evaluate blocked: ${JSON.stringify(out.error)}`);
  return out.value;
}
/** Use the production compiler, refusal checks and evaluator over synthetic captures. */
export function judgeScoped(rules: readonly Json[], opts: ScopedJudgeOptions = {}): ScopedJudgement {
  const binding = scopedValidateBinding(plainJson(opts.binding ?? scopeBinding({ key: MESSAGES_KEY })));
  if (!binding.ok) throw new Error(`binding does not validate: ${binding.error.path} ${binding.error.message}`);
  const claims = rules as readonly TestClaim[];
  const obligations = opts.obligations ?? obligationsFor(citedIds(claims));
  const program = programFor(claims, {
    binding: binding.value,
    obligations,
    ...(opts.forms === undefined ? {} : { forms: opts.forms }),
  });
  const out = scopedRun({
    run_id: "run-1",
    engine_version: "0.1.0",
    program,
    binding: binding.value,
    obligations,
    snapshots: opts.snapshots ?? [scopedSnapshot(threeRows())],
    transitions: opts.transitions ?? [],
    ...(opts.fixture_tables === undefined ? {} : { fixture_tables: opts.fixture_tables }),
  });
  return { instances: out.instances, diagnostics: out.diagnostics, refusals: program.refusals, rule_verdicts: out.rule_verdicts };
}
/** The one measure instance a source id has (each SIS-1817 obligation is mobile, default, one row). */
export function rowOfScoped(j: ScopedJudgement, id: string) {
  const found = j.instances.filter((i) => i.source_obligation_id === id && i.verifier_kind === VerifierKind.Measure);
  if (found.length !== 1) throw new Error(`expected one ${id} instance, got ${found.length}: ${JSON.stringify(j.instances.map((i) => [i.source_obligation_id, i.state]))}`);
  return found[0]!;
}
/** `pass` / `fail`, or the unverified reason. */
export const verdictOfScoped = (i: ReturnType<typeof rowOfScoped>): string => (i.state === "unverified" ? (i as { reason: string }).reason : i.state);
/**
 * What an instance says, minus the rule it carries (the rule restates every claim name and count, so a "names X"
 * assertion over it would pass vacuously): the failure detail, the diagnostics, evidence and limitations.
 */
export const sayingOf = (i: ReturnType<typeof rowOfScoped>): string => {
  const { rule: _rule, ...rest } = i as unknown as Json;
  return JSON.stringify(rest);
};
/** The run diagnostics with this code. */
export const diagnosticsCoded = (j: ScopedJudgement, code: string) => j.diagnostics.filter((d) => d.code === code);

/** A messages row: the key column, and a body that is JSON text whose `arguments` is JSON text (DSB-9202's shape). */
export const messageRow = (call_id: unknown, path: string, extra: Json = {}): Json => ({ call_id, body: JSON.stringify({ arguments: JSON.stringify({ path }) }), ...extra });
/** The faithful messages table for `threeRows()`: k1→src/a.ts, k2→src/b.ts, k3→src/c.ts. */
export const faithfulMessages = (): Json[] => [messageRow("k1", "src/a.ts"), messageRow("k2", "src/b.ts"), messageRow("k3", "src/c.ts")];
export const tablesOf = (messages: readonly unknown[], fixture_id = "faithful") => ({ [fixture_id]: { messages } });
/** Three keyed rows whose `name` texts are each row's own record path. */
export const rowsNamedByRecord = (texts: readonly string[] = ["src/a.ts", "src/b.ts", "src/c.ts"], keys: readonly (string | undefined)[] = ["k1", "k2", "k3"]): RowSpec[] =>
  texts.map((text, i) => ({ ...(keys[i] === undefined ? {} : { key: keys[i] }), parts: { name: { ...FAITHFUL_PARTS.name, text } } }));

// ------------------------------------------------ the toy record-reading form (ADR-0094:D62 / ADR-0094:D82, plan U4)
// NOTE test_writer (SIS-1817) — no builtin form reads a record in this leaf (KTD9: D34/D35's forms are SIS-1819's),
// so a toy proves the path end to end, as TOY_FORM proves SIS-1816's protocol. It declares `record_reads(rule)` (the
// one path in its `toy_text.record`), and its evaluator compares the scoped `name` text with the value the
// evaluator resolved from the element's OWN record, handed over as `record_values["body.arguments.path"]`.
export const TOY_RECORD_OPERATOR_ID = "toy-record-text";
const toyRecordPath = (rule: { readonly expected: unknown }): readonly string[] => (rule.expected as { readonly toy_text?: { readonly record: readonly string[] } }).toy_text?.record ?? [];
const toyRecordEvaluate: OperatorEvaluator = (rule, observation) => {
  const snap = primarySnapshotOf(observation);
  const key = toyRecordPath(rule).join(".");
  const values = observation.record_values;
  const want = values?.[key];
  if (typeof want !== "string") return toyUnavailable(ScopedUnverifiedReason.SubjectMissing, `toy-record-text: no record value for ${key} was handed to the operator`);
  const got = snap.subjects.find((s) => s.semantic_id === rule.subjects[0]?.semantic_id)?.elements[0]?.text.text_content;
  return got === want ? toySatisfied({ text: want }, { text: got }) : toyViolated({ text: want }, { text: got ?? null });
};
export const TOY_RECORD_FORM: RuleFormDefinition = {
  form_id: TOY_RECORD_OPERATOR_ID,
  operator: { id: TOY_RECORD_OPERATOR_ID, version: "1", evaluate: toyRecordEvaluate },
  record_reads: (rule) => (rule.operator.id === TOY_RECORD_OPERATOR_ID ? [toyRecordPath(rule)] : []),
};
/** The toy rule: each row's `name` text is that row's own record's `body.arguments.path`. */
export function toyRecordRule(overrides: Json = {}): Json {
  return {
    rule_id: "name-is-own-path",
    source_obligation_id: "K:C1",
    source_revision: SAMPLE_REV,
    operator: { id: TOY_RECORD_OPERATOR_ID, version: "1" },
    applicability: applicabilityMobile(),
    subjects: [{ semantic_id: "name", cardinality: one }],
    for_each: { subject: SCOPE, count: 3 },
    expected: { toy_text: { record: [...RECORD_PATH] } },
    capability_required: ObservationCapability.VisibleText,
    verifier_kind: VerifierKind.Measure,
    ...overrides,
  };
}

// ======================================================= SIS-1819 text forms, value sources, changes
//
// NOTE test_writer (SIS-1819 / CRPS-0652) — builders for ADR-0094:PA-24–PA-28 (D84–D94). The wire shapes are this
// leaf's signatures (plan-0652 KTD2 / KTD3; the parsers are the implementer's):
// - operators "closed-outline", "region-equality", "accessibility-outline", version "1", literals here for the reason
//   the SIS-1815 block gives; a text-form rule writes `subjects: []` (its subjects come from its body, as a line's);
// - `expected.outline = { of, parts }`: a part is `{ subject, match, where_it_shows? }` (an element part) or
//   `{ piece: match }` (a text piece);
// - `expected.equality = { of, is: [...] }`;
// - `expected.aria_outline = { of, nodes }`: a node is `{ role, name?: match, states?, children? }` or `{ text: match }`;
// - a match is `{ mode, value? }`, `mode` one of "exact" | "numbers" | "word" | "some text" | "lacks";
// - a value is `{ quote }`, `{ record: path, change? }`, `{ fixture: { table, field: path }, change? }`, or `[]`
//   (numbers only); a change is ONE object `{ kind, n? , to? }`;
// - an obligation row's `reading` (ADR-0094:D92), beside `complete_meaning`;
// - per element: `text.rendered_text` (the text read), `scopes[<subject>]` for every subject a text form names,
//   `document_order`, `aria_snapshot`, `aria_snapshot_truncated`.
// Every shape the current schemas do not declare is built as JSON and cast; `judgeText` decodes it through the
// production compiler and operators via `judgeScoped`.
export const TEXT_OPERATOR = {
  outline: { id: "closed-outline", version: "1" },
  equality: { id: "region-equality", version: "1" },
  aria: { id: "accessibility-outline", version: "1" },
} as const;
export const MatchModeText = { exact: "exact", numbers: "numbers", word: "word", someText: "some text", lacks: "lacks" } as const;
/** The text subjects every SIS-1819 core test binds beside scopeBinding's (which already binds `row`, `name`, `range`, `status`). */
export const TEXT_SUBJECTS = ["header", "verb", "path", "summary", "panel", "note"] as const;
/** The clause T:C1's reading. Quotes: "Read", `L1–400`, “done”, "·", "failed:", "cut short" is NOT quoted here. */
export const T_C1_READING = 'The header reads "Read", then the path, then `L1–400`; a finished read shows “done”, parts are split by "·", and an error starts "failed:". A read that was cut short says so; it never says \'stale\'.';

export const q = (quote: string) => ({ quote });
export const exactOf = (value: unknown) => ({ mode: MatchModeText.exact, value });
export const wordOf = (value: unknown) => ({ mode: MatchModeText.word, value });
export const numbersOf = (value: unknown) => ({ mode: MatchModeText.numbers, value });
export const lacksOf = (value: unknown) => ({ mode: MatchModeText.lacks, value });
export const someText = () => ({ mode: MatchModeText.someText });
export const partOf = (subject_id: string, match: unknown, extra: Json = {}): Json => ({ subject: subject_id, match, ...extra });
export const pieceOf = (match: unknown): Json => ({ piece: match });
export const fixtureValue = (table: string, field: readonly string[], change?: Json) => ({ fixture: { table, field: [...field] }, ...(change === undefined ? {} : { change }) });
export const recordValue = (path: readonly string[], change?: Json) => ({ record: [...path], ...(change === undefined ? {} : { change }) });

const textRuleBase = (rule_id: string, operator: { readonly id: string; readonly version: string }, expected: Json, overrides: Json): Json => ({
  rule_id,
  source_obligation_id: "T:C1",
  source_revision: SAMPLE_REV,
  operator,
  applicability: applicabilityMobile(),
  subjects: [],
  expected,
  capability_required: ObservationCapability.VisibleText,
  verifier_kind: VerifierKind.Measure,
  ...overrides,
});
export const outlineRule = (outline: Json, overrides: Json = {}): Json => textRuleBase("header-outline", TEXT_OPERATOR.outline, { outline }, overrides);
export const equalityRule = (equality: Json, overrides: Json = {}): Json => textRuleBase("summary-equality", TEXT_OPERATOR.equality, { equality }, overrides);
export const ariaRule = (aria_outline: Json, overrides: Json = {}): Json => textRuleBase("panel-aria", TEXT_OPERATOR.aria, { aria_outline }, overrides);
/** The faithful header outline: "Read" (quoted), the path (some text), `L1–400` (quoted). */
export const headerOutline = (parts: readonly unknown[] = [partOf("verb", exactOf(q("Read"))), partOf("path", someText()), partOf("range", exactOf(q("L1–400")))]): Json => ({ of: "header", parts });

/** The controls binding plus every text subject (each `[data-subject="<id>"]`, at least one). */
export function textBinding(extra: readonly Json[] = []): Binding {
  const base = scopeBinding({ key: MESSAGES_KEY });
  const text = TEXT_SUBJECTS.map((id) => ({ semantic_id: id, locator: `[data-subject="${id}"]`, expected_cardinality: atLeastOne }));
  return { ...base, subjects: [...base.subjects, ...text, ...extra] } as unknown as Binding;
}

/** One obligation per id, each carrying `reading` when given (ADR-0094:D92); `complete_meaning` never holds a quote. */
export function textObligations(readings: Readonly<Record<string, string | undefined>>, complete_meaning?: Readonly<Record<string, string>>): ObligationList {
  return {
    schema_version: "1",
    ledger_ref: "sample-text",
    obligations: Object.entries(readings).map(([id, reading]) => obligation(id, [VerifierKind.Measure], {
      ...(complete_meaning?.[id] === undefined ? {} : { complete_meaning: complete_meaning[id] }),
      ...(reading === undefined ? {} : { reading }),
    })),
  } as unknown as ObligationList;
}

/** One element of a text subject: its rendered text, and optionally what else the collector records. */
export type TextElSpec = {
  readonly text: string;
  /** `text_content` (default: the rendered text). A differing value models hidden text. */
  readonly text_content?: string;
  /** Explicit `document_order` (default: the element's position in the builder's insertion walk). */
  readonly order?: number;
  /** Per container subject, the indexes of its elements that contain this one; overrides the default. */
  readonly in?: Readonly<Record<string, readonly number[]>>;
  readonly facts?: Partial<Facts>;
  readonly aria?: string;
  readonly aria_truncated?: boolean;
  readonly key?: string;
  /** Write no `document_order` (an older collector). */
  readonly no_order?: boolean;
};
/**
 * A capture of the named text subjects. Every element records `scopes` for every subject in the capture: its own
 * subject at its own index (itself included), each subject listed in `contains[container]` as containing it (all
 * that container's indexes), and `[]` otherwise — unless its spec's `in` says otherwise. `document_order` follows the
 * insertion walk (subjects in object order, elements in list order) unless a spec gives `order`.
 */
export function textSnapshot(
  subjects: Readonly<Record<string, readonly TextElSpec[]>>,
  opts: { readonly contains?: Readonly<Record<string, readonly string[]>>; readonly fixture_id?: string; readonly state_id?: string; readonly extra?: readonly ObservedSubject[] } = {},
): Snapshot {
  const ids = Object.keys(subjects);
  const containersOf = (id: string) => Object.entries(opts.contains ?? {}).filter(([, inner]) => inner.includes(id)).map(([c]) => c);
  let walk = 0;
  const observed = ids.map((id) =>
    subject(
      id,
      (subjects[id] ?? []).map((spec, i) => {
        const scopes = Object.fromEntries(
          ids.map((n) => [n, spec.in?.[n] ?? (n === id ? [i] : containersOf(id).includes(n) ? (subjects[n] ?? []).map((_, j) => j) : [])]),
        );
        const order = spec.order ?? walk;
        walk += 1;
        const base = element({
          rect: rect(16, 100 + walk * 24, 343, 20),
          text: { text_content: spec.text_content ?? spec.text, rendered_text: spec.text },
          facts: facts(spec.facts ?? {}),
          ...(spec.key === undefined ? {} : { attributes: { [KEY_ATTRIBUTE]: spec.key } }),
        });
        return {
          ...base,
          scopes,
          ...(spec.no_order === true ? {} : { document_order: order }),
          ...(spec.aria === undefined ? {} : { aria_snapshot: spec.aria, aria_snapshot_truncated: spec.aria_truncated ?? false }),
        } as unknown as ObservedElement;
      }),
    ),
  );
  return snapshot({
    snapshot_id: `s-text-${"f".repeat(57)}`,
    state_id: opts.state_id ?? "default",
    manifest_ref: manifestRef({ fixture_id: opts.fixture_id ?? "faithful", state: opts.state_id ?? "default" }),
    subjects: [...observed, ...(opts.extra ?? [])],
  });
}
/** The header capture: the region's rendered text and its three parts, each inside it, in document order. */
export function headerSnapshot(region = "Read src/a.ts L1–400", parts: { readonly verb?: TextElSpec | null; readonly path?: TextElSpec | null; readonly range?: TextElSpec | null } = {}, extra: Readonly<Record<string, readonly TextElSpec[]>> = {}): Snapshot {
  const spec = (id: "verb" | "path" | "range", text: string): readonly TextElSpec[] => {
    const p = parts[id];
    return p === null ? [] : [p ?? { text }];
  };
  return textSnapshot(
    { header: [{ text: region }], verb: spec("verb", "Read"), path: spec("path", "src/a.ts"), range: spec("range", "L1–400"), ...extra },
    { contains: { header: ["verb", "path", "range", ...Object.keys(extra)] } },
  );
}

export type TextJudgeOptions = {
  readonly snapshots?: readonly Snapshot[];
  readonly readings?: Readonly<Record<string, string | undefined>>;
  readonly complete_meaning?: Readonly<Record<string, string>>;
  readonly binding?: unknown;
  readonly fixture_tables?: ScopedJudgeOptions["fixture_tables"];
};
/** Judge text-form rules through the production path (`judgeScoped`), T:C1 reading T_C1_READING by default. */
export function judgeText(rules: readonly Json[], opts: TextJudgeOptions = {}): ScopedJudgement {
  const cited = citedIds(rules as readonly TestClaim[]);
  const readings: Record<string, string | undefined> = Object.fromEntries(cited.map((id) => [id, id === "T:C1" ? T_C1_READING : undefined]));
  return judgeScoped(rules, {
    snapshots: opts.snapshots ?? [headerSnapshot()],
    binding: opts.binding ?? textBinding(),
    obligations: textObligations({ ...readings, ...(opts.readings ?? {}) }, opts.complete_meaning),
    ...(opts.fixture_tables === undefined ? {} : { fixture_tables: opts.fixture_tables }),
  });
}
/** `pass` / `fail` / the unverified reason of the one T:C1 instance (or `id`'s). */
export const textVerdict = (j: ScopedJudgement, id = "T:C1"): string => verdictOfScoped(rowOfScoped(j, id));
/** The refusals of one rule, by code. */
export const refusalCodes = (j: ScopedJudgement, rule_id: string): string[] => j.refusals.filter((r) => r.scope === RefusalScope.Rule && (r as { readonly rule_id?: string }).rule_id === rule_id).map((r) => r.code);
