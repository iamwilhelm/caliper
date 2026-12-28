// NOTE SIS-1819 U5 / ADR-0094:D84 / ADR-0094:D87 — closed-outline@1: a region holds these parts, in this order, and
// nothing else. Everything is read from recorded facts (ADR-0094:D1): containment from SIS-1817's composed-tree
// membership (`scopes`, KTD4), order from `document_order`, text from `rendered_text`. The checks run in a fixed order
// so a failure to read is never folded into a pass (ADR-0094:D5): resolve every element, then containment, nesting,
// document order, each part's own match, and last the region's text as the parts' texts in list order with at most one
// space between consecutive parts. The 2026-11-25 false pass (text added between parts) fails at that last step.
import { UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { ObservedElement } from "../schema/snapshot-schema";
import { MatchMode, normalizeText, stringEnds, numberEnds } from "../text/match";
import { judgeMatch, renderedText, snapshotOf, soleElement, elementsOf } from "../text/text-values";
import { OutlinePartKind, parseOutline, partName, type OutlinePart } from "../text/text-shape";
import { NOTHING_ELSE, claimsOf, outlinePartClaim } from "../edits/claims";
import { PartMarkKind } from "./line-shape";
import { textVisibilityIssue } from "./named-region-text";
import { invalid, OutcomeKind, satisfied, unavailable, violated, type OperatorOutcome } from "./outcome";
import type { OperatorObservation } from "./registry";

/** One listed part with what the capture gives it: an element part's element and text, or a text piece. */
type Placed =
  | { readonly kind: OutlinePartKind.Element; readonly part: Extract<OutlinePart, { kind: OutlinePartKind.Element }>; readonly index: number; readonly el: ObservedElement; readonly text: string }
  | { readonly kind: OutlinePartKind.Piece; readonly part: Extract<OutlinePart, { kind: OutlinePartKind.Piece }>; readonly index: number };

/** Whether `inner` sits inside an element of `outer` that `outerEl` is: its membership in `outer` holds all of outerEl's. */
const inside = (inner: ObservedElement, outerEl: ObservedElement, outer: string): boolean | undefined => {
  const mine = inner.scopes?.[outer];
  const theirs = outerEl.scopes?.[outer];
  if (mine === undefined || theirs === undefined) return undefined;
  return theirs.length > 0 && theirs.every((i) => mine.includes(i));
};

/** Offsets reachable after matching one more part of the normalized region.
 * Only the start offset matters to the next part. Merge equivalent paths before
 * visiting it, including the optional single space between parts (ADR-0094:D84).
 * Never resolve a later value when no path reaches it. */
function split(region: string, placed: readonly Placed[], obs: OperatorObservation, wild?: number): { readonly ok: true } | { readonly ok: false; readonly at: number; readonly part: number } | { readonly ok: "stopped"; readonly outcome: OperatorOutcome } {
  const n = region.length;
  let starts = new Set([0]);
  let furthest = { at: 0, part: 0 };
  for (const [k, p] of placed.entries()) {
    const last = k + 1 === placed.length;
    const ends = new Set<number>();
    const add = (end: number) => {
      ends.add(end);
      if (!last && region[end] === " ") ends.add(end + 1);
    };
    if (p.kind === OutlinePartKind.Element) {
      for (const pos of starts) if (region.startsWith(p.text, pos)) add(pos + p.text.length);
    } else {
      const match = p.part.match;
      if (k === wild || match.mode === MatchMode.SomeText) {
        // SIS-1820 KTD8 — the piece under test also permits an empty segment.
        let first = n + 1;
        for (const pos of starts) first = Math.min(first, pos);
        if (k !== wild) first += region[first] === " " ? 2 : 1;
        if (first <= n) for (let end = last ? n : first; end <= n; end++) add(end);
      } else if (last && starts.size <= 2) {
        // Keep a 10,000-number gutter linear even after an optional space.
        for (const start of starts) {
          const result = judgeMatch(match, region.slice(start), obs);
          if (!result.ok) return { ok: "stopped", outcome: result.error };
          if (result.value.matched) add(n);
        }
      } else {
        const probe = judgeMatch(match, "", obs);
        if (!probe.ok) return { ok: "stopped", outcome: probe.error };
        const expected = probe.value.value;
        const accept = (end: number) => { if (!last || end === n) add(end); };
        if (match.mode === MatchMode.Numbers && Array.isArray(expected)) {
          numberEnds(region, starts, expected, accept);
        } else if (match.mode !== MatchMode.Numbers && typeof expected === "string") {
          stringEnds(region, starts, match.mode, expected, accept);
        } else throw Error("unexpected validated text value");
      }
    }
    if (!ends.size) return { ok: false, ...furthest };
    for (const at of ends) if (at >= furthest.at) furthest = { at, part: k + 1 };
    starts = ends;
  }
  return starts.has(n) ? { ok: true } : { ok: false, ...furthest };
}

export function evaluateClosedOutline(rule: ResolvedRule, observation: OperatorObservation): OperatorOutcome {
  const parsed = parseOutline(rule.expected.outline);
  if (!parsed.ok) return invalid(`closed-outline@1: ${parsed.error.map((p) => `${p.where}: ${p.detail}`).join("; ")}`);
  const outline = parsed.value.body;
  const cap = rule.capability_required;
  const snap = snapshotOf(observation);
  const expected = { outline: rule.expected.outline, capability: cap };

  const regionEl = soleElement(snap, outline.of);
  if (!regionEl.ok) return regionEl.error;
  // NOTE SIS-1820 KTD8 — a region that does not show fails every claim of the outline (as a whole-line violation
  // does); a part that does not show, or a marked part's wrong count, fails that part.
  const allClaims = claimsOf(rule);
  const failing = (outcome: OperatorOutcome, claims: readonly string[]): OperatorOutcome => (outcome.kind === OutcomeKind.Violated ? { ...outcome, failed_claims: claims } : outcome);
  const regionIssue = textVisibilityIssue(regionEl.value.facts, cap, `"${outline.of}"`, expected);
  if (regionIssue) return failing(regionIssue, allClaims);
  const regionRaw = renderedText(regionEl.value, outline.of);
  if (!regionRaw.ok) return regionRaw.error;
  const region = normalizeText(regionRaw.value);

  // Resolve every part. A marked part that is absent or does not show contributes no text (ADR-0094:D84 / D78).
  const placed: Placed[] = [];
  for (const [index, part] of outline.parts.entries()) {
    if (part.kind === OutlinePartKind.Piece) {
      placed.push({ kind: OutlinePartKind.Piece, part, index });
      continue;
    }
    const marked = part.mark.kind === PartMarkKind.WhereItShows;
    if (part.mark.kind === PartMarkKind.WhereItShows) {
      // ADR-0094:D76 — under for_each a marked part names how many scope elements of the capture it is present in.
      const present = observation.scope_presence?.[part.subject];
      if (present !== undefined && present !== part.mark.count) return violated(expected, { part: part.subject, present }, `marked part "${part.subject}" is present in ${present} scope elements of this capture; its mark names count ${part.mark.count} (ADR-0094:D76)`, [outlinePartClaim(part, index)]);
    }
    const els = elementsOf(snap, part.subject);
    if (!els.ok) return els.error;
    if (els.value.length > 1) return unavailable(UnverifiedReason.SubjectAmbiguous, `part "${part.subject}" resolved ${els.value.length} elements; a part is one element`);
    const el = els.value[0];
    if (el === undefined) {
      if (marked) continue;
      return unavailable(UnverifiedReason.SubjectMissing, `part "${part.subject}" resolved no element; an unmarked part must be present (ADR-0094:D84)`);
    }
    const issue = textVisibilityIssue(el.facts, cap, `"${part.subject}"`, expected);
    if (issue) {
      if (marked && issue.kind === OutcomeKind.Violated) continue;
      return failing(issue, [outlinePartClaim(part, index)]);
    }
    const text = renderedText(el, part.subject);
    if (!text.ok) return text.error;
    placed.push({ kind: OutlinePartKind.Element, part, index, el, text: normalizeText(text.value) });
  }
  const elementParts = placed.flatMap((p) => (p.kind === OutlinePartKind.Element ? [p] : []));

  // NOTE SIS-1820 KTD8 / ADR-0094:D111 — judging goes on past the first violation, so the violation can name every
  // part whose match fails, each element part outside the region, each part found out of order, and `nothing-else`.
  // The FIRST violation's `observed` and `detail` are returned exactly as before, so no verdict or row changes; a
  // later step that cannot read (unavailable) ends the collecting and returns the violation found so far, as the
  // early return did.
  const found: { readonly observed: unknown; readonly detail: string; readonly claim: string }[] = [];
  const decided = (): OperatorOutcome | undefined => {
    const first = found[0];
    return first === undefined ? undefined : violated(expected, first.observed, first.detail, [...new Set(found.map((f) => f.claim))]);
  };
  const stop = (outcome: OperatorOutcome): OperatorOutcome => decided() ?? outcome;
  // Containment in the composed tree (as D75): every element part inside the region.
  for (const p of elementParts) {
    const within = inside(p.el, regionEl.value, outline.of);
    if (within === undefined) return stop(unavailable(UnverifiedReason.SubjectMissing, `the snapshot records no membership in "${outline.of}" for part "${p.part.subject}" (collector "6" records it for the subjects a text form names)`));
    if (!within) found.push({ observed: { outside: p.part.subject }, detail: `part "${p.part.subject}" is not inside region "${outline.of}" (ADR-0094:D84)`, claim: outlinePartClaim(p.part, p.index) });
  }
  // No part contains another: such a capture cannot say which text is whose.
  for (const p of elementParts) {
    for (const q of elementParts) {
      if (p === q) continue;
      const within = inside(q.el, p.el, p.part.subject);
      if (within === undefined) return stop(unavailable(UnverifiedReason.SubjectMissing, `the snapshot records no membership in "${p.part.subject}" for part "${q.part.subject}"`));
      if (within) return stop(unavailable(UnverifiedReason.SubjectAmbiguous, `part "${q.part.subject}" sits inside part "${p.part.subject}"; parts of a closed outline do not contain one another (ADR-0094:D84)`));
    }
  }
  // Document order, as listed.
  for (const [i, p] of elementParts.entries()) {
    if (p.el.document_order === undefined) return stop(unavailable(UnverifiedReason.SubjectMissing, `part "${p.part.subject}" has no recorded document_order (collector "6" records it)`));
    const prev = elementParts[i - 1];
    if (prev !== undefined && (prev.el.document_order ?? -1) >= p.el.document_order) found.push({ observed: { order: elementParts.map((x) => [x.part.subject, x.el.document_order]) }, detail: `part "${p.part.subject}" comes before part "${prev.part.subject}" in document order; the outline lists it after (ADR-0094:D84)`, claim: outlinePartClaim(p.part, p.index) });
  }
  // A part outside the region or out of order already leaves the region's text unsplittable, so the split below
  // would blame `nothing-else` for it; it runs only when every element part is in place.
  const misplaced = found.length > 0;
  // Each element part's own text against its mode.
  for (const p of elementParts) {
    const m = judgeMatch(p.part.match, p.text, observation);
    if (!m.ok) return stop(m.error);
    if (!m.value.matched) found.push({ observed: { part: p.part.subject, text: m.value.text }, detail: `${partName(p.part, p.index)} reads ${JSON.stringify(m.value.text)}, which does not match \`${p.part.match.mode}\`${m.value.value === null ? "" : ` ${JSON.stringify(m.value.value)}`} (ADR-0094:D84)`, claim: outlinePartClaim(p.part, p.index) });
  }
  if (misplaced) return decided()!;
  // The region's text is exactly the parts' texts in order.
  const s = split(region, placed, observation);
  if (s.ok === "stopped") return stop(s.outcome);
  if (s.ok === true) return decided() ?? satisfied(expected, { text: region, parts: elementParts.map((p) => p.part.subject) });
  const rest = region.slice(s.at);
  const next = placed[s.part];
  const detail =
    next === undefined
      ? `region "${outline.of}" holds text after its last listed part: ${JSON.stringify(rest)} (ADR-0094:D84)`
      : `region "${outline.of}" text ${JSON.stringify(region)}: at ${JSON.stringify(rest)} the outline expects ${partName(next.part, next.index)}; text outside every listed part, or a part that does not match (ADR-0094:D84)`;
  found.push({ observed: { text: region }, detail, claim: splitBlame(region, placed, observation, next) });
  return decided()!;
}

/**
 * Which claim a failed split names (KTD8). Where the split stalls before a text piece, the piece's own match may be
 * what failed, or text may sit outside every part: the split is retried with that piece matching anything, and the
 * piece is blamed only when that retry splits. Every other stall is text outside every part, `nothing-else`.
 */
function splitBlame(region: string, placed: readonly Placed[], obs: OperatorObservation, next: Placed | undefined): string {
  if (next === undefined || next.kind !== OutlinePartKind.Piece) return NOTHING_ELSE;
  const retry = split(region, placed, obs, placed.indexOf(next));
  return retry.ok === true ? outlinePartClaim(next.part, next.index) : NOTHING_ELSE;
}
