// NOTE SIS-1816 U2 / KTD3 / KTD4 / KTD9 — the ONE projection of ADR-0094:D32's where + width words and
// ADR-0094:D55's text-size word. A clause and a rule may say where they apply in either form (the legacy
// `viewport` word, or `where` + `width` + `text_size`); every reader of a row label, a range or a capture need
// calls these functions, so no reader keeps its own switch over a viewport word and the two forms cannot be read
// two ways. Pure and total over decoded applicabilities: a shape the load hook refuses (both forms, neither, an
// empty `where`) still projects to a value here, because a refused rule still produces its rows
// (`unverified: contract-invalid`, ADR-0094:D60) and those rows need a label.
import { Layout, SizeWord, ViewportClass, WidthWord } from "../enums";
import type { Operands, RuleApplicability, Where } from "../dvl/operands";
import type { Binding } from "../schema/binding-schema";
import type { ObligationApplicability } from "../schema/obligations-schema";

/** The omitted state names only the default state. The explicit word all names every binding state. */
export function declaredStates(rule: Operands): "all" | readonly string[] {
  const { states, state } = rule.applicability;
  return states ?? [state ?? "default"];
}

export function ruleStatesOf(rule: Operands, binding: Binding): readonly string[] {
  const states = declaredStates(rule);
  return states === "all" ? binding.states.map(s => s.state_id) : [...new Set(states)];
}

export type Viewport = { readonly w: number; readonly h: number };

/** Where a clause or rule applies (a set of layouts) and how much width and text size can affect it. */
export type Scope = { readonly layouts: readonly Layout[]; readonly width: WidthWord; readonly text_size: SizeWord };

/** A capture is identified by its viewport and its text size (ADR-0094:D54). */
export type CaptureKey = { readonly viewport: Viewport; readonly text_size_px: number };

/** The contract's lists (ADR-0094:D32 widths, ADR-0094:D53 text sizes). Absent = the contract lists none. */
export type ContractLists = { readonly widths?: readonly number[]; readonly text_sizes?: readonly number[] };

/** The captures an instance needs, and how many of them must exist before it may close (KTD9). */
/**
 * NOTE review i-irr6: `sizes` (the text sizes the size word asks for) rides beside `keys` because `keys` can be empty
 * (no widths list and no requested viewport in range) while a `by-size` row still needs every listed size.
 */
export type Need = { readonly keys: readonly CaptureKey[]; readonly sizes: readonly number[]; readonly minimum: number };

/** The design system's one breakpoint (Design System → Layout; profile role `breakpoint-mobile-max`). */
export const MOBILE_BREAKPOINT_PX = 768;

/** ADR-0094:D55 — the size every capture is taken at unless a `by-size` need asks for more. */
export const DEFAULT_TEXT_SIZE_PX = 16;

/** Layout order everywhere: mobile first, as `classesOf(both)` has always listed its rows. */
const EVERY_LAYOUT: readonly Layout[] = [Layout.Mobile, Layout.Desktop];

const WIDTH_STRENGTH: Readonly<Record<WidthWord, number>> = { [WidthWord.Independent]: 0, [WidthWord.ByLayout]: 1, [WidthWord.ByWidth]: 2 };
const SIZE_STRENGTH: Readonly<Record<SizeWord, number>> = { [SizeWord.Independent]: 0, [SizeWord.BySize]: 1 };

/** `where` as a set of layouts, in mobile-first order; repeats collapse here and are refused by the hook. */
function layoutsOfWhere(where: Where): readonly Layout[] {
  if (where === "all") return EVERY_LAYOUT;
  const named: readonly Layout[] = Array.isArray(where) ? where : [where];
  return EVERY_LAYOUT.filter((l) => named.includes(l));
}

/** ADR-0094:D32's aliases: `mobile`/`desktop` = that layout + by-layout, `both` = all + by-layout, `any` = all + independent. */
function scopeOfLegacy(viewport: ViewportClass): Scope {
  switch (viewport) {
    case ViewportClass.Mobile:
      return { layouts: [Layout.Mobile], width: WidthWord.ByLayout, text_size: SizeWord.Independent };
    case ViewportClass.Desktop:
      return { layouts: [Layout.Desktop], width: WidthWord.ByLayout, text_size: SizeWord.Independent };
    case ViewportClass.Both:
      return { layouts: EVERY_LAYOUT, width: WidthWord.ByLayout, text_size: SizeWord.Independent };
    case ViewportClass.Any:
      return { layouts: EVERY_LAYOUT, width: WidthWord.Independent, text_size: SizeWord.Independent };
  }
}

/**
 * Either form, legacy words read through ADR-0094:D32's aliases. The legacy word wins when a file wrote both
 * (the hook refuses that shape; its rows still need a reading). Neither word reads as no layout, so a refused
 * rule's range is empty and it can never be judged on a capture.
 */
export function scopeOf(applicability: RuleApplicability | ObligationApplicability): Scope {
  if (applicability.viewport !== undefined) return scopeOfLegacy(applicability.viewport);
  return {
    layouts: applicability.where === undefined ? [] : layoutsOfWhere(applicability.where),
    width: applicability.width ?? WidthWord.ByLayout,
    text_size: applicability.text_size ?? SizeWord.Independent,
  };
}

const coversEveryLayout = (layouts: readonly Layout[]): boolean => EVERY_LAYOUT.every((l) => layouts.includes(l));

function classOfLayout(layout: Layout): ViewportClass {
  switch (layout) {
    case Layout.Mobile:
      return ViewportClass.Mobile;
    case Layout.Desktop:
      return ViewportClass.Desktop;
  }
}

/**
 * The row labels a list's applicability yields (ADR-0094:D37 keeps the row shape): one `any` row for an
 * every-layout `independent` clause, one row per layout otherwise. So `both` → mobile + desktop, `any` → any,
 * and a retrofitted `all` + `independent` row keeps the `any` label its stored judgments are keyed by. A
 * `by-width` clause is still one row per layout, never one per width.
 */
export function rowClassesOf(applicability: RuleApplicability | ObligationApplicability): readonly ViewportClass[] {
  const scope = scopeOf(applicability);
  if (coversEveryLayout(scope.layouts) && scope.width === WidthWord.Independent) return [ViewportClass.Any];
  return scope.layouts.map(classOfLayout);
}

/**
 * The one label a routed or transported row carries (it is not split per layout): `both` for every layout at
 * by-layout or by-width, `any` for every layout at independent, the layout otherwise. An empty range (a shape
 * the hook refuses) reads as `any`, the label that claims no particular layout.
 */
export function rowLabelOf(scope: Scope): ViewportClass {
  if (coversEveryLayout(scope.layouts)) return scope.width === WidthWord.Independent ? ViewportClass.Any : ViewportClass.Both;
  const only = scope.layouts[0];
  return only === undefined ? ViewportClass.Any : classOfLayout(only);
}

/** The layouts a row label covers: a layout row its layout, a `both` or `any` row every layout. */
export function layoutsOfRow(row: ViewportClass): readonly Layout[] {
  switch (row) {
    case ViewportClass.Mobile:
      return [Layout.Mobile];
    case ViewportClass.Desktop:
      return [Layout.Desktop];
    case ViewportClass.Both:
    case ViewportClass.Any:
      return EVERY_LAYOUT;
  }
}

/** ADR-0094:D56 — a capture's layout is the one its css px width names, at every text size. */
export function layoutOfWidth(width: number): Layout {
  return width < MOBILE_BREAKPOINT_PX ? Layout.Mobile : Layout.Desktop;
}

/** ADR-0094:D58 — a layout's one width, at its default height. Never "the first listed width" (ADR-0094:PA-9). */
export function defaultViewportOf(layout: Layout): Viewport {
  switch (layout) {
    case Layout.Mobile:
      return { w: 375, h: 812 };
    case Layout.Desktop:
      return { w: 1280, h: 720 };
  }
}

/**
 * KTD4 — an instance's range is the overlap of the rule's and the clause's layouts; its width and size words are
 * the stronger of each (independent < by-layout < by-width; independent < by-size). The rule's stated need is
 * never weakened by its clause (ADR-0094:D5), and a clause's need is never weakened by a rule written against it:
 * a `by-layout` rule cannot close a `by-width` row on two widths.
 */
export function effectiveWords(rule: Scope, clause: Scope): Scope {
  return {
    layouts: EVERY_LAYOUT.filter((l) => rule.layouts.includes(l) && clause.layouts.includes(l)),
    width: WIDTH_STRENGTH[rule.width] >= WIDTH_STRENGTH[clause.width] ? rule.width : clause.width,
    text_size: SIZE_STRENGTH[rule.text_size] >= SIZE_STRENGTH[clause.text_size] ? rule.text_size : clause.text_size,
  };
}

export const viewportName = (v: Viewport): string => `${v.w}x${v.h}`;

/** The viewports a width word asks for in `range`, before the requested ones are added (KTD9). */
function plannedViewports(scope: Scope, range: readonly Layout[], lists: ContractLists, requested: readonly Viewport[]): readonly Viewport[] {
  const inRange = (v: Viewport): boolean => range.includes(layoutOfWidth(v.w));
  // ADR-0094:D59 — with no widths list, the widths are the requested viewports in range, as before the list existed.
  if (lists.widths === undefined) return requested.filter(inRange);
  switch (scope.width) {
    case WidthWord.ByWidth:
      // ADR-0094:D58 — a listed width is captured at its layout's default height.
      return lists.widths.map((w) => ({ w, h: defaultViewportOf(layoutOfWidth(w)).h })).filter(inRange);
    case WidthWord.ByLayout:
    case WidthWord.Independent:
      return range.map(defaultViewportOf);
  }
}

/**
 * KTD9 — the capture keys an instance with this (effective) scope needs on the row `row`, and how many must exist
 * before it may close. `by-layout` and `by-width` need every key, the requested viewports in range included
 * (ADR-0094:D26: a requested width with no capture is never borrowed from another); `independent` closes on one
 * capture in range (ADR-0094:D32). `by-size` needs every listed text size at each of those widths; any other word
 * needs 16 only (ADR-0094:D55). The planner and the evaluator both read this, so no instance is planned into a
 * permanent `unverified`.
 */
export function needsOf(scope: Scope, row: ViewportClass, lists: ContractLists, requested: readonly Viewport[]): Need {
  const range = layoutsOfRow(row).filter((l) => scope.layouts.includes(l));
  const inRange = (v: Viewport): boolean => range.includes(layoutOfWidth(v.w));
  const extra = scope.width === WidthWord.Independent || lists.widths === undefined ? [] : requested.filter(inRange);
  const seen = new Set<string>();
  const viewports: Viewport[] = [];
  for (const v of [...plannedViewports(scope, range, lists, requested), ...extra]) {
    if (seen.has(viewportName(v))) continue;
    seen.add(viewportName(v));
    viewports.push(v);
  }
  const sizes = scope.text_size === SizeWord.BySize && lists.text_sizes !== undefined ? [...new Set(lists.text_sizes)] : [DEFAULT_TEXT_SIZE_PX];
  const keys = viewports.flatMap((viewport) => sizes.map((text_size_px) => ({ viewport, text_size_px })));
  // `independent` width needs one capture in range per listed size (any width answers a size), and one capture even
  // when no key could be planned (its state's capture decides). Review i-evs1: the minimum was 1 under `by-size` too.
  return { keys, sizes, minimum: scope.width === WidthWord.Independent ? Math.max(1, new Set(keys.map((k) => k.text_size_px)).size) : keys.length };
}
