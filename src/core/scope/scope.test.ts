// proves ADR-0094:D32 (where + width words, the `both`/`any` aliases, the rows a list keeps) / ADR-0094:D55 (the
//        text-size word; `by-size` needs every listed size) / ADR-0094:D56 (a capture's layout is its css px width's,
//        at any text size) / ADR-0094:D58 (a layout's one width is 375 / 1280, at 812 / 720) / ADR-0094:D59 (no
//        list → the requested viewports) / ADR-0094:G8 (text sizes judged as widths are) · plan-0649 U2 / KTD3 / KTD4 / KTD9
// `scope.ts` is the ONE projection of the words: every reader of a row label, a range or a need calls it, so these
// tests are the table every reader inherits. Pure: decoded applicabilities in, values out.
// Plausible violators: labelling `all` + `independent` as `both` (every CRPS-0640 judgment keyed `any` goes stale);
// a `by-width` obligation split into one row per width (ADR-0094:D37 keeps the row shape); the FIRST listed width as
// a layout's width (every `mobile` rule moves to 320 when 320 is listed); default widths derived for a contract with
// no list (master's captures change — ADR-0094:D27); a weaker word winning (a `by-layout` rule closes a `by-width`
// row on two widths); reclassifying a capture by its text size.
//
// NOTE test_writer (SIS-1816): written before scope.ts existed; the signatures in scope.ts are the contract. The
// applicabilities are built as the decoder would return them (cast, so this file does not depend on U1's schema).
import { describe, expect, test } from "bun:test";
import { Layout, SizeWord, ViewportClass, WidthWord } from "../enums";
import { classesOf } from "../evaluate/evaluate";
import type { RuleApplicability } from "../dvl/operands";
import type { ObligationApplicability } from "../schema/obligations-schema";
import { defaultViewportOf, effectiveWords, layoutOfWidth, needsOf, rowClassesOf, rowLabelOf, scopeOf, type Need, type Scope } from "./scope";

const rule = (words: Record<string, unknown>) => ({ fixture_id: "faithful", state: "default", consumer: "calibration", ...words }) as unknown as RuleApplicability;
const clause = (words: Record<string, unknown>) => ({ surface: "controls", state: "default", consumer: "calibration", ...words }) as unknown as ObligationApplicability;
const legacy = (viewport: ViewportClass) => rule({ viewport });

/** Layout order is not part of the contract: compare scopes with their layouts sorted. */
const norm = (s: Scope) => ({ layouts: [...s.layouts].sort(), width: s.width, text_size: s.text_size });
const scope = (layouts: readonly Layout[], width: WidthWord = WidthWord.ByLayout, text_size: SizeWord = SizeWord.Independent): Scope => ({ layouts, width, text_size });
const EVERY = [Layout.Desktop, Layout.Mobile];

const keysOf = (need: Need) => need.keys.map((k) => `${k.viewport.w}x${k.viewport.h}@${k.text_size_px}`).sort();
const MOBILE_DEFAULT = { w: 375, h: 812 };
const DESKTOP_DEFAULT = { w: 1280, h: 720 };
const DEFAULT_RUN = [MOBILE_DEFAULT, DESKTOP_DEFAULT];
const WIDTHS = [320, 375, 767, 768, 1280];

describe("scope — scopeOf reads either form, with ADR-0094:D32's aliases for a legacy word", () => {
  test("ADR-0094:D32: `mobile` = mobile + by-layout, `desktop` = desktop + by-layout, `both` = all + by-layout, `any` = all + independent; text size is independent", () => {
    expect(norm(scopeOf(legacy(ViewportClass.Mobile)))).toEqual(norm(scope([Layout.Mobile])));
    expect(norm(scopeOf(legacy(ViewportClass.Desktop)))).toEqual(norm(scope([Layout.Desktop])));
    expect(norm(scopeOf(legacy(ViewportClass.Both)))).toEqual(norm(scope(EVERY)));
    expect(norm(scopeOf(legacy(ViewportClass.Any)))).toEqual(norm(scope(EVERY, WidthWord.Independent)));
  });

  test("ADR-0094:D32: `all` and the list [mobile, desktop] name the same layouts; a width word defaults to by-layout and a size word to independent", () => {
    expect(norm(scopeOf(rule({ where: "all" })))).toEqual(norm(scope(EVERY)));
    expect(norm(scopeOf(rule({ where: ["mobile", "desktop"] })))).toEqual(norm(scope(EVERY)));
    expect(norm(scopeOf(rule({ where: ["desktop"] })))).toEqual(norm(scope([Layout.Desktop])));
    expect(norm(scopeOf(rule({ where: "mobile", width: "by-width" })))).toEqual(norm(scope([Layout.Mobile], WidthWord.ByWidth)));
    expect(norm(scopeOf(rule({ where: "all", width: "independent", text_size: "by-size" })))).toEqual(norm(scope(EVERY, WidthWord.Independent, SizeWord.BySize)));
  });

  test("ADR-0094:D32: an obligation's words read the same way as a rule's (one projection for both)", () => {
    expect(norm(scopeOf(clause({ where: "all", width: "independent" })))).toEqual(norm(scope(EVERY, WidthWord.Independent)));
    expect(norm(scopeOf(clause({ viewport: ViewportClass.Any })))).toEqual(norm(scopeOf(clause({ where: "all", width: "independent" }))));
    expect(norm(scopeOf(clause({ viewport: ViewportClass.Both })))).toEqual(norm(scopeOf(clause({ where: "all", width: "by-layout" }))));
  });
});

describe("scope — rowClassesOf keeps the rows a list gives today (ADR-0094:D32 / ADR-0094:D37 / KTD3)", () => {
  test("negative control: every legacy word gives exactly today's `classesOf` rows", () => {
    for (const v of [ViewportClass.Mobile, ViewportClass.Desktop, ViewportClass.Both, ViewportClass.Any]) {
      expect({ v, rows: [...rowClassesOf(clause({ viewport: v }))].sort() }).toEqual({ v, rows: [...classesOf(v)].sort() });
    }
  });

  test("ADR-0094:D32: every-layout `independent` is ONE `any` row; every-layout `by-layout` and `by-width` are a mobile and a desktop row", () => {
    expect([...rowClassesOf(clause({ where: "all", width: "independent" }))]).toEqual([ViewportClass.Any]);
    expect([...rowClassesOf(clause({ where: ["mobile", "desktop"], width: "independent" }))]).toEqual([ViewportClass.Any]);
    expect([...rowClassesOf(clause({ where: "all", width: "by-layout" }))].sort()).toEqual([ViewportClass.Desktop, ViewportClass.Mobile]);
    expect([...rowClassesOf(clause({ where: "all" }))].sort()).toEqual([ViewportClass.Desktop, ViewportClass.Mobile]);
    expect([...rowClassesOf(clause({ where: "all", width: "by-width" }))].sort()).toEqual([ViewportClass.Desktop, ViewportClass.Mobile]);
  });

  test("ADR-0094:D37: a one-layout clause is one row of that layout whatever its width word — `by-width` is never a row per width", () => {
    for (const width of ["independent", "by-layout", "by-width"]) {
      expect({ width, rows: [...rowClassesOf(clause({ where: "mobile", width }))] }).toEqual({ width, rows: [ViewportClass.Mobile] });
      expect({ width, rows: [...rowClassesOf(clause({ where: ["desktop"], width }))] }).toEqual({ width, rows: [ViewportClass.Desktop] });
    }
  });

  test("ADR-0094:D65: a retrofitted row (`all` + `independent`) gives the same rows as its legacy `any` twin", () => {
    expect(rowClassesOf(clause({ where: "all", width: "independent" }))).toEqual(rowClassesOf(clause({ viewport: ViewportClass.Any })));
  });
});

describe("scope — rowLabelOf is the one label a routed or transported row carries (KTD3)", () => {
  test("ADR-0094:D32: every layout at by-layout or by-width → `both`; every layout at independent → `any`; one layout → that layout", () => {
    expect(rowLabelOf(scope(EVERY))).toBe(ViewportClass.Both);
    expect(rowLabelOf(scope(EVERY, WidthWord.ByWidth))).toBe(ViewportClass.Both);
    expect(rowLabelOf(scope(EVERY, WidthWord.Independent))).toBe(ViewportClass.Any);
    expect(rowLabelOf(scope([Layout.Mobile], WidthWord.Independent))).toBe(ViewportClass.Mobile);
    expect(rowLabelOf(scope([Layout.Desktop], WidthWord.ByWidth))).toBe(ViewportClass.Desktop);
  });

  test("ADR-0094:D32: a legacy word's label round-trips through scopeOf (`any` stays `any`, never `both`)", () => {
    for (const v of [ViewportClass.Mobile, ViewportClass.Desktop, ViewportClass.Both, ViewportClass.Any]) expect({ v, label: rowLabelOf(scopeOf(legacy(v))) }).toEqual({ v, label: v });
  });
});

describe("scope — a capture's layout and a layout's one width (ADR-0094:D56 / ADR-0094:D58)", () => {
  test("ADR-0094:D56: 767 is mobile and 768 desktop; the layout reads only the css px width (no text-size input)", () => {
    expect([1, 320, 375, 767].map(layoutOfWidth)).toEqual([Layout.Mobile, Layout.Mobile, Layout.Mobile, Layout.Mobile]);
    expect([768, 1024, 1280, 1512].map(layoutOfWidth)).toEqual([Layout.Desktop, Layout.Desktop, Layout.Desktop, Layout.Desktop]);
    expect(layoutOfWidth.length).toBe(1);
  });

  test("ADR-0094:D58: a layout's one width is 375x812 for mobile and 1280x720 for desktop", () => {
    expect(defaultViewportOf(Layout.Mobile)).toEqual(MOBILE_DEFAULT);
    expect(defaultViewportOf(Layout.Desktop)).toEqual(DESKTOP_DEFAULT);
  });
});

describe("scope — effectiveWords: the overlap of the ranges and the stronger of each word (KTD4)", () => {
  test("KTD4: the range is the overlap of the rule's and the clause's layouts", () => {
    expect(norm(effectiveWords(scope(EVERY), scope([Layout.Mobile])))).toEqual(norm(scope([Layout.Mobile])));
    expect(norm(effectiveWords(scope([Layout.Desktop]), scope(EVERY)))).toEqual(norm(scope([Layout.Desktop])));
    expect(effectiveWords(scope([Layout.Desktop]), scope([Layout.Mobile])).layouts).toEqual([]);
  });

  test("KTD4: the stronger width word wins in either direction (independent < by-layout < by-width)", () => {
    expect(effectiveWords(scope(EVERY, WidthWord.ByLayout), scope(EVERY, WidthWord.ByWidth)).width).toBe(WidthWord.ByWidth);
    expect(effectiveWords(scope(EVERY, WidthWord.ByWidth), scope(EVERY, WidthWord.ByLayout)).width).toBe(WidthWord.ByWidth);
    expect(effectiveWords(scope(EVERY, WidthWord.Independent), scope(EVERY, WidthWord.ByLayout)).width).toBe(WidthWord.ByLayout);
    expect(effectiveWords(scope(EVERY, WidthWord.ByLayout), scope(EVERY, WidthWord.Independent)).width).toBe(WidthWord.ByLayout);
    expect(effectiveWords(scope(EVERY, WidthWord.Independent), scope(EVERY, WidthWord.Independent)).width).toBe(WidthWord.Independent);
  });

  test("KTD4: the stronger size word wins in either direction (independent < by-size)", () => {
    expect(effectiveWords(scope(EVERY, WidthWord.ByLayout, SizeWord.Independent), scope(EVERY, WidthWord.ByLayout, SizeWord.BySize)).text_size).toBe(SizeWord.BySize);
    expect(effectiveWords(scope(EVERY, WidthWord.ByLayout, SizeWord.BySize), scope(EVERY, WidthWord.ByLayout, SizeWord.Independent)).text_size).toBe(SizeWord.BySize);
    expect(effectiveWords(scope(EVERY), scope(EVERY)).text_size).toBe(SizeWord.Independent);
  });

  test("KTD4: a legacy `both` rule under a retrofitted `all` + `independent` clause needs one capture per layout (by-layout), not one capture", () => {
    expect(effectiveWords(scopeOf(legacy(ViewportClass.Both)), scopeOf(clause({ where: "all", width: "independent" }))).width).toBe(WidthWord.ByLayout);
  });
});

describe("scope — needsOf with no widths list: the requested viewports, as today (ADR-0094:D59 / ADR-0094:D26 / KTD9)", () => {
  test("ADR-0094:D59: by-layout on a mobile row needs the requested mobile viewport only, at 16 — no default width is derived", () => {
    expect(keysOf(needsOf(scope(EVERY), ViewportClass.Mobile, {}, DEFAULT_RUN))).toEqual(["375x812@16"]);
    expect(keysOf(needsOf(scope(EVERY), ViewportClass.Desktop, {}, DEFAULT_RUN))).toEqual(["1280x720@16"]);
    const odd = needsOf(scope(EVERY), ViewportClass.Mobile, {}, [{ w: 360, h: 740 }, DESKTOP_DEFAULT]);
    expect(keysOf(odd)).toEqual(["360x740@16"]);
  });

  test("ADR-0094:D26: by-layout needs EVERY requested viewport of its row's layout; its minimum is all of them", () => {
    const need = needsOf(scope(EVERY), ViewportClass.Desktop, {}, [MOBILE_DEFAULT, DESKTOP_DEFAULT, { w: 768, h: 1024 }]);
    expect(keysOf(need)).toEqual(["1280x720@16", "768x1024@16"]);
    expect(need.minimum).toBe(2);
  });

  test("ADR-0094:D32: independent on its `any` row ranges over every requested viewport and closes on one (minimum 1)", () => {
    const need = needsOf(scope(EVERY, WidthWord.Independent), ViewportClass.Any, {}, DEFAULT_RUN);
    expect(keysOf(need)).toEqual(["1280x720@16", "375x812@16"]);
    expect(need.minimum).toBe(1);
  });
});

describe("scope — needsOf with a widths list (ADR-0094:D32 / ADR-0094:D58 / KTD9)", () => {
  const lists = { widths: WIDTHS };

  test("ADR-0094:D32: by-width needs every listed width in the row's range, each at its layout's default height", () => {
    const mobile = needsOf(scope(EVERY, WidthWord.ByWidth), ViewportClass.Mobile, lists, DEFAULT_RUN);
    expect(keysOf(mobile)).toEqual(["320x812@16", "375x812@16", "767x812@16"]);
    expect(mobile.minimum).toBe(3);
    const desktop = needsOf(scope(EVERY, WidthWord.ByWidth), ViewportClass.Desktop, lists, DEFAULT_RUN);
    expect(keysOf(desktop)).toEqual(["1280x720@16", "768x720@16"]);
    expect(desktop.minimum).toBe(2);
  });

  test("ADR-0094:D32: a mobile-only by-width scope on its mobile row needs the mobile widths only", () => {
    expect(keysOf(needsOf(scope([Layout.Mobile], WidthWord.ByWidth), ViewportClass.Mobile, lists, DEFAULT_RUN))).toEqual(["320x812@16", "375x812@16", "767x812@16"]);
  });

  test("ADR-0094:D58: by-layout needs the layout's default width — 375 / 1280 whatever the list's order, never the first or narrowest listed", () => {
    for (const widths of [WIDTHS, [1280, 768, 767, 375, 320], [767, 320, 375, 1280, 768]]) {
      expect({ widths, keys: keysOf(needsOf(scope(EVERY), ViewportClass.Mobile, { widths }, DEFAULT_RUN)) }).toEqual({ widths, keys: ["375x812@16"] });
      expect({ widths, keys: keysOf(needsOf(scope(EVERY), ViewportClass.Desktop, { widths }, DEFAULT_RUN)) }).toEqual({ widths, keys: ["1280x720@16"] });
    }
  });

  test("ADR-0094:D26: by-layout and by-width under a list still need every requested viewport of the row's layout", () => {
    const requested = [MOBILE_DEFAULT, { w: 360, h: 740 }, DESKTOP_DEFAULT];
    expect(keysOf(needsOf(scope(EVERY), ViewportClass.Mobile, lists, requested))).toEqual(["360x740@16", "375x812@16"]);
    expect(keysOf(needsOf(scope(EVERY, WidthWord.ByWidth), ViewportClass.Mobile, lists, requested))).toEqual(["320x812@16", "360x740@16", "375x812@16", "767x812@16"]);
  });

  test("ADR-0094:D32: independent under a list needs at least one capture in range (minimum 1) and plans the default width of each layout", () => {
    const need = needsOf(scope(EVERY, WidthWord.Independent), ViewportClass.Any, lists, DEFAULT_RUN);
    expect(need.minimum).toBe(1);
    expect(keysOf(need)).toEqual(expect.arrayContaining(["1280x720@16", "375x812@16"]));
    expect(keysOf(need)).not.toContain("320x812@16");
  });
});

describe("scope — needsOf and text sizes (ADR-0094:D55 / ADR-0094:G8)", () => {
  test("ADR-0094:D55: by-size needs every listed text size at each width its width word asks for", () => {
    expect(keysOf(needsOf(scope(EVERY, WidthWord.ByLayout, SizeWord.BySize), ViewportClass.Mobile, { text_sizes: [16, 20] }, DEFAULT_RUN))).toEqual(["375x812@16", "375x812@20"]);
    const need = needsOf(scope([Layout.Mobile], WidthWord.ByWidth, SizeWord.BySize), ViewportClass.Mobile, { widths: [320, 375, 1280], text_sizes: [16, 20] }, DEFAULT_RUN);
    expect(keysOf(need)).toEqual(["320x812@16", "320x812@20", "375x812@16", "375x812@20"]);
    expect(need.minimum).toBe(4);
  });

  test("ADR-0094:D55: an independent-size scope needs 16 only, even when the contract lists other sizes", () => {
    expect(keysOf(needsOf(scope(EVERY), ViewportClass.Desktop, { text_sizes: [16, 20, 24] }, DEFAULT_RUN))).toEqual(["1280x720@16"]);
  });

  test("ADR-0094:D53: with no text_sizes list every need is at 16 (a by-size scope too — the contract that pairs them is refused at load)", () => {
    expect(keysOf(needsOf(scope(EVERY, WidthWord.ByLayout, SizeWord.BySize), ViewportClass.Mobile, {}, DEFAULT_RUN))).toEqual(["375x812@16"]);
  });
});
