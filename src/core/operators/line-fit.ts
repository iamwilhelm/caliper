// NOTE SIS-1817 U7 / ADR-0094:D44 / ADR-0094:D80 / ADR-0094:G10 — "hides only when it does not fit" as ONE fixed
// function of the scoped observation. The rule supplies only the parts it judges, `within` and the floors (plus the
// rule's tolerance); it writes no expression (ADR-0094:D-legacy-1), so a product cannot set the threshold it is judged
// against. The room is measured from where the line starts against `within`'s CONTENT box (the box the parts are laid
// out in; the padding box would count the padding as room and fail a part that correctly hides), and a hidden part
// needs the LARGEST gap between showing parts (the smallest would fail a part that may not fit). Nothing is rounded:
// a room of 47.6 against a need of 48 passes, and 48.0 fails.
import { BoxRecordKind } from "../enums";
import type { Rect } from "../schema/snapshot-schema";
import type { BoxesRecord } from "../schema/snapshot-schema";

/** A part the fits claim names, in one scope element. A part with no element is not judged (ADR-0094:D80). */
export enum FitPartState {
  NoElement = "no-element",
  Showing = "showing",
  Hidden = "hidden",
}
export type FitPart = { readonly subject: string; readonly floor: number; readonly state: FitPartState };

export enum FitVerdictKind {
  /** No hidden part the room would hold. */
  Holds = "holds",
  /** A hidden part the room would hold at its floor plus its gap plus the tolerance. */
  Fails = "fails",
  /** The room cannot be measured: a refused or unrecorded content box, or a gap that one showing part cannot give. */
  Unmeasurable = "unmeasurable",
}
export type FitVerdict =
  | { readonly kind: FitVerdictKind.Holds; readonly room: number }
  | { readonly kind: FitVerdictKind.Fails; readonly room: number; readonly failures: readonly { readonly subject: string; readonly need: number }[] }
  | { readonly kind: FitVerdictKind.Unmeasurable; readonly detail: string };

export type FitInput = {
  /** `within`'s boxes record (ADR-0094:D49), undefined when the collector recorded none. */
  readonly within: BoxesRecord | undefined;
  /** The rendered border boxes of the line's parts that show, in list order, after any flex shrinking. */
  readonly showing: readonly Rect[];
  readonly judged: readonly FitPart[];
  readonly tolerance: number;
};

/** Consecutive gaps between showing parts: the later part's left edge less the earlier part's right edge. */
export function gapsOf(showing: readonly Rect[]): readonly number[] {
  return showing.slice(1).map((r, i) => r.x - (showing[i]!.x + showing[i]!.width));
}

/** ADR-0094:D80's free room and verdict for one scope element at one capture. */
export function judgeFit(input: FitInput): FitVerdict {
  const box = input.within;
  if (box === undefined) return { kind: FitVerdictKind.Unmeasurable, detail: "`within` has no recorded content box (collector \"4\" records it)" };
  if (box.kind === BoxRecordKind.Refused) return { kind: FitVerdictKind.Unmeasurable, detail: `\`within\`'s content box was refused (${box.reason}: ${box.detail})` };
  const content = box.content_box;
  const gaps = gapsOf(input.showing);
  const first = input.showing[0];
  const start = first === undefined ? content.x : first.x;
  const widths = input.showing.reduce((sum, r) => sum + r.width, 0);
  const room = content.x + content.width - start - widths - gaps.reduce((sum, g) => sum + g, 0);
  const hidden = input.judged.filter((p) => p.state === FitPartState.Hidden);
  if (hidden.length === 0) return { kind: FitVerdictKind.Holds, room };
  // With exactly one showing part there is no gap to take, so the gap a hidden part needs is not measurable.
  if (input.showing.length === 1) return { kind: FitVerdictKind.Unmeasurable, detail: `part(s) ${hidden.map((p) => `"${p.subject}"`).join(", ")} are hidden beside exactly one showing part, so the gap they would need is not measurable (ADR-0094:D80)` };
  const gap = gaps.length === 0 ? 0 : Math.max(...gaps);
  const failures = hidden.flatMap((p) => {
    const need = p.floor + gap + input.tolerance;
    return room >= need ? [{ subject: p.subject, need }] : [];
  });
  return failures.length === 0 ? { kind: FitVerdictKind.Holds, room } : { kind: FitVerdictKind.Fails, room, failures };
}
