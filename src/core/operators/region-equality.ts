// NOTE SIS-1819 U5 / ADR-0094:D85 — region-equality@1: one region's rendered text equals the `is` regions' rendered
// texts in list order, read as ADR-0094:D84 reads them (NFC, whitespace collapsed), with one optional space between
// consecutive regions. Equality, never containment, and list order, never document order. A difference fails naming
// both texts, so a reader sees what the page shows and what it should.
import { UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import type { ObservedElement } from "../schema/snapshot-schema";
import { normalizeText } from "../text/match";
import { parseEquality } from "../text/text-shape";
import { renderedText, snapshotOf, soleElement } from "../text/text-values";
import { textVisibilityIssue } from "./named-region-text";
import { invalid, satisfied, unavailable, violated, type OperatorOutcome } from "./outcome";
import type { OperatorObservation } from "./registry";

/** Whether the texts, in order, with "" or " " between consecutive ones, spell exactly `whole`. */
function spells(whole: string, texts: readonly string[]): boolean {
  let pos = 0;
  for (const [i, t] of texts.entries()) {
    // A normalized text never starts with a space, so a space at a boundary can only be the gap.
    if (i > 0 && t !== "" && whole[pos] === " ") pos += 1;
    if (!whole.startsWith(t, pos)) return false;
    pos += t.length;
  }
  return pos === whole.length;
}

export function evaluateRegionEquality(rule: ResolvedRule, observation: OperatorObservation): OperatorOutcome {
  const parsed = parseEquality(rule.expected.equality);
  if (!parsed.ok) return invalid(`region-equality@1: ${parsed.error.map((p) => `${p.where}: ${p.detail}`).join("; ")}`);
  const { of, is } = parsed.value.body;
  const cap = rule.capability_required;
  const snap = snapshotOf(observation);
  const expected = { equality: rule.expected.equality, capability: cap };
  const read = (id: string): { el: ObservedElement; text: string } | OperatorOutcome => {
    const el = soleElement(snap, id);
    if (!el.ok) return el.error;
    const issue = textVisibilityIssue(el.value.facts, cap, `"${id}"`, expected);
    if (issue) return issue;
    const t = renderedText(el.value, id);
    return t.ok ? { el: el.value, text: normalizeText(t.value) } : t.error;
  };
  const whole = read(of);
  if ("kind" in whole) return whole;
  const parts: { id: string; el: ObservedElement; text: string }[] = [];
  for (const id of is) {
    const r = read(id);
    if ("kind" in r) return r;
    parts.push({ id, ...r });
  }
  // ADR-0094:D85 — none of the `is` regions contains another (the recorded composed-tree membership).
  for (const a of parts) {
    for (const b of parts) {
      if (a === b) continue;
      const mine = b.el.scopes?.[a.id];
      const theirs = a.el.scopes?.[a.id];
      if (mine === undefined || theirs === undefined) return unavailable(UnverifiedReason.SubjectMissing, `the snapshot records no membership in "${a.id}" for "${b.id}" (collector "6" records it for the subjects a text form names)`);
      if (theirs.length > 0 && theirs.every((i) => mine.includes(i))) return unavailable(UnverifiedReason.SubjectAmbiguous, `region "${b.id}" sits inside region "${a.id}"; the \`is\` regions do not contain one another (ADR-0094:D85)`);
    }
  }
  const texts = parts.map((p) => p.text);
  const observed = { [of]: whole.text, ...Object.fromEntries(parts.map((p) => [p.id, p.text])) };
  if (spells(whole.text, texts)) return satisfied(expected, observed);
  return violated(expected, observed, `region "${of}" reads ${JSON.stringify(whole.text)}; ${is.map((id) => `"${id}"`).join(" then ")} read ${JSON.stringify(texts.join(" "))} (ADR-0094:D85)`);
}
