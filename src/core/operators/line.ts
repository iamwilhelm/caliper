// NOTE SIS-1817 U6 / KTD11 / ADR-0094:D31 / ADR-0094:D37 / ADR-0094:D78 / ADR-0094:D79 — the line operator judges
// ONE scope element (the for_each projection hands it a scoped observation) over the parts that show, in LIST order
// (never sorted by x: a swapped pair must fail in order). It judges only the claims that cite its instance's clause
// (D37's expansion gives one instance per clause), so a broken claim moves only the rows of the clauses it cites. A
// claim with nothing to judge here is reported as `uncounted`, and the evaluator decides vacuity over every scope
// element and capture: a claim judged at 1280 but not at 320 is counted (KTD11). "Shows" is one predicate used
// everywhere, and occlusion is never part of it (ADR-0094:D31).
import { CoordinateFrame, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { ObservedElement, Rect, Snapshot } from "../schema/snapshot-schema";
import { px } from "./computed-style";
import { FitPartState, FitVerdictKind, gapsOf, judgeFit } from "./line-fit";
import { ClaimKind, LINE_CLAIMS, LineClaim, LineQuantity, parseLine, PartMarkKind, type ClaimParams, type Line, type LinePart } from "./line-shape";
import { invalid, satisfied, unavailable, violated, type OperatorOutcome } from "./outcome";
import type { OperatorObservation } from "./registry";

/** ADR-0094:D31 / ADR-0094:D78 — a part shows when it has a layout box, is CSS-visible and is not clipped by an ancestor. */
function shows({ facts }: ObservedElement): boolean | undefined {
  if (facts.css_visible === undefined || facts.clipped_by_ancestor === undefined) return undefined;
  return facts.has_layout_box && facts.css_visible && !facts.clipped_by_ancestor;
}

/** A part in one scope element: no element (a marked part only), showing, or present and hidden. */
enum PartAtKind {
  None = "none",
  Showing = "showing",
  Hidden = "hidden",
}
type PartAt = { readonly part: LinePart } & ({ readonly kind: PartAtKind.None } | { readonly kind: PartAtKind.Showing | PartAtKind.Hidden; readonly el: ObservedElement });

/** One claim in one scope element. */
enum ClaimResultKind {
  Holds = "holds",
  Fails = "fails",
  /** Nothing to judge here (ADR-0094:D79); counted toward vacuity across the instance. */
  Uncounted = "uncounted",
  Unjudged = "unjudged",
}
type ClaimResult =
  | { readonly kind: ClaimResultKind.Holds }
  | { readonly kind: ClaimResultKind.Uncounted }
  | { readonly kind: ClaimResultKind.Fails; readonly detail: string }
  | { readonly kind: ClaimResultKind.Unjudged; readonly reason: UnverifiedReason; readonly detail: string };

const holds: ClaimResult = { kind: ClaimResultKind.Holds };
const uncounted: ClaimResult = { kind: ClaimResultKind.Uncounted };
const fails = (detail: string): ClaimResult => ({ kind: ClaimResultKind.Fails, detail });
const unjudged = (reason: UnverifiedReason, detail: string): ClaimResult => ({ kind: ClaimResultKind.Unjudged, reason, detail });
const right = (r: Rect): number => r.x + r.width;
const n = (v: number): string => String(v);

/** What one claim sees in one scope element: the showing parts in list order, every part's state, the tolerance. */
type Scene = { readonly snapshot: Snapshot; readonly parts: readonly PartAt[]; readonly showing: readonly { readonly subject: string; readonly el: ObservedElement }[]; readonly tolerance: number };

const showingOf = (scene: Scene, subject: string): ObservedElement | undefined => scene.showing.find((s) => s.subject === subject)?.el;

function inOrder(scene: Scene): ClaimResult {
  if (scene.showing.length < 2) return uncounted;
  for (let i = 1; i < scene.showing.length; i++) {
    const prev = scene.showing[i - 1]!;
    const next = scene.showing[i]!;
    if (next.el.rect.x < right(prev.el.rect) - scene.tolerance) return fails(`"${next.subject}" starts at ${n(next.el.rect.x)}, before "${prev.subject}" ends at ${n(right(prev.el.rect))} (tolerance ${n(scene.tolerance)})`);
  }
  return holds;
}

function onOneLine(scene: Scene): ClaimResult {
  if (scene.showing.length === 0) return uncounted;
  const top = Math.max(...scene.showing.map((s) => s.el.rect.y));
  const bottom = Math.min(...scene.showing.map((s) => s.el.rect.y + s.el.rect.height));
  return bottom - top > 0 ? holds : fails(`the showing parts' vertical extents share no band of positive height (the lowest top is ${n(top)}, the highest bottom ${n(bottom)})`);
}

/** The one element a named subject resolves to in this scope element (the scope element itself is its own subject). */
function edgeElement(scene: Scene, subject: string): { readonly ok: true; readonly el: ObservedElement } | { readonly ok: false; readonly reason: UnverifiedReason; readonly detail: string } {
  const els = scene.snapshot.subjects.find((s) => s.semantic_id === subject)?.elements ?? [];
  const el = els[0];
  if (els.length > 1) return { ok: false, reason: UnverifiedReason.SubjectAmbiguous, detail: `"${subject}" resolves to ${els.length} elements in this scope element` };
  if (el === undefined) return { ok: false, reason: UnverifiedReason.SubjectMissing, detail: `"${subject}" resolves to no element in this scope element` };
  if (!el.facts.has_layout_box) return { ok: false, reason: UnverifiedReason.SubjectMissing, detail: `"${subject}" has no layout box` };
  if (el.frame !== CoordinateFrame.Viewport) return { ok: false, reason: UnverifiedReason.CapabilityUnsupported, detail: `"${subject}" was recorded in frame ${el.frame}` };
  return { ok: true, el };
}

function startsAt(scene: Scene, params: ClaimParams[LineClaim.StartsAt]): ClaimResult {
  const edge = edgeElement(scene, params.part);
  if (!edge.ok) return unjudged(edge.reason, edge.detail);
  const first = scene.showing[0];
  if (first === undefined) return uncounted;
  const off = Math.abs(first.el.rect.x - edge.el.rect.x);
  return off <= scene.tolerance ? holds : fails(`the first showing part "${first.subject}" starts at ${n(first.el.rect.x)}, ${n(off)}px from "${params.part}"'s left edge ${n(edge.el.rect.x)} (tolerance ${n(scene.tolerance)})`);
}

function evenGaps(scene: Scene): ClaimResult {
  if (scene.showing.length < 2) return uncounted;
  const gaps = gapsOf(scene.showing.map((s) => s.el.rect));
  const spread = Math.max(...gaps) - Math.min(...gaps);
  return spread <= scene.tolerance ? holds : fails(`the gaps between showing parts are ${gaps.map(n).join(", ")}; the largest and smallest differ by ${n(spread)} (tolerance ${n(scene.tolerance)})`);
}

function givesWay(scene: Scene, params: ClaimParams[LineClaim.GivesWay]): ClaimResult {
  const states = params.order.map((subject) => scene.parts.find((p) => p.part.subject === subject));
  const facts: { subject: string; cut: boolean; atFloor: boolean }[] = [];
  for (const p of states) {
    if (p === undefined) return unjudged(UnverifiedReason.ContractInvalid, "gives_way names a part outside the line");
    const floor = p.part.floor ?? 0;
    switch (p.kind) {
      case PartAtKind.None:
        facts.push({ subject: p.part.subject, cut: false, atFloor: true });
        break;
      case PartAtKind.Hidden:
        facts.push({ subject: p.part.subject, cut: true, atFloor: true });
        break;
      case PartAtKind.Showing: {
        // An unrecorded excess is not read as 0 (ADR-0094:D5): the part might be cut.
        const excess = p.el.overflow_x_excess_px;
        if (excess === undefined) return unjudged(UnverifiedReason.CapabilityUnsupported, `"${p.part.subject}" has no recorded horizontal overflow excess`);
        facts.push({ subject: p.part.subject, cut: excess > 0, atFloor: p.el.rect.width <= floor + scene.tolerance });
        break;
      }
    }
  }
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i]!;
    if (!f.cut) continue;
    const early = facts.slice(0, i).find((e) => !e.atFloor);
    if (early !== undefined) return fails(`"${f.subject}" is cut while "${early.subject}", earlier in \`order\`, is above its floor (tolerance ${n(scene.tolerance)})`);
  }
  return holds;
}

function equal(scene: Scene, params: ClaimParams[LineClaim.Equal]): ClaimResult {
  const named = params.parts.flatMap((subject) => {
    const el = showingOf(scene, subject);
    return el === undefined ? [] : [{ subject, el }];
  });
  if (named.length < 2) return uncounted;
  const values: { subject: string; value: number }[] = [];
  for (const { subject, el } of named) {
    switch (params.of) {
      case LineQuantity.Width:
        values.push({ subject, value: el.rect.width });
        break;
      case LineQuantity.Height:
        values.push({ subject, value: el.rect.height });
        break;
      case LineQuantity.FontSize: {
        const size = px(el.computed_style.font_size);
        if (size === undefined) return unjudged(UnverifiedReason.CapabilityUnsupported, `"${subject}"'s computed font size "${el.computed_style.font_size}" is not in px`);
        values.push({ subject, value: size });
        break;
      }
    }
  }
  const spread = Math.max(...values.map((v) => v.value)) - Math.min(...values.map((v) => v.value));
  return spread <= scene.tolerance ? holds : fails(`${params.of} of ${values.map((v) => `"${v.subject}" ${n(v.value)}`).join(", ")} differ by ${n(spread)} (tolerance ${n(scene.tolerance)})`);
}

function nearerThan(scene: Scene, params: ClaimParams[LineClaim.NearerThan]): ClaimResult {
  const gap = ([a, b]: readonly [string, string]): number | undefined => {
    const ea = showingOf(scene, a);
    const eb = showingOf(scene, b);
    return ea === undefined || eb === undefined ? undefined : eb.rect.x - right(ea.rect);
  };
  const near = gap(params.nearer);
  const far = gap(params.than);
  if (near === undefined || far === undefined) return uncounted;
  return near + scene.tolerance < far ? holds : fails(`the gap ${params.nearer.join("→")} (${n(near)}) plus the tolerance ${n(scene.tolerance)} is not less than the gap ${params.than.join("→")} (${n(far)})`);
}

function hidesOnlyWhenNotFit(scene: Scene, params: ClaimParams[LineClaim.HidesOnlyWhenNotFit]): ClaimResult {
  const within = edgeElement(scene, params.within);
  if (!within.ok) return unjudged(within.reason, within.detail);
  const judged = params.parts.map((subject) => {
    const p = scene.parts.find((x) => x.part.subject === subject);
    const state = p === undefined || p.kind === PartAtKind.None ? FitPartState.NoElement : p.kind === PartAtKind.Showing ? FitPartState.Showing : FitPartState.Hidden;
    return { subject, floor: p?.part.floor ?? 0, state };
  });
  const verdict = judgeFit({ within: within.el.boxes, showing: scene.showing.map((s) => s.el.rect), judged, tolerance: scene.tolerance });
  switch (verdict.kind) {
    case FitVerdictKind.Holds:
      return holds;
    case FitVerdictKind.Unmeasurable:
      return unjudged(UnverifiedReason.CapabilityUnsupported, verdict.detail);
    case FitVerdictKind.Fails:
      return fails(`${verdict.failures.map((f) => `"${f.subject}" is hidden while the room ${n(verdict.room)} holds it (floor plus gap plus tolerance ${n(f.need)})`).join("; ")} (ADR-0094:D80)`);
  }
}

function judgeClaim(scene: Scene, line: Line, claim: LineClaim): ClaimResult {
  const state = line.claims[claim];
  if (state.kind === ClaimKind.Unclaimed) return uncounted;
  switch (claim) {
    case LineClaim.InOrder:
      return inOrder(scene);
    case LineClaim.OnOneLine:
      return onOneLine(scene);
    case LineClaim.EvenGaps:
      return evenGaps(scene);
    case LineClaim.StartsAt: {
      const s = line.claims[LineClaim.StartsAt];
      return s.kind === ClaimKind.Claimed ? startsAt(scene, s.params) : uncounted;
    }
    case LineClaim.GivesWay: {
      const s = line.claims[LineClaim.GivesWay];
      return s.kind === ClaimKind.Claimed ? givesWay(scene, s.params) : uncounted;
    }
    case LineClaim.Equal: {
      const s = line.claims[LineClaim.Equal];
      return s.kind === ClaimKind.Claimed ? equal(scene, s.params) : uncounted;
    }
    case LineClaim.NearerThan: {
      const s = line.claims[LineClaim.NearerThan];
      return s.kind === ClaimKind.Claimed ? nearerThan(scene, s.params) : uncounted;
    }
    case LineClaim.HidesOnlyWhenNotFit: {
      const s = line.claims[LineClaim.HidesOnlyWhenNotFit];
      return s.kind === ClaimKind.Claimed ? hidesOnlyWhenNotFit(scene, s.params) : uncounted;
    }
  }
}

/** ADR-0094:D78 — each part in this scope element: at most one element; an unmarked part must have one. */
function partsIn(snapshot: Snapshot, line: Line): { readonly ok: true; readonly parts: readonly PartAt[] } | { readonly ok: false; readonly outcome: OperatorOutcome } {
  const out: PartAt[] = [];
  for (const part of line.parts) {
    const els = snapshot.subjects.find((s) => s.semantic_id === part.subject)?.elements ?? [];
    const el = els[0];
    if (els.length > 1) return { ok: false, outcome: unavailable(UnverifiedReason.SubjectAmbiguous, `line part "${part.subject}" resolves to ${els.length} elements in this scope element; a part is at most one (ADR-0094:D78)`) };
    if (el === undefined) {
      if (part.mark.kind === PartMarkKind.Unmarked) return { ok: false, outcome: unavailable(UnverifiedReason.SubjectMissing, `unmarked line part "${part.subject}" has no element in this scope element (ADR-0094:D78)`) };
      out.push({ part, kind: PartAtKind.None });
      continue;
    }
    if (el.frame !== CoordinateFrame.Viewport) return { ok: false, outcome: unavailable(UnverifiedReason.CapabilityUnsupported, `line part "${part.subject}" was recorded in frame ${el.frame}; the line is measured in the viewport frame`) };
    if (![el.rect.x, el.rect.y, el.rect.width, el.rect.height].every(Number.isFinite)) return { ok: false, outcome: unavailable(UnverifiedReason.CapabilityUnsupported, `line part "${part.subject}" has a non-finite rect`) };
    const showing = shows(el);
    if (showing === undefined) return { ok: false, outcome: unavailable(UnverifiedReason.CapabilityUnsupported, `line part "${part.subject}" lacks CSS visibility or clipping facts`) };
    out.push({ part, kind: showing ? PartAtKind.Showing : PartAtKind.Hidden, el });
  }
  return { ok: true, parts: out };
}

/** The line operator, over one scoped observation (a transition form's after snapshot when handed a pair). */
export function evaluateLine(rule: ResolvedRule, observation: OperatorObservation): OperatorOutcome {
  const parsed = parseLine(rule.expected.line);
  if (!parsed.ok) return invalid(`line@1: ${parsed.error.map((p) => p.detail).join("; ")}`);
  const line = parsed.value;
  const tolerance = rule.expected.tolerance;
  if (tolerance === undefined || tolerance < 0) return invalid("line@1 needs `expected.tolerance`, CSS px, 0 or more");
  const clause = rule.source_obligation_id;
  // ADR-0094:D37 — this instance judges only the claims that cite its clause.
  const claims = LINE_CLAIMS.filter((c) => {
    const s = line.claims[c];
    return s.kind === ClaimKind.Claimed && clause !== undefined && s.params.cites.includes(clause);
  });
  if (claims.length === 0) return invalid(`line@1: no claim of rule ${rule.rule_id} cites clause ${clause ?? "(none)"}`);
  const expected = { claims, tolerance };
  const snapshot = observation.kind === "transition" ? observation.after : observation.snapshot;
  // ADR-0094:D76 — a marked part names how many scope elements of the capture it is present in; the for_each
  // projection counts it over the whole capture, since this observation sees one scope element.
  for (const part of line.parts) {
    if (part.mark.kind !== PartMarkKind.WhereItShows) continue;
    const present = observation.scope_presence?.[part.subject];
    if (present === undefined) return invalid(`line@1: no scope presence was counted for marked part "${part.subject}" (a line rule is judged inside a for_each scope)`);
    if (present === 0) return unavailable(UnverifiedReason.SubjectMissing, `marked part "${part.subject}" is present in no scope element of this capture; a judged set of zero is never a pass (ADR-0094:D61)`);
    // NOTE SIS-1820 KTD8 — a whole-line violation fails every claim this instance judges, as its detail says.
    if (present !== part.mark.count) return violated(expected, { part: part.subject, present }, `${claims.join(", ")}: marked part "${part.subject}" is present in ${present} scope elements of this capture; its mark names count ${part.mark.count} (ADR-0094:D76)`, claims);
  }
  const resolved = partsIn(snapshot, line);
  if (!resolved.ok) return resolved.outcome;
  // ADR-0094:D78 — an unmarked part that is present and does not show fails every claim judged here.
  const hidden = resolved.parts.filter((p) => p.kind === PartAtKind.Hidden && p.part.mark.kind === PartMarkKind.Unmarked);
  if (hidden.length > 0) {
    const facts = hidden.map((p) => (p.kind === PartAtKind.Hidden ? `"${p.part.subject}" (has_layout_box=${p.el.facts.has_layout_box}, css_visible=${p.el.facts.css_visible}, clipped_by_ancestor=${p.el.facts.clipped_by_ancestor})` : ""));
    return violated(expected, { hidden: hidden.map((p) => p.part.subject) }, `${claims.join(", ")}: unmarked part(s) ${facts.join(", ")} are present and do not show (ADR-0094:D31 / ADR-0094:D78)`, claims);
  }
  const showing = resolved.parts.flatMap((p) => (p.kind === PartAtKind.Showing ? [{ subject: p.part.subject, el: p.el }] : []));
  const scene: Scene = { snapshot, parts: resolved.parts, showing, tolerance };
  const results = claims.map((claim) => ({ claim, result: judgeClaim(scene, line, claim) }));
  const failed = results.filter((r) => r.result.kind === ClaimResultKind.Fails);
  const failing = failed.flatMap(({ claim, result }) => (result.kind === ClaimResultKind.Fails ? [`${claim}: ${result.detail}`] : []));
  if (failing.length > 0) return violated(expected, { failing }, failing.join("; "), failed.map((r) => r.claim));
  const unknown = results.find((r) => r.result.kind === ClaimResultKind.Unjudged);
  if (unknown !== undefined && unknown.result.kind === ClaimResultKind.Unjudged) return unavailable(unknown.result.reason, `${unknown.claim}: ${unknown.result.detail}`);
  const notCounted = results.filter((r) => r.result.kind === ClaimResultKind.Uncounted).map((r) => r.claim);
  const observed = { showing: showing.map((s) => s.subject) };
  return notCounted.length === 0 ? satisfied(expected, observed) : { ...satisfied(expected, observed), uncounted: notCounted } as OperatorOutcome;
}
