// NOTE ADR-0094 D3 — numeric-range@1: a finite rendered measurement satisfies
// explicit inclusive/exclusive bounds in a named unit. Only RENDERED measurements
// exist (`rect.width`, `rect.height`, `overflow_x_excess_px`, `resolved_count`, and
// SIS-1815's vertical excess, content/padding boxes and contrast ratio, ADR-0094:D48–D50);
// there is no `computed.min_height` measurement, so the declared-44px-rendered-22px
// proxy (the `transformed` calibration case) is unrepresentable (R13/AC11). A
// measurement the collector did not record is `unavailable`, never 0 (IT2/R27).
// No rounding anywhere (KTD12).
import { BoxRecordKind, CardinalityKind, ContrastRecordKind, ObservationCapability, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { ObservedElement, ObservedSubject, Snapshot } from "../schema/snapshot-schema";
import { contrastRatio } from "./contrast";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { resolveSoleSubject } from "./subjects";

export enum Measurement {
  RectWidth = "rect.width",
  RectHeight = "rect.height",
  OverflowXExcessPx = "overflow_x_excess_px",
  ResolvedCount = "resolved_count",
  DrawnMarks = "drawn_marks",
  // SIS-1815 / ADR-0094:D48–D50 — the vertical excess, the content and padding boxes (the content edge
  // D44 computes free room from), and the contrast ratio. Each reads its own collector-4 record; a
  // snapshot without the record is `subject-missing`, a refused record `capability-unsupported`.
  OverflowYExcessPx = "overflow_y_excess_px",
  ContentBoxWidth = "content_box.width",
  ContentBoxHeight = "content_box.height",
  PaddingBoxWidth = "padding_box.width",
  PaddingBoxHeight = "padding_box.height",
  ContrastRatio = "contrast_ratio",
}

export const UNIT_FOR: Record<Measurement, "css-px" | "ratio" | "count"> = {
  [Measurement.RectWidth]: "css-px",
  [Measurement.RectHeight]: "css-px",
  [Measurement.OverflowXExcessPx]: "css-px",
  [Measurement.ResolvedCount]: "count",
  [Measurement.DrawnMarks]: "count",
  [Measurement.OverflowYExcessPx]: "css-px",
  [Measurement.ContentBoxWidth]: "css-px",
  [Measurement.ContentBoxHeight]: "css-px",
  [Measurement.PaddingBoxWidth]: "css-px",
  [Measurement.PaddingBoxHeight]: "css-px",
  [Measurement.ContrastRatio]: "ratio",
};

export function isMeasurement(m: unknown): m is Measurement {
  return typeof m === "string" && (Object.values(Measurement) as string[]).includes(m);
}

export function measurementCapability(measurement: Measurement): ObservationCapability {
  if (measurement === Measurement.ResolvedCount) return ObservationCapability.Presence;
  if (measurement === Measurement.DrawnMarks || measurement === Measurement.ContrastRatio) return ObservationCapability.CssVisible;
  return ObservationCapability.LayoutBox;
}

// NOTE SIS-1815 / plan-0648 KTD9 — a read is a value, not recorded, or unsupported with its reason. A
// refused record carries why it is not one number (ADR-0094:D49, D51); folding it into a non-finite
// number would lose that reason, and reading it as 0 would turn a refusal into a verdict.
type Read =
  | { readonly kind: "value"; readonly value: number; readonly colors?: { readonly foreground: string; readonly backdrop: string } }
  | { readonly kind: "not-recorded" }
  | { readonly kind: "unsupported"; readonly detail: string };

const valueOrMissing = (v: number | undefined): Read => (v === undefined ? { kind: "not-recorded" } : { kind: "value", value: v });

function readBox(measurement: Measurement, el: ObservedElement | undefined, box: "content_box" | "padding_box", side: "width" | "height"): Read {
  const record = el?.boxes;
  if (record === undefined) return { kind: "not-recorded" };
  switch (record.kind) {
    case BoxRecordKind.Refused:
      return { kind: "unsupported", detail: `${measurement}: the collector refused the boxes (${record.reason}): ${record.detail}` };
    case BoxRecordKind.Measured:
      return { kind: "value", value: record[box][side] };
  }
}

function readContrast(el: ObservedElement | undefined): Read {
  const record = el?.contrast;
  if (record === undefined) return { kind: "not-recorded" };
  switch (record.kind) {
    case ContrastRecordKind.Refused:
      return { kind: "unsupported", detail: `contrast_ratio: no one solid color is known behind the text (${record.reason}): ${record.detail}` };
    case ContrastRecordKind.Walked: {
      const c = contrastRatio(record.foreground, record.layers);
      return c.ok ? { kind: "value", value: c.ratio, colors: { foreground: c.foreground, backdrop: c.backdrop } } : { kind: "unsupported", detail: c.detail };
    }
  }
}

function read(measurement: Measurement, el: ObservedElement | undefined, subject: ObservedSubject): Read {
  switch (measurement) {
    case Measurement.RectWidth:
      return valueOrMissing(el?.rect.width);
    case Measurement.RectHeight:
      return valueOrMissing(el?.rect.height);
    case Measurement.OverflowXExcessPx:
      return valueOrMissing(el?.overflow_x_excess_px);
    case Measurement.DrawnMarks:
      return valueOrMissing(el?.drawn_marks);
    case Measurement.ResolvedCount:
      return valueOrMissing(subject.resolved_count);
    case Measurement.OverflowYExcessPx:
      return valueOrMissing(el?.overflow_y_excess_px);
    case Measurement.ContentBoxWidth:
      return readBox(measurement, el, "content_box", "width");
    case Measurement.ContentBoxHeight:
      return readBox(measurement, el, "content_box", "height");
    case Measurement.PaddingBoxWidth:
      return readBox(measurement, el, "padding_box", "width");
    case Measurement.PaddingBoxHeight:
      return readBox(measurement, el, "padding_box", "height");
    case Measurement.ContrastRatio:
      return readContrast(el);
  }
}

export type Bounds = Readonly<{ min?: number; max?: number; min_exclusive: boolean; max_exclusive: boolean; tolerance: number }>;

function within(value: number, b: Bounds): boolean {
  if (b.min !== undefined) {
    const lo = b.min - b.tolerance;
    if (b.min_exclusive ? !(value > lo) : !(value >= lo)) return false;
  }
  if (b.max !== undefined) {
    const hi = b.max + b.tolerance;
    if (b.max_exclusive ? !(value < hi) : !(value <= hi)) return false;
  }
  return true;
}

export function rangeProblem(rule: ResolvedRule): string | undefined {
  const e = rule.expected;
  if (!isMeasurement(e.measurement)) return (`"${String(e.measurement)}" is not a rendered measurement`);
  const measurement = e.measurement;
  if (e.unit !== UNIT_FOR[measurement]) return (`measurement ${measurement} is in ${UNIT_FOR[measurement]}, not ${String(e.unit)}`);
  if (typeof e.tolerance !== "number" || !(e.tolerance >= 0)) return ("tolerance must be a non-negative number");
  if (typeof e.min !== "number" && typeof e.max !== "number") return ("a range needs min and/or max");
  if (typeof e.min === "object" || typeof e.max === "object") return ("unresolved role_ref in bounds");
  if (rule.subjects.length !== 1) return "numeric-range needs exactly one subject";
  if (rule.subjects[0]?.cardinality.kind === CardinalityKind.Absent && measurement !== Measurement.ResolvedCount) return "an Absent subject has no rendered geometry to measure; use resolved_count";
  return undefined;
}

export type NumericValues = { values: number[]; colors: {foreground:string;backdrop:string}[] } | OperatorOutcome;

export function measureNumbers(rule: Pick<ResolvedRule, 'subjects'>, snapshot: Snapshot, measurement: Measurement): NumericValues {
  const resolved = resolveSoleSubject(rule, snapshot, "numeric-range", measurement === Measurement.ResolvedCount ? "count-only" : "allow");
  if (!resolved.ok) return resolved.error;
  const { cardinality, subject, elements } = resolved.value;

  if (cardinality.kind === CardinalityKind.Absent) {
    if (measurement !== Measurement.ResolvedCount) return invalid("an Absent subject has no rendered geometry to measure; use resolved_count");
    return { values: [subject.resolved_count], colors: [] };
  }

  const observations: number[] = [];
  const colors: { readonly foreground: string; readonly backdrop: string }[] = [];
  for (const el of measurement === Measurement.ResolvedCount ? [undefined] : elements) {
    const r = read(measurement, el, subject);
    if (r.kind === "not-recorded") return unavailable(UnverifiedReason.SubjectMissing, `${measurement} was not recorded for "${resolved.value.subject.semantic_id}"`);
    if (r.kind === "unsupported") return unavailable(UnverifiedReason.CapabilityUnsupported, `${r.detail} (subject "${resolved.value.subject.semantic_id}")`);
    if (!Number.isFinite(r.value)) return unavailable(UnverifiedReason.CapabilityUnsupported, `${measurement} for "${resolved.value.subject.semantic_id}" is not finite (${String(r.value)})`);
    observations.push(r.value);
    if (r.colors !== undefined) colors.push(r.colors);
  }
  return { values: observations, colors };
}

export function boundsOf(e: ResolvedRule["expected"]): Bounds {
  return {
    ...(typeof e.min === "number" ? { min: e.min } : {}),
    ...(typeof e.max === "number" ? { max: e.max } : {}),
    min_exclusive: e.min_exclusive === true,
    max_exclusive: e.max_exclusive === true,
    tolerance: e.tolerance!,
  };
}

export function compareNumbers(measurement: Measurement, bounds: Bounds, result: NumericValues): OperatorOutcome {
  if ("kind" in result) return result;
  const { values: observations, colors } = result;
  // NOTE `expected` carries only the bounds: unit and tolerance live on the row's own fields (R28).
  const expected = { ...(bounds.min !== undefined ? { min: bounds.min } : {}), ...(bounds.max !== undefined ? { max: bounds.max } : {}), ...(bounds.min_exclusive ? { min_exclusive: true } : {}), ...(bounds.max_exclusive ? { max_exclusive: true } : {}) };

  const failing = observations.filter((v) => !within(v, bounds));
  // A contrast observation also names the composited colors its ratio came from (ADR-0094:D50).
  const pair = colors.length === 0 ? {} : { contrast_colors: colors.length === 1 ? colors[0] : colors };
  const observed = observations.length === 1 ? { [measurement]: observations[0], ...pair } : { [measurement]: observations, ...pair };
  if (failing.length === 0) return satisfied(expected, observed);
  return violated(expected, observed, `${failing.length} of ${observations.length} element(s) outside the range: ${failing.join(", ")}`);
}

export function evaluateNumericRange(rule: ResolvedRule, snapshot: Snapshot): OperatorOutcome {
  const problem = rangeProblem(rule);
  if (problem) return invalid(problem);
  const measurement = rule.expected.measurement as Measurement;
  return compareNumbers(measurement, boundsOf(rule.expected), measureNumbers(rule, snapshot, measurement));
}
