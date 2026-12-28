// NOTE ADR-0094 D3/D5 — every closed set the verifier reasons about is an enum here,
// not a string union, so `switch` statements are exhaustiveness-checked and a
// new member cannot be added in one place and forgotten in another. This file
// is the single source for the vocabulary the contract schema, the evaluator,
// the collector, and the ledger all agree on. Adding an operator family means
// adding it HERE plus a faithful control and an intended-reason violating
// control (R12) — never by widening a type elsewhere.

/** The closed operator vocabulary (ADR-0094 D3). Unknown ids never execute (R11). */
export enum OperatorId {
  NumericRange = "numeric-range",
  ComputedStyle = "computed-style",
  SpatialRelation = "spatial-relation",
  ElementState = "element-state",
  NamedRegionText = "named-region-text",
  StableGeometry = "stable-geometry",
  AttributeTransition = "attribute-transition",
  PresenceTransition = "presence-transition",
  // NOTE SIS-1817 KTD2 / ADR-0094:D62 — the line rule (ADR-0094:D30, D77–D80) is a NEW operator id at version 1,
  // the standard path for a new form; no existing id changes meaning.
  Line = "line",
  // NOTE SIS-1819 KTD2 / ADR-0094:D34 / ADR-0094:D62 — the three text forms are three ids at version 1, not one `text`
  // id with a kind: each has its own version and conflict key, so a change to one form never moves another's
  // rule_sha256.
  ClosedOutline = "closed-outline",
  RegionEquality = "region-equality",
  AccessibilityOutline = "accessibility-outline",
  // SIS-1818 / ADR-0094:D73 — a region's boxes and text equal another state's capture at the same width and size.
  SameAs = "same-as",
}

/** Operator schema versions are strings so "1" and "1.0" cannot be conflated by coercion. */
export enum OperatorVersion {
  V1 = "1",
}

/** Verifier kinds from design-contract-evidence.md — `visual`/`temporal` are NOT kinds. */
export enum VerifierKind {
  Browser = "browser",
  Measure = "measure",
  Rendered = "rendered",
  Perceptual = "perceptual",
}

/** The three terminal dispositions (ADR-0094 D5). `not-applicable` is transported, never emitted. */
export enum Disposition {
  Pass = "pass",
  Fail = "fail",
  Unverified = "unverified",
}

/** Typed reasons an instance ends `unverified` (spec §5 d). Closed set. */
export enum UnverifiedReason {
  SubjectMissing = "subject-missing",
  SubjectAmbiguous = "subject-ambiguous",
  StateUnreachable = "state-unreachable",
  ReadinessTimeout = "readiness-timeout",
  ViewportMismatch = "viewport-mismatch",
  CapabilityUnsupported = "capability-unsupported",
  UnknownOperator = "unknown-operator",
  ContractInvalid = "contract-invalid",
  ConflictingExpectations = "conflicting-expectations",
  StaleArtifact = "stale-artifact",
  ProducerUnavailable = "producer-unavailable",
  ReviewerUnavailable = "reviewer-unavailable",
  // SIS-1341 outcome-matrix terminations (spec-0409 §4.3): each is a typed reason, never an
  // omission, so an error face that appeared for an unrecorded reason can be seen for what it is.
  /** An induced-fault row was observed under a state with no recorded, applied trigger (T14/IT4). */
  TriggerUnrecorded = "trigger-unrecorded",
  /** A healthy row was evaluated under a state whose setup applied a fault (T11/IT6). */
  ContaminatedState = "contaminated-state",
  /** A healthy row rendered but its declared closing asset was not delivered with the declared hash (T12/IT3). */
  ClosingEvidenceMissing = "closing-evidence-missing",
}

// ------------------------------------------------------------ SIS-1341 outcome matrix
// NOTE spec-0409 §4.1–§4.4 / KTD1–KTD5 — the vocabulary the outcome matrix reasons about. All
// closed: the classifier switches over them exhaustively, and a fourth outcome class or a
// "layout-crash" fault kind cannot be added in the schema and forgotten in the evaluator.

/** The declared outcome class of a matrix entry (R1). Declared by the author, never inferred from an observation (I1). */
export enum OutcomeClass {
  Healthy = "healthy",
  InducedFault = "induced-fault",
  InvalidInput = "invalid-input",
}

/** The fault a declared trigger induces (R7). Exactly the two the source names. */
export enum FaultKind {
  LayoutRejection = "layout-rejection",
  LayoutTimeout = "layout-timeout",
}

/**
 * How the evaluation session induces a declared fault (KTD2) — always on the request layer,
 * never on the authored source. The historical `_Worker is not a constructor` crash (an
 * init-script constructor throw) is deliberately NOT declarable: it is the undeclared
 * construction of blind case (i), and declaring it would let a fault row be credited on the
 * very failure the matrix exists to refuse credit for.
 */
export enum FaultMechanism {
  RouteFulfillStub = "route-fulfill-stub",
  RouteAbort = "route-abort",
}

/** Why an outcome row failed (spec §6 d). */
export enum FailureTag {
  /** The healthy path showed the error face with no recorded trigger (R12). */
  Ambient = "ambient",
  /** The trigger was applied but the figure rendered anyway (R16). */
  TriggerIneffective = "trigger-ineffective",
  /** The expected face appeared but a rule on it failed (T16/T18). */
  RuleViolation = "rule-violation",
}

/** Whether a piece of evidence can close a row (R19). */
export enum EvidenceClass {
  Closing = "closing",
  Supporting = "supporting",
}

/** The five substitutes for served-asset delivery that are recorded as supporting only (R19). */
export enum SupportingFamily {
  InjectedResult = "injected-result",
  FakeWorker = "fake-worker",
  SourceCompile = "source-compile",
  BuildCompletion = "build-completion",
  AssetUrlAssertion = "asset-url-assertion",
}

/** What a row's evidence depends on, as declared to the freshness owner (R25). */
export enum DependencyKind {
  ServedAsset = "served-asset",
  SourceFixture = "source-fixture",
  InvalidFixture = "invalid-fixture",
  Build = "build",
}

/**
 * SIS-1769 / ADR-0094:D9 — how a declared dependency reaches the page, which decides what closes its
 * healthy row: a `worker` asset closes on a Worker started from the delivered script (the SIS-1341
 * rule); a `module-script` asset, loaded as code on the main thread, closes on a script load of the
 * declared bytes plus the drawn, checked figure (ADR-0094:D10, D13). An observed asset that declares
 * none is a `worker` asset (`assetBoundary`), so every binding written before this field means what
 * it meant.
 */
export enum AssetBoundary {
  Worker = "worker",
  ModuleScript = "module-script",
}

/**
 * SIS-1769 KTD10 / ADR-0094:D18 — one read of a requested custom property: the computed value the
 * browser reported, or `missing` when it reported none (an empty string). Its own variant end to end,
 * so a property whose value is the TEXT "missing" is still a value and an empty answer never compares
 * as one.
 */
export enum CustomPropertyReadKind {
  Value = "value",
  Missing = "missing",
}

/**
 * SIS-1815 / ADR-0094:D49 — an element's content and padding boxes: measured, or a refusal in their
 * place. Each refusal is one D49 condition under which the bounding rect inset by the computed border and
 * padding is not the box the layout drew; a rule reading the boxes is then `capability-unsupported`.
 */
export enum BoxRecordKind {
  Measured = "measured",
  Refused = "refused",
}

export enum BoxRefusal {
  /** `getClientRects()` returned anything but one rect: an inline split across lines, `display: contents` or `none`. */
  NotOneFragment = "not-one-fragment",
  /** On an axis, the offset size exceeds the client size by more than the borders: space reserved for a scrollbar. */
  ScrollbarReserved = "scrollbar-reserved",
  /** The element or an ancestor has a `transform`, `rotate` or `scale` whose linear part is not the identity, or a `zoom` other than 1. */
  NonIdentityTransform = "non-identity-transform",
}

/**
 * SIS-1815 / ADR-0094:D50–D51 — an element's contrast observation: the backdrop walk's raw colors (the
 * core normalizes and composites them, KTD1), or the page-side reason no one solid color is known to be
 * behind its text. A refused record is never a number.
 */
export enum ContrastRecordKind {
  Walked = "walked",
  Refused = "refused",
}

/** One member per ADR-0094:D51 page-side condition, plus the two outcomes of its paint-stack sample. */
export enum ContrastRefusal {
  BackgroundImage = "background-image",
  PaintingPseudoElement = "painting-pseudo-element",
  NoOpaqueLayer = "no-opaque-layer",
  Compositing = "compositing",
  TextClipOrFill = "text-clip-or-fill",
  SvgElement = "svg-element",
  NotPainted = "not-painted",
  /** The sample found something that is not a walk layer painting behind the element. */
  ForeignPainter = "foreign-painter",
  /** The walk passed an `absolute`/`fixed` layer, which needs the sample, and the sample did not run. */
  PositionedUnsampled = "positioned-unsampled",
}

/** ADR-0094:D51 — whether the `elementsFromPoint` sample ran (the element's center on screen and in the paint stack). */
export enum ContrastSample {
  Ran = "ran",
  NotRun = "not-run",
}

/** The session event that witnessed an asset's delivery (KTD5) — Playwright's own event names. */
export enum DeliveryEvent {
  Response = "response",
  RequestFailed = "requestfailed",
}

/**
 * Setup steps a binding state may declare. Lives here (not beside the binding schema) so the
 * single-source rule above holds; `Fault` applies a binding-declared trigger through the CLI
 * (R8: the same setup vocabulary as navigate/viewport/harness — a state includes the fault by
 * declaration or not at all).
 */
export enum SetupStepKind {
  Navigate = "navigate",
  Viewport = "viewport",
  Harness = "harness",
  Fault = "fault",
  // SIS-1818 / ADR-0094:D67 — the page applies a fixture's named change through its page protocol.
  DataChange = "data-change",
  // SIS-1818 / ADR-0094:D71 — a declared subject is scrolled by a declared distance after arrival.
  Scroll = "scroll",
}

/** Every spatial/stable rule names its frame (R13); there is no implicit default. */
export enum CoordinateFrame {
  Viewport = "viewport",
  Page = "page",
}

/**
 * Declared subject cardinality (KTD17). `Absent` makes zero matches an OBSERVED
 * absence that an expected-absence rule can pass on; every other kind turns zero
 * matches into `subject-missing` (R20/IT3) so a vacuous pass has no path.
 */
export enum CardinalityKind {
  One = "one",
  AtLeastOne = "at-least-one",
  Exactly = "exactly",
  Absent = "absent",
}

export enum DiagnosticSeverity {
  Blocking = "blocking",
  Warning = "warning",
}

/** Evidence row freshness state, decided by SIS-1344's policy — never computed here (R49). */
export enum EvidenceState {
  Current = "current",
  Stale = "stale",
  Invalidated = "invalidated",
}

/** Whether the run consumed a caller-supplied manifest + freshness decision (KTD7). */
export enum Integration {
  Integrated = "integrated",
  Unverified = "unverified",
}

/** SIS-1344 freshness decision values (declared input, spec §5 e). */
export enum FreshnessDecision {
  Fresh = "fresh",
  Stale = "stale",
  Invalidated = "invalidated",
}

/** Rule-instance lifecycle (spec §6 S1–S7). Terminal states accept no event (IT8). */
export enum InstanceState {
  Pending = "pending",
  Validating = "validating",
  Collecting = "collecting",
  Evaluating = "evaluating",
  Pass = "pass",
  Fail = "fail",
  Unverified = "unverified",
}

/** Design-system viewport classes (Design System → Layout: one 768 breakpoint). */
export enum ViewportClass {
  Mobile = "mobile",
  Desktop = "desktop",
  Both = "both",
  Any = "any",
}

// NOTE test_writer (SIS-1816, CRPS-0649 U1) — declarations only. ADR-0094:D32's two words and ADR-0094:D55's
// text-size word as closed sets; their values are the source's words. `ViewportClass` stays the ROW label.
// `where` is a `Layout`, the literal `all`, or a list of layouts (the schema's job, not an enum member).
/** ADR-0094:D32 — the design system's layouts (one 768 css px breakpoint). */
export enum Layout {
  Mobile = "mobile",
  Desktop = "desktop",
}

/** ADR-0094:D32 — how much width can affect a promise. `by-layout` is the default. */
export enum WidthWord {
  Independent = "independent",
  ByLayout = "by-layout",
  ByWidth = "by-width",
}

/** ADR-0094:D55 — how much text size can affect a promise. `independent` is the default. */
export enum SizeWord {
  Independent = "independent",
  BySize = "by-size",
}

/** Observation capabilities a rule may require; the collector publishes which it establishes (R22). */
export enum ObservationCapability {
  Presence = "presence",
  LayoutBox = "layout-box",
  CssVisible = "css-visible",
  VisibleText = "visible-text",
  ClippingSimple = "clipping-simple",
  OcclusionSample = "occlusion-sample",
  OcclusionProof = "occlusion-proof",
}

/** Provenance kinds a profile role value may carry. There is deliberately NO `observed` kind (AC4). */
export enum ProvenanceKind {
  DesignSystem = "design-system",
  DesignBrief = "design-brief",
}
