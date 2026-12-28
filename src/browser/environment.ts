// NOTE ADR-0094 D4 step 2 / R16 / AC19 — environment is CONFIRMED by reading the
// page (innerWidth, devicePixelRatio, navigator.language, document.fonts, the
// stylesheet hrefs, scroll offsets) and the browser build from Playwright — never
// copied from a caller's label. A caller who says "mobile" while the context is
// 1280 wide gets a 1280 environment, and the evaluator turns that into
// `viewport-mismatch`.
import type { Page } from "playwright";
import { DEFAULT_TEXT_SIZE_PX } from "../core/scope/scope";
import type { Environment } from "../core/schema/snapshot-schema";
import { READINESS_POLICY_ID } from "./readiness";

/** The diagnostic code of a collection refused because the page's text size is not the one the capture claims. */
export const TEXT_SIZE_UNCONFIRMED = "text-size-unconfirmed";

export async function confirmEnvironment(page: Page, readiness: { readonly timeout_ms: number }, policyId = READINESS_POLICY_ID): Promise<Environment> {
  const observed = await page.evaluate(defaultSize => ({
    w: window.innerWidth,
    h: window.innerHeight,
    scale: window.devicePixelRatio,
    locale: navigator.language,
    fonts_ready: document.fonts.status === "loaded",
    fonts: Array.from(document.fonts).map((f) => `${f.family}/${f.weight}/${f.style}/${f.status}`),
    assets: Array.from(document.styleSheets).map((s) => s.href).filter((h): h is string => typeof h === "string"),
    scroll: { x: window.scrollX, y: window.scrollY },
    // SIS-1818 KTD4 / ADR-0094:D69 — the document's load identity; a reload, the page's own included, renews it.
    load_identity: performance.timeOrigin,
    // NOTE SIS-1816 KTD10 / ADR-0094:D54 — the text size is read the way the viewport is: from the page, never from
    // the caller's request, and without editing the page. An `em` in a media query is the browser's default font
    // size (the one `Page.setFontSizes` and a reader's setting change; a root `font-size` does not move it), so the
    // em width at which `(max-width: Xem)` starts to hold for this window is innerWidth / size. The estimate is then
    // confirmed with the exact probe `(min-width: (w−0.5)/n em) and (max-width: (w+0.5)/n em)`, which holds only for
    // the applied whole size n; a size that does not confirm is recorded as none.
    text_size: ((): number | null => {
      const w = window.innerWidth;
      if (!(w > 0)) return null;
      const confirms = (n: number) => n > 0 && window.matchMedia(`(min-width: ${(w - 0.5) / n}em) and (max-width: ${(w + 0.5) / n}em)`).matches;
      // Most captures use the browser default. Try the same exact probe first.
      // At tiny widths adjacent integer sizes can match, so retain the search.
      if (w > defaultSize && confirms(defaultSize)) return defaultSize;
      let lo = 0;
      let hi = w; // a size of at least 1px puts the threshold at or below w em
      for (let i = 0; i < 48; i += 1) {
        const mid = (lo + hi) / 2;
        if (window.matchMedia(`(max-width: ${mid}em)`).matches) hi = mid;
        else lo = mid;
      }
      const n = Math.round(w / hi);
      return confirms(n) ? n : null;
    })(),
  }), DEFAULT_TEXT_SIZE_PX);
  return {
    browser_build: page.context().browser()?.version() ?? "unknown",
    viewport: { w: observed.w, h: observed.h },
    device_scale: observed.scale,
    locale: observed.locale,
    fonts_ready: observed.fonts_ready,
    font_identities: observed.fonts,
    asset_identities: observed.assets,
    scroll_positions: observed.scroll,
    readiness_policy: { id: policyId, timeout_ms: readiness.timeout_ms },
    timings: {},
    ...(observed.text_size !== null ? { text_size_px: observed.text_size } : {}),
    load_identity: observed.load_identity,
  };
}
