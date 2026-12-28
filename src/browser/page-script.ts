// NOTE ADR-0094 D4 step 4 — the page-side observation function. It runs inside the
// browser via `page.evaluate` over element handles Playwright resolved, and returns
// everything for ALL subjects in ONE call so the snapshot is consistent. Facts are
// six INDEPENDENT booleans (none derived from another): `has_layout_box` is the
// rect, `css_visible` is the style cascade, `clipped_by_ancestor` walks overflow
// ancestors, `occluded_sample` hit-tests the rect center. Rects are raw
// getBoundingClientRect floats — post-transform by definition (R13) — and the
// computed-style bag is the supported set only (there is no min-height field).
// This function must stay self-contained: no closures over Node values.
export type PageElementFacts = {
  rect: { x: number; y: number; width: number; height: number };
  computed_style: {
    font_size?: string;
    line_height?: string;
    font_weight?: string;
    text_transform?: string;
    letter_spacing?: string;
    font_family?: string;
    font_style?: string;
    color?: string;
    background_color?: string;
    border_top_width?: string;
    border_style?: string;
    pointer_events?: string;
    background_image?: string;
    border_top_style?: string;
    border_top_color?: string;
    border_left_width?: string;
    border_left_color?: string;
    box_shadow?: string;
    display?: string;
    visibility?: string;
    row_gap?: string;
    border_bottom_width?: string;
    border_right_width?: string;
    border_top_left_radius?: string;
    outline_width?: string;
    outline_style?: string;
    outline_color?: string;
    opacity?: string;
    position?: string;
    // SIS-1319 / ADR-0092 D7 — the box and decoration set a quantified DSB clause needs (a "2px border
    // at the role token", "no boxes", "inset shadow when pressed", "strikethrough", "italic"). Raw
    // strings; the operator normalizes. Absent on a snapshot an older collector wrote.
    border_width?: string;
    border_right_color?: string;
    border_bottom_color?: string;
    border_left_style?: string;
    border_radius?: string;
    text_decoration_line?: string;
    overflow_x?: string;
    // SIS-1769 / ADR-0094:D15 — SVG paint and stroke, raw (inherited, so recorded on every element).
    fill?: string;
    stroke?: string;
    stroke_width?: string;
    stroke_dasharray?: string;
    // SIS-1815 / ADR-0094:D45 — collector "4": the style values the law form judges, raw.
    text_overflow?: string;
    overflow_y?: string;
    max_height?: string;
    transform?: string;
    rotate?: string;
    scale?: string;
    animation_name?: string;
    white_space?: string;
    // SIS-1819 / ADR-0094:D97 — collector "6": the declared mask, raw.
    mask_image?: string;
  };
  text: { text_content?: string; rendered_text?: string; visible_sequence?: string };
  activation?: { disabled: boolean; inert: boolean; aria_disabled: boolean; center_hit: boolean };
  facts: {
    projected?: true;
    present: boolean;
    has_layout_box: boolean;
    css_visible?: boolean;
    clipped_by_ancestor?: boolean;
    occluded_sample?: boolean;
    transformed?: boolean;
  };
  attributes: Record<string, string>;
  overflow_x_excess_px?: number;
  svg_subpaths?: number;
  /** SIS-1769 / ADR-0094:D17–D18 — the requested custom properties' reads; absent when none was requested for the subject. */
  custom_properties?: Record<string, { kind: "value"; value: string } | { kind: "missing" }>;
  /** SIS-1769 / ADR-0094:D11 — the drawn marks in the element's subtree (itself included, through open shadow roots); recorded on every element, 0 when there are none. */
  drawn_marks?: number;
  /** SIS-1815 / ADR-0094:D46 — the computed `user-select` keyword and the value its `auto` resolves to. */
  user_select?: { computed: string; resolved: string };
  /** SIS-1815 / ADR-0094:D48 — `max(0, scrollHeight − clientHeight)`, the document's on the root. */
  overflow_y_excess_px?: number;
  /** SIS-1815 / ADR-0094:D49 — the content and padding boxes, or why they are not one box. */
  boxes?: PageBoxes;
  /** SIS-1815 / ADR-0094:D50–D51 — the backdrop walk's raw colors, or the page-side reason it was refused. */
  contrast?: PageContrast;
  /** SIS-1819 / ADR-0094:D97 (PA-30) — the seven computed mask-geometry strings, on every element. */
  mask_geometry?: { mask_size: string; mask_repeat: string; mask_position: string; mask_origin: string; mask_clip: string; mask_composite: string; mask_mode: string };
  /** SIS-1819 / ADR-0094:D100 — `scrollLeft` as the browser reports it (negative in an RTL scroller). */
  scroll_left_px?: number;
  /** SIS-1819 / ADR-0094:D84 — the position in one composed-tree pre-order walk; only on the text-form subjects. */
  document_order?: number;
};

// NOTE SIS-1815 — the page's literal kinds and reasons; `snapshot.ts` maps each to its enum (BoxRecordKind,
// BoxRefusal, ContrastRecordKind, ContrastRefusal, ContrastSample), which this self-contained function
// cannot import.
type PageRect = { x: number; y: number; width: number; height: number };
export type PageBoxRefusal = "not-one-fragment" | "scrollbar-reserved" | "non-identity-transform";
export type PageBoxes = { kind: "measured"; content_box: PageRect; padding_box: PageRect } | { kind: "refused"; reason: PageBoxRefusal; detail: string };
export type PageContrastRefusal =
  | "background-image"
  | "painting-pseudo-element"
  | "no-opaque-layer"
  | "compositing"
  | "text-clip-or-fill"
  | "svg-element"
  | "not-painted"
  | "foreign-painter"
  | "positioned-unsampled";
export type PageContrast = { kind: "walked"; foreground: string; layers: string[]; sample: "ran" | "not-run" } | { kind: "refused"; reason: PageContrastRefusal; detail: string };

export type PageObservation = {
  /** `scopes` — SIS-1817 KTD4: per requested scope id, the sorted indexes of the scope elements containing the element. */
  subjects: { semantic_id: string; resolved_count?: number; elements: (PageElementFacts & { scopes?: Record<string, number[]> })[] }[];
  unbound_native_controls: {
    locator: string;
    tag: string;
    rect: { x: number; y: number; width: number; height: number };
    text_content: string;
  }[];
};

export type PageScriptArg = {
  capture?: { guard: import("./application-readiness").CaptureGuard; queries: string[]; inventory: string | null };
  observe_subjects?: readonly string[];
  fields?: Readonly<Record<string, readonly string[]>>;
  /** `custom_property_names` — SIS-1769 KTD9: the names the contract's rules ask of this subject (absent = none). */
  subjects: { semantic_id: string; elements: Element[]; custom_property_names?: string[] }[];
  scope: Element | null;
  /** SIS-1817 KTD4 — the scope subject ids the contract's `for_each` rules name (absent or empty = record no membership). */
  scope_reads?: string[];
  /** SIS-1819 KTD4 — the subject ids the text-form rules name; absent or empty = record no document order. */
  text_reads?: string[];
};

// SIS-1403 — the fullPage-capture origin anchor. The app scrolls its inner scrollers
// legitimately (CodeMirror cursor scroll-into-view on a confirmation, focus handling), and the
// position persists across states on one page load; the custody states' fullPage captures
// differed by a ~28px vertical offset between back-to-back runs at the same commit, so the
// capture hash — part of the readiness decision identity — could not reproduce. This anchors
// the window and EVERY scrolled container to the origin, then SETTLES: it always waits at
// least one frame plus 50ms wall time and re-anchors — even after a clean first pass, because
// a scroll queued before the reset (the CodeMirror scrollIntoView shape) lands AFTER an
// immediately-returning reset — until a pass reports nothing to reset, bounded by
// `maxAttempts` anchor passes. `behavior: "instant"` overrides CSS `scroll-behavior: smooth`
// (an animating scroll would restart on every pass and read dirty forever); the window joins
// the dirty metric so a mid-animation window is visible to the caller. Residual bound: a
// scroll scheduled more than the settle window after the last pass still escapes — bounded
// luck, not quiescence proof. A state that needs a scrolled origin declares a capture_subject
// instead — `locator.screenshot` minimally scrolls its own element into view (the element's
// pixels are stable once in view, though its inner-scroller offset remains history-dependent;
// fullPage states are the fully-deterministic path). Self-contained: it runs inside
// `page.evaluate`, so no closures over Node values.
export type ScrollResetObservation = { attempts: number; window_y: number; dirty_containers: number };

export async function resetScrollForCapture(input: number | { maxAttempts: number; timeoutMs: number } = 5): Promise<ScrollResetObservation & { moved: boolean }> {
  const maxAttempts = typeof input === "number" ? input : input.maxAttempts;
  const timeoutMs = typeof input === "number" ? 1000 : input.timeoutMs;
  const started = performance.now();
  // The last pass can be clean even though an earlier pass moved the page.
  // A later state may continue this setup only if no pass moved anything.
  let moved = false;
  const anchor = (): number => {
    if (window.scrollX || window.scrollY) moved = true;
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    let dirty = window.scrollY === 0 ? 0 : 1;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
      // Only elements actually scrolled count — an untouched axis (including an RTL
      // scroller's non-zero natural scrollLeft) is never forced.
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        moved = true;
        el.scrollTo({ top: 0, left: 0, behavior: "instant" });
        dirty += 1;
      }
    }
    return dirty;
  };
  let attempts = 1;
  let dirty = anchor();
  // Minimum TWO anchor passes (the second reads the origin after the settle wait — a scroll
  // queued before a clean first pass lands there), then continue only while a pass reports
  // something to reset, bounded by `maxAttempts`. The steady-state cost is one settle window
  // (~51ms) per fullPage capture: CAPTURE_BUDGET_MS (budgets.ts, ADR-0092's stop-loss) is the
  // per-capture regression detector and the settle must not spend it.
  while (attempts < maxAttempts && (dirty > 0 || attempts < 2)) {
    // Settle covers BOTH scheduling mechanisms the app uses: one frame lets a rAF-scheduled
    // scroll (CodeMirror's scrollIntoView path) fire, then wall-clock time lets a timer-scheduled
    // one land — rAF alone resolves faster than pending timers in headless (frames are
    // fast-forwarded), which would read a clean origin while a queued scroll is still in flight.
    await new Promise<void>((resolve, reject) => {
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      const deadlineTimer = setTimeout(() => {
        cancelAnimationFrame(frame);
        clearTimeout(settleTimer);
        reject(new Error(`scroll reset did not settle within ${timeoutMs}ms`));
      }, Math.max(0, timeoutMs - (performance.now() - started)));
      const frame = requestAnimationFrame(() => {
        settleTimer = setTimeout(() => {
          clearTimeout(deadlineTimer);
          resolve();
        }, 50);
      });
    });
    attempts += 1;
    dirty = anchor();
  }
  return { attempts, window_y: window.scrollY, dirty_containers: dirty, moved };
}

// NOTE SIS-1818 KTD14 / ADR-0094:D71, D72 — the scroll step and its hold. A step moves ONE element by a distance from
// where it is; the element must be the document's scrolling element or a scroll container on each moved axis
// (`overflow` auto or scroll: `hidden` clips but is not a container the reader can scroll) with room to move. The move
// is `behavior: "instant"`, which overrides a page's `scroll-behavior: smooth`, so the offset is read after it lands,
// two frames later, never mid-animation. An end more than 0.5 css px from the target (the clamp at the end of the
// content) is a failure, never an accepted offset (ADR-0094:D5). The hold sets each subject back to its recorded
// offset the same way and confirms it. Each failure names the condition that failed. Self-contained: both run
// inside `page.evaluate`.
// NOTE SIS-1818 review i-9dzc — a binding locator is a Playwright locator string (binding.md), which the DOM's own
// selector engine cannot always read (`:has-text()` throws in `querySelectorAll`). The engine therefore resolves the
// subject with `page.locator`, requires exactly one element, and passes that element in as `element`; `locator` is then
// only the name the failures quote. Without `element` the locator is read as a CSS selector, for callers that have one.
export type ScrollSubjectArg = { locator: string; dx: number; dy: number; element?: HTMLElement };
export type ScrollSubjectResult = { ok: true; value: { x: number; y: number } } | { ok: false; error: string };

export async function scrollSubjectBy(arg: ScrollSubjectArg): Promise<ScrollSubjectResult> {
  const matches = arg.element !== undefined ? [arg.element] : Array.from(document.querySelectorAll<HTMLElement>(arg.locator));
  if (matches.length === 0) return { ok: false, error: `no element matches "${arg.locator}"` };
  if (matches.length > 1) return { ok: false, error: `${matches.length} elements match "${arg.locator}"; a scroll subject is one element` };
  const el = matches[0]!;
  const isDocument = el === document.scrollingElement;
  const style = getComputedStyle(el);
  const axes: ("x" | "y")[] = [];
  if (arg.dx !== 0) axes.push("x");
  if (arg.dy !== 0) axes.push("y");
  for (const axis of axes) {
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (!isDocument && overflow !== "auto" && overflow !== "scroll") return { ok: false, error: `"${arg.locator}" is not a scroll container on the ${axis} axis (overflow-${axis}: ${overflow})` };
    const room = axis === "x" ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
    if (room <= 0) return { ok: false, error: `"${arg.locator}" has no room to scroll on the ${axis} axis (its content fits)` };
  }
  const offsetOf = (): { x: number; y: number } => (isDocument ? { x: window.scrollX, y: window.scrollY } : { x: el.scrollLeft, y: el.scrollTop });
  const start = offsetOf();
  const target = { x: start.x + arg.dx, y: start.y + arg.dy };
  (isDocument ? window : el).scrollTo({ left: target.x, top: target.y, behavior: "instant" });
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const reached = offsetOf();
  if (Math.abs(reached.x - target.x) > 0.5 || Math.abs(reached.y - target.y) > 0.5)
    return { ok: false, error: `"${arg.locator}" ended at (${reached.x}, ${reached.y}), more than 0.5 px from the target (${target.x}, ${target.y}): the scroll was clamped` };
  return { ok: true, value: reached };
}

export type ScrollHoldArg = { locator: string; x: number; y: number; element?: HTMLElement };

export async function holdScrollAt(holds: readonly ScrollHoldArg[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const placed: { hold: ScrollHoldArg; read: () => { x: number; y: number } }[] = [];
  for (const hold of holds) {
    const matches = hold.element !== undefined ? [hold.element] : Array.from(document.querySelectorAll<HTMLElement>(hold.locator));
    if (matches.length !== 1) return { ok: false, error: `${matches.length} elements match "${hold.locator}"; a held subject is one element` };
    const el = matches[0]!;
    const isDocument = el === document.scrollingElement;
    (isDocument ? window : el).scrollTo({ left: hold.x, top: hold.y, behavior: "instant" });
    placed.push({ hold, read: () => (isDocument ? { x: window.scrollX, y: window.scrollY } : { x: el.scrollLeft, y: el.scrollTop }) });
  }
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  for (const { hold, read } of placed) {
    const at = read();
    if (Math.abs(at.x - hold.x) > 0.5 || Math.abs(at.y - hold.y) > 0.5)
      return { ok: false, error: `"${hold.locator}" could not be held at (${hold.x}, ${hold.y}); it reads (${at.x}, ${at.y})` };
  }
  return { ok: true };
}

type SelectorObservation = Omit<PageScriptArg, "subjects" | "scope"> & {
  selectors: { semantic_id: string; locator: string | Element[]; custom_property_names?: string[] }[];
  inventory: string | Element[] | null;
};

export type ObservationResult = PageObservation | "use-locators" | "ambiguous-scope" | "detached-match";

export function observeInPage(input: PageScriptArg | SelectorObservation): ObservationResult {
  // A detached handle invalidates the settled observation. Check before CSS
  // fallback can replace it with an unsampled match, even for count-only reads.
  const detached = (matches: Element[] | string | null) => Array.isArray(matches) && matches.some(el => !el.isConnected);
  let arg: PageScriptArg;
  if ("selectors" in input) {
    if (detached(input.inventory) || input.selectors.some(s => detached(s.locator))) return "detached-match";
    if (Array.from(document.querySelectorAll("*")).some(el => el.shadowRoot !== null)) return "use-locators";
    const cache = new Map<string, Element[]>();
    const query = (selector: string | Element[]) => {
      if (Array.isArray(selector)) return selector;
      const elements = cache.get(selector) ?? Array.from(document.querySelectorAll(selector));
      cache.set(selector, elements);
      return elements;
    };
    try {
      const subjects = input.selectors.map(({ locator, ...entry }) => ({ ...entry, elements: query(locator) }));
      const scope = input.inventory === null ? [] : query(input.inventory);
      if (scope.length > 1) return "ambiguous-scope";
      arg = { ...input, subjects, scope: scope[0] ?? null };
    } catch {
      return "use-locators";
    }
  } else {
    if ((input.scope !== null && !input.scope.isConnected) || input.subjects.some(s => detached(s.elements))) return "detached-match";
    arg = input;
  }
  // Match against the final stable frame, including empty groups, aliases and inventory.
  if (arg.capture) {
    const { guard, queries, inventory } = arg.capture;
    if (!guard.current() || arg.subjects.some((s, i) => !guard.same(queries[i]!, s.elements)) ||
        (inventory !== null && !guard.same(inventory, arg.scope ? [arg.scope] : []))) return "detached-match";
  }
  const boundSet = new Set<Element>();
  for (const s of arg.subjects) for (const e of s.elements) boundSet.add(e);

  const rectangles = new Map<Element, DOMRect>();
  const bounds = (el: Element) => {
    const cached = rectangles.get(el);
    if (cached) return cached;
    const rect = el.getBoundingClientRect();
    rectangles.set(el, rect);
    return rect;
  };
  const rectOf = (el: Element) => {
    const r = bounds(el);
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };

  const isTransformed = (el: Element): boolean => {
    let node: Element | null = el;
    while (node !== null && node !== document.documentElement) {
      if (factsOf(node).cs.transform !== "none") return true;
      node = node.parentElement;
    }
    return false;
  };

  const clippedByAncestor = (el: Node, r: DOMRect): boolean => {
    if (r.width === 0 || r.height === 0) return false;
    // Axis-aware and scroll-compensating. A scrollable axis (auto/scroll) can bring the element
    // into that ancestor's window — the design system's own reachability mechanism (DSB-9200
    // C25/C30: content scrolls inside its surface; SIS-1324: below-the-fold is reachable, not
    // clipped) — so exceeding a scroller is reachability, never clipping: clamp the rect to the
    // scrolled-into-view position and let the ancestors above judge THAT. Only an axis that clips
    // (hidden/clip) with no scroll path below it truly clips. This mirrors `occludedSample`, which
    // already tolerates off-viewport centers: visibility means rendered-and-reachable, not
    // on-screen-at-rest.
    //
    // Edge cases (adversarial review round 1):
    // - A scrollable axis whose window has zero or negative height (a collapsed flex child,
    //   `height: 0; overflow: auto`) cannot bring anything into view — treat it as clipping.
    // - Content before the scroll origin (negative offset inside a scroller) cannot be scrolled
    //   to — `overflow: auto` starts at 0, not negative — so it is clipped, not reachable.
    let left = r.left;
    let right = r.right;
    let top = r.top;
    let bottom = r.bottom;
    let node = el.parentElement;
    while (node !== null && node !== document.documentElement && node !== document.body) {
      const cs = factsOf(node).cs;
      const ox = cs.overflowX;
      const oy = cs.overflowY;
      const clipsX = ox === "hidden" || ox === "clip";
      const clipsY = oy === "hidden" || oy === "clip";
      const scrollsX = ox === "auto" || ox === "scroll";
      const scrollsY = oy === "auto" || oy === "scroll";
      if (clipsX || clipsY || scrollsX || scrollsY) {
        const a = bounds(node);
        const eps = 0.5;
        if (clipsX && (left < a.left - eps || right > a.right + eps)) return true;
        if (clipsY && (top < a.top - eps || bottom > a.bottom + eps)) return true;
        // A scrollable axis with a degenerate window (zero/negative) clips — nothing can scroll into view.
        const scrollableH = a.bottom - a.top > eps;
        const scrollableW = a.right - a.left > eps;
        if (scrollsX) {
          if (!scrollableW) return true;
          // The scroller shows a window of its content; the element scrolled into view sits within
          // it (an element larger than the window covers it — use the window).
          left = Math.max(left, a.left);
          right = Math.min(right, a.right);
          if (right < left) {
            left = a.left;
            right = a.right;
          }
        }
        if (scrollsY) {
          if (!scrollableH) return true;
          top = Math.max(top, a.top);
          bottom = Math.min(bottom, a.bottom);
          if (bottom < top) {
            top = a.top;
            bottom = a.bottom;
          }
        }
      }
      node = node.parentElement;
    }
    return false;
  };

  const centerSample = (r: DOMRect) => {
    if (r.width === 0 || r.height === 0) return null;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return null;
    return document.elementFromPoint(cx, cy);
  };

  const occludedSample = (el: Element, hit: Element | null): boolean => {
    if (hit === null) return false;
    return !(hit === el || el.contains(hit) || hit.contains(el));
  };

  const checkVisible = (el: Element): boolean => {
    const withCheck = el as Element & {
      checkVisibility?: (o: { visibilityProperty?: boolean; opacityProperty?: boolean }) => boolean;
    };
    if (typeof withCheck.checkVisibility === "function")
      return withCheck.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const cs = factsOf(el).cs;
    return (
      cs.display !== "none" &&
      cs.visibility !== "hidden" &&
      Number(cs.opacity) > 0 &&
      !(el as HTMLElement).hidden
    );
  };

  const visibility = new Map<Element, boolean>();
  function cssVisible(el: Element) {
    const cached = visibility.get(el);
    if (cached !== undefined) return cached;
    const result = checkVisible(el);
    visibility.set(el, result);
    return result;
  }

  const overflowExcess = (el: Element): number => {
    if (el === document.documentElement || el === document.body)
      return Math.max(
        0,
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    return Math.max(0, el.scrollWidth - el.clientWidth);
  };

  // NOTE SIS-1769 KTD3 / ADR-0094:D11 — a drawn mark is an SVG geometry or text element that is
  // css-visible and has bounding-box extent on at least one axis (a straight line still paints). The
  // walk covers the element itself and its descendants, entering every OPEN shadow root; a closed root,
  // a canvas and an image are opaque to it, which the capability envelope declares. Candidates are
  // chosen by namespace and `localName` (camel-cased `textPath` included; an HTML element named `rect`
  // is not a mark) BEFORE any style or layout read, so a large non-SVG subtree costs a DOM walk only.
  const SVG_NS = "http://www.w3.org/2000/svg";
  const MARK_NAMES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textPath"]);
  const isDrawnMark = (el: Element): boolean => {
    if (el.namespaceURI !== SVG_NS || !MARK_NAMES.has(el.localName)) return false;
    if (!cssVisible(el)) return false;
    const r = bounds(el);
    return r.width > 0 || r.height > 0;
  };
  const drawnMarks = (root: Element): number => {
    let count = 0;
    const stack: Element[] = [root];
    while (stack.length > 0) {
      const el = stack.pop()!;
      if (isDrawnMark(el)) count += 1;
      // Sibling links, not `Array.from(children)`: the walk allocates nothing per node.
      for (let c = el.firstElementChild; c !== null; c = c.nextElementSibling) stack.push(c);
      // `shadowRoot` is null for a closed root, so only open roots are entered.
      if (el.shadowRoot !== null) for (let c = el.shadowRoot.firstElementChild; c !== null; c = c.nextElementSibling) stack.push(c);
    }
    return count;
  };

  // NOTE SIS-1769 KTD9–KTD10 / ADR-0094:D17–D18 — each requested custom property is read as its
  // computed value, in this same call (no second evaluate, no extra page load: ADR-0092:D2). An empty
  // answer is the browser reporting no value: recorded `missing`, never as a value. A name that does not
  // start with `--` would read an ordinary property and is never read. The literal kinds are the
  // CustomPropertyReadKind values (this function runs in the page and cannot import the enum).
  const customProperties = (cs: CSSStyleDeclaration, wanted: readonly string[]): PageElementFacts["custom_properties"] => {
    if (wanted.length === 0) return undefined;
    const reads: NonNullable<PageElementFacts["custom_properties"]> = {};
    for (const name of wanted) {
      const value = cs.getPropertyValue(name);
      reads[name] = value === "" ? { kind: "missing" } : { kind: "value", value };
    }
    return reads;
  };

  const overflowExcessY = (el: Element): number => {
    if (el === document.documentElement || el === document.body)
      return Math.max(0, document.documentElement.scrollHeight - document.documentElement.clientHeight);
    return Math.max(0, el.scrollHeight - el.clientHeight);
  };

  // NOTE SIS-1815 KTD4 / ADR-0092:D2 — one record per node per observation call. The backdrop walk, the
  // compositing and transform checks and the user-select resolution all read ancestors, and many observed
  // elements share one ancestor chain; without the memo every ancestor's style and both pseudo-elements
  // would be read once per element (elements × depth). It is a closure local to this call, so the function
  // stays self-contained and nothing is kept across captures.
  type NodeFacts = {
    cs: CSSStyleDeclaration;
    pseudoPaints?: boolean;
    userSelect?: string;
  };
  const memo = new Map<Element, NodeFacts>();
  const factsOf = (el: Element): NodeFacts => {
    let f = memo.get(el);
    if (f === undefined) {
      f = { cs: getComputedStyle(el) };
      memo.set(el, f);
    }
    return f;
  };
  /** The parent in the composed tree: an open shadow root's children walk to its host. */
  const composedParent = (el: Element): Element | null => {
    const p = el.parentNode;
    if (typeof ShadowRoot !== "undefined" && p instanceof ShadowRoot) return p.host;
    return el.parentElement;
  };
  const TRANSPARENT = "rgba(0, 0, 0, 0)";
  const hasImage = (cs: CSSStyleDeclaration): boolean => !/^\s*none(\s*,\s*none)*\s*$/.test(cs.backgroundImage) && cs.backgroundImage !== "";
  // NOTE SIS-1815 review i-lfl2 / ADR-0094:D41 — one paint predicate, every place the walk asks "does this
  // paint here": a foreign entry in the sample, and each rendering ::before/::after of a foreign entry or of a
  // walk layer (the subject, a passed ancestor, the stop). A box paints through its background color or
  // image, a border, a shadow or an outline; a pseudo-element also through its generated content (text or an
  // image). Two review cycles each added channels to one call site and left another on a narrower test, so
  // the channels live here once. It can only add refusals: behind anything but one solid color, no number.
  const shadowPaints = (shadow: string): boolean => {
    if (shadow === "none" || shadow === "") return false;
    // Each layer, split on the commas outside a color function: a layer whose color has zero alpha, or whose
    // lengths are all zero, paints nothing (the shape Tailwind fills its unused shadow variables with).
    return shadow.split(/,(?![^(]*\))/).some((layer) => {
      if (/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(layer)) return false;
      const lengths = layer.replace(/[a-z-]+\([^)]*\)/gi, "").match(/-?\d*\.?\d+px/g) ?? [];
      return lengths.some((l) => Number.parseFloat(l) !== 0);
    });
  };
  const bordersPaint = (cs: CSSStyleDeclaration): boolean =>
    (["top", "right", "bottom", "left"] as const).some((side) => {
      const style = cs.getPropertyValue(`border-${side}-style`);
      return style !== "none" && style !== "hidden" && pxOf(cs.getPropertyValue(`border-${side}-width`)) > 0 && cs.getPropertyValue(`border-${side}-color`) !== TRANSPARENT;
    });
  const outlinePaints = (cs: CSSStyleDeclaration): boolean =>
    cs.outlineStyle !== "none" && pxOf(cs.outlineWidth) > 0 && cs.outlineColor !== TRANSPARENT;
  /** A box's own paint channels: background color or image, border, shadow, outline. */
  const boxPaints = (cs: CSSStyleDeclaration): boolean => cs.backgroundColor !== TRANSPARENT || hasImage(cs) || bordersPaint(cs) || shadowPaints(cs.boxShadow) || outlinePaints(cs);
  /**
   * A `::before`/`::after` that renders (content other than none/normal, displayed) and paints through any
   * channel: its box's, or generated content other than the empty string (text, an image, a counter).
   */
  const pseudoPaints = (el: Element): boolean => {
    const f = factsOf(el);
    if (f.pseudoPaints === undefined) {
      f.pseudoPaints = ["::before", "::after"].some((ps) => {
        const p = getComputedStyle(el, ps);
        if (p.content === "none" || p.content === "normal" || p.display === "none") return false;
        return boxPaints(p) || p.content !== '""';
      });
    }
    return f.pseudoPaints;
  };
  const compositing = (cs: CSSStyleDeclaration): boolean =>
    Number(cs.opacity) < 1 ||
    cs.getPropertyValue("filter") !== "none" ||
    cs.getPropertyValue("backdrop-filter") !== "none" ||
    cs.getPropertyValue("mix-blend-mode") !== "normal";

  // NOTE SIS-1815 KTD10 / ADR-0094:D49 — the identity test is syntactic on Chromium's serializations: a
  // translation is identity, every other value refuses (fails safe). It is a different question from the
  // `transformed` fact above (any transform at all), which stays as it is.
  const identityTransform = (t: string): boolean =>
    t === "none" || /^matrix\(1, 0, 0, 1, [^,]+, [^,]+\)$/.test(t) || /^matrix3d\(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, [^,]+, [^,]+, [^,]+, 1\)$/.test(t);
  const identityRotate = (v: string): boolean => v === "none" || /^(?:0 0 \S+ )?-?0+(?:\.0+)?(?:deg|rad|grad|turn)$/.test(v);
  const identityScale = (v: string): boolean => v === "none" || /^1(?: 1(?: 1)?)?$/.test(v);
  const linearIdentity = (cs: CSSStyleDeclaration): boolean =>
    identityTransform(cs.getPropertyValue("transform")) && identityRotate(cs.getPropertyValue("rotate")) && identityScale(cs.getPropertyValue("scale")) && (cs.getPropertyValue("zoom") === "" || cs.getPropertyValue("zoom") === "1");

  const pxOf = (v: string): number => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };
  const boxesOf = (el: Element, r: DOMRect, cs: CSSStyleDeclaration): PageBoxes => {
    const fragments = el.getClientRects().length;
    if (fragments !== 1) return { kind: "refused", reason: "not-one-fragment", detail: `getClientRects() returned ${fragments} rects` };
    const [bt, br, bb, bl] = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(pxOf) as [number, number, number, number];
    // NOTE ADR-0094:D49 as written: offset size beyond client size by more than the borders is reserved
    // scrollbar space. Both sizes are whole pixels while the borders are fractional, so the engine allows
    // 1 px of rounding (an engine tolerance, ADR-0092's D7/D8 clarification). An inline box's clientWidth
    // is 0 by definition, so its boxes refuse here: a refusal, never a wrong number.
    if (el instanceof HTMLElement) {
      const x = el.offsetWidth - el.clientWidth - (bl + br);
      const y = el.offsetHeight - el.clientHeight - (bt + bb);
      if (x > 1 || y > 1) return { kind: "refused", reason: "scrollbar-reserved", detail: `offset − client exceeds the borders by ${x}px across and ${y}px down` };
    }
    for (let node: Element | null = el; node !== null; node = composedParent(node)) {
      if (!linearIdentity(factsOf(node).cs)) return { kind: "refused", reason: "non-identity-transform", detail: `${node === el ? "the element" : "an ancestor"} (${node.tagName.toLowerCase()}) has a transform, rotate, scale or zoom that is not the identity` };
    }
    const [pt, pr, pb, pl] = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(pxOf) as [number, number, number, number];
    const padding_box = { x: r.x + bl, y: r.y + bt, width: Math.max(0, r.width - bl - br), height: Math.max(0, r.height - bt - bb) };
    const content_box = { x: padding_box.x + pl, y: padding_box.y + pt, width: Math.max(0, padding_box.width - pl - pr), height: Math.max(0, padding_box.height - pt - pb) };
    return { kind: "measured", content_box, padding_box };
  };

  // NOTE SIS-1815 KTD11 / ADR-0094:D46 — the value in use: the computed keyword, with `auto` resolved as CSS
  // UI 4 resolves it (an editable element is contain; else the parent's resolved none or all; else text).
  // The parent is the flat-tree parent CSS inheritance follows. Resolved top-down from the nearest node the
  // memo already holds, so each node resolves once per call.
  const flatParent = (el: Element): Element | null => (el as Element & { assignedSlot?: Element | null }).assignedSlot ?? composedParent(el);
  const editable = (el: Element): boolean => (el as HTMLElement).isContentEditable === true || (el.namespaceURI === "http://www.w3.org/1999/xhtml" && (el.localName === "textarea" || el.localName === "input"));
  const resolvedUserSelect = (el: Element): string => {
    const chain: Element[] = [];
    let node: Element | null = el;
    while (node !== null && factsOf(node).userSelect === undefined) {
      chain.push(node);
      node = flatParent(node);
    }
    let parent = node === null ? undefined : factsOf(node).userSelect;
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const n = chain[i]!;
      const f = factsOf(n);
      const computed = f.cs.getPropertyValue("user-select");
      const value = computed !== "auto" ? computed : editable(n) ? "contain" : parent === "none" || parent === "all" ? parent : "text";
      f.userSelect = value;
      parent = value;
    }
    return factsOf(el).userSelect ?? "";
  };

  // NOTE SIS-1815 KTD8 / ADR-0094:D50–D51 — the backdrop walk. From the element's own background up its
  // composed ancestors: a layer that paints no box (display: contents, visibility other than visible) is
  // skipped, a transparent background is passed, a translucent one is kept, and the walk stops at the
  // first background Chromium does not serialize as `rgba(` (its opaque sRGB form is `rgb(`). That stop is
  // a pre-filter the core re-checks with the color normalizer, so a `color(srgb …)` stop ends as a refusal,
  // never a number. The page records raw strings only; the ratio is the core's (KTD1). The refusals are
  // checked in one fixed order, so the recorded reason is the same from run to run.
  const SVG_NS_URI = "http://www.w3.org/2000/svg";
  // NOTE SIS-1815 review i-giwu / ADR-0094:D41 — what the sample counts as painting behind the text. D51
  // names an element "whose own background paints"; D41 rules that behind anything other than one solid
  // color the row is unverified, so an element that paints anything there — replaced or graphic content, a
  // native control, its box's paint (boxPaints), its own text, a rendering pseudo-element that paints
  // (pseudoPaints) — is a foreign painter too. Only an element that paints none of these is passed; the
  // rule can only add refusals, never a number.
  const REPLACED = new Set(["img", "picture", "video", "canvas", "iframe", "embed", "object", "input", "button", "select", "textarea", "meter", "progress"]);
  const ownText = (e: Element): boolean => Array.from(e.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "");
  const paintsAnything = (e: Element): boolean => {
    if (boxPaints(factsOf(e).cs) || pseudoPaints(e) || ownText(e)) return true;
    return e.namespaceURI === SVG_NS_URI || (e.namespaceURI === "http://www.w3.org/1999/xhtml" && REPLACED.has(e.localName));
  };
  const contrastOf = (el: Element, r: DOMRect, cs: CSSStyleDeclaration): PageContrast => {
    const refuse = (reason: PageContrastRefusal, detail: string): PageContrast => ({ kind: "refused", reason, detail });
    const walk: Element[] = [];
    const kept: string[] = [];
    let stop: Element | undefined;
    for (let node: Element | null = el; node !== null; node = composedParent(node)) {
      const ncs = factsOf(node).cs;
      if (ncs.display === "contents" || ncs.visibility !== "visible") continue;
      walk.push(node);
      const bg = ncs.backgroundColor;
      if (bg === TRANSPARENT) continue;
      kept.push(bg);
      if (!bg.startsWith("rgba(")) {
        stop = node;
        break;
      }
    }
    const svg = el.namespaceURI === SVG_NS_URI;
    if (!(r.width > 0 && r.height > 0) || !cssVisible(el)) return refuse("not-painted", "the element has no layout box or is not css-visible, so it paints no text");
    if (svg) return refuse("svg-element", "an SVG element's text is painted with fill, not color");
    if (cs.getPropertyValue("-webkit-text-fill-color") !== cs.color) return refuse("text-clip-or-fill", `-webkit-text-fill-color "${cs.getPropertyValue("-webkit-text-fill-color")}" differs from color "${cs.color}"`);
    const clipped = walk.find((n) => factsOf(n).cs.getPropertyValue("background-clip").split(",").some((v) => v.trim() === "text"));
    if (clipped !== undefined) return refuse("text-clip-or-fill", `a layer of the walk (${clipped.tagName.toLowerCase()}) has background-clip: text`);
    for (let node: Element | null = el; node !== null; node = composedParent(node)) {
      if (compositing(factsOf(node).cs)) return refuse("compositing", `${node === el ? "the element" : "an ancestor"} (${node.tagName.toLowerCase()}) has opacity below 1, a filter, a backdrop-filter or a blend mode`);
    }
    for (const node of walk) {
      const ncs = factsOf(node).cs;
      if (hasImage(ncs)) return refuse("background-image", `a layer of the walk (${node.tagName.toLowerCase()}) paints background-image: ${ncs.backgroundImage.slice(0, 120)}`);
      if (pseudoPaints(node)) return refuse("painting-pseudo-element", `a layer of the walk (${node.tagName.toLowerCase()}) has a ::before or ::after that paints there (a background, border, shadow, outline or generated content)`);
    }
    if (stop === undefined) return refuse("no-opaque-layer", "the walk reached the root with no opaque layer; the browser's default canvas is not one known color");
    // The sample: the paint stack at the border-box center, in the element's own tree (a document's
    // elementsFromPoint retargets shadow content to its host and hides the inner stack).
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let sampled = false;
    if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
      const root = el.getRootNode() as Document | ShadowRoot;
      const stack = typeof root.elementsFromPoint === "function" ? root.elementsFromPoint(cx, cy) : [];
      const at = stack.indexOf(el);
      if (at >= 0) {
        sampled = true;
        // Every composed ancestor is accounted for: one between the element and the stop is a walk layer
        // (or paints no box), and one above the stop paints beneath it. Only entries between the element and
        // the stop are scanned; when the element is its own stop (its own opaque fill, review i-gvvo) nothing
        // below it is behind its text. Without the stop in the list (pointer-events: none) every entry below
        // the element is scanned, which can only add refusals.
        const ancestors = new Set<Element>();
        for (let node: Element | null = el; node !== null; node = composedParent(node)) ancestors.add(node);
        const end = stack.indexOf(stop);
        const below = end >= at ? stack.slice(at + 1, end) : stack.slice(at + 1);
        const foreign = below.find((e) => !ancestors.has(e) && paintsAnything(e));
        if (foreign !== undefined) return refuse("foreign-painter", `something that is not a layer of the walk (${foreign.tagName.toLowerCase()}) paints behind the element's center`);
      }
    }
    if (!sampled) {
      const positioned = walk.find((n) => n !== stop && (factsOf(n).cs.position === "absolute" || factsOf(n).cs.position === "fixed"));
      if (positioned !== undefined) return refuse("positioned-unsampled", `the walk passed a ${factsOf(positioned).cs.position} layer (${positioned.tagName.toLowerCase()}), which needs the sample, and the element's center is not in the paint stack on screen`);
    }
    return { kind: "walked", foreground: cs.color, layers: kept, sample: sampled ? "ran" : "not-run" };
  };

  // A pointer must reach this control or its child. Unlike a text occlusion
  // sample, hitting only a parent (or being offscreen) cannot establish that.
  function activation(el: Element, r: DOMRect, hit: Element | null) {
    let inert = false;
    let aria_disabled = false;
    for (let node: Element | null = el; node; node = flatParent(node)) {
      inert ||= node.hasAttribute("inert");
      aria_disabled ||= node.getAttribute("aria-disabled")?.toLowerCase() === "true";
    }
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    let center_hit = false;
    for (let node = hit; node; node = flatParent(node)) {
      if (node === el) {
        center_hit = true;
        break;
      }
    }
    return { disabled: el.matches(":disabled"), inert, aria_disabled, center_hit };
  }

  // innerText alone includes opacity-zero text. Keep DOM text in reading
  // order only when the text node itself occupies visible space. Never add
  // a separator at an element boundary: markup can split a single word.
  function visibleSequence(region: Element) {
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const parts: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let parent = node.parentElement;
      // display:contents has no box for checkVisibility, yet its text can
      // occupy space. Keep its inherited visibility and test the next box.
      if (parent && factsOf(parent).cs.visibility !== "visible") continue;
      while (parent && factsOf(parent).cs.display === "contents") parent = parent.parentElement;
      if (!parent || !cssVisible(parent)) continue;
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width && rect.height && !clippedByAncestor(node, rect)) parts.push(node.nodeValue!);
    }
    return parts.join("");
  }

  // Reduce image presence here. URLs and inline image bytes do not belong in a design receipt.
  const imagePresence = (cs: CSSStyleDeclaration) => {
    const image = cs.backgroundImage;
    return !image || image === "none" ? image : "present";
  };

  function readStyle(el: Element, fields: Set<string>): PageElementFacts["computed_style"] {
    const values: Record<string, string> = {};
    for (const key of fields) {
      if (key.startsWith("attribute:") || key.startsWith("--")) continue;
      if (/^(rect|svg_subpaths|document_order|scope|css_visible|activation|visible_sequence|rendered_text|show|aria|custom_property|resolved_count|overflow_[xy]_excess_px|user_select|mask_geometry|scroll_left_px|drawn_marks|text|text_content|attributes|contrast_ratio|content_box|padding_box)(\.|$)/.test(key)) continue;
      // A geometry, attribute or count read has no style dependency.
      const cs = factsOf(el).cs;
      if (key === "border_width") values[key] = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(" ");
      else if (key === "border_radius") values[key] = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(" ");
      else if (key === "background_image") values[key] = imagePresence(cs);
      else values[key] = cs.getPropertyValue(key.replaceAll("_", "-"));
    }
    return values;
  }
  // Preserve the exact DOM spelling and distinguish an absent attribute from an empty one.
  function attributesOf(el: Element, fields?: Set<string>) {
    if (!fields || fields.has("attributes")) return Object.fromEntries(Array.from(el.attributes, a => [a.name, a.value]));
    const pairs: [string, string][] = [];
    for (const field of fields) {
      if (!field.startsWith("attribute:")) continue;
      const name = field.slice("attribute:".length);
      const attr = el.getAttributeNode(name);
      if (attr?.name === name) pairs.push([name, attr.value]);
    }
    return Object.fromEntries(pairs);
  }

  const fullStyle = (cs: CSSStyleDeclaration): PageElementFacts["computed_style"] => ({
    font_size: cs.fontSize,
    line_height: cs.lineHeight,
    font_weight: cs.fontWeight,
    text_transform: cs.textTransform,
    letter_spacing: cs.letterSpacing,
    font_family: cs.fontFamily,
    font_style: cs.fontStyle,
    color: cs.color,
    background_color: cs.backgroundColor,
    border_top_width: cs.borderTopWidth,
    border_style: cs.borderStyle,
    pointer_events: cs.pointerEvents,
    background_image: imagePresence(cs),
    border_top_style: cs.borderTopStyle,
    border_top_color: cs.borderTopColor,
    border_left_width: cs.borderLeftWidth,
    border_left_color: cs.borderLeftColor,
    box_shadow: cs.boxShadow,
    display: cs.display,
    visibility: cs.visibility,
    row_gap: cs.rowGap,
    // NOTE SIS-1318 (ADR-0092 D7 — quantified realization). DSB-9200's control/selection clauses are
    // stated in border, outline, radius, shadow and opacity terms; without these raw values every
    // "2px border" / "ink outline" / "inset shadow" clause could only be routed to a reviewer.
    // Bottom and right widths beside the top/left ones above: the rules these serve are uniform
    // boxes, and the four widths together reject the one-sided "divider line" substitute.
    border_bottom_width: cs.borderBottomWidth,
    border_right_width: cs.borderRightWidth,
    border_top_left_radius: cs.borderTopLeftRadius,
    outline_width: cs.outlineWidth,
    outline_style: cs.outlineStyle,
    outline_color: cs.outlineColor,
    opacity: cs.opacity,
    position: cs.position,
    // Four sides / four corners joined in CSS order (top right bottom left; tl tr br bl) so the
    // operator can demand a UNIFORM border (min of the four) and a bounded radius (max of the four).
    border_width: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(" "),
    border_right_color: cs.borderRightColor,
    border_bottom_color: cs.borderBottomColor,
    border_left_style: cs.borderLeftStyle,
    border_radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(" "),
    text_decoration_line: cs.textDecorationLine,
    overflow_x: cs.overflowX,
    // NOTE SIS-1769 — the SVG paint a DSB token census or series-color clause is stated in. Raw
    // computed strings; the operator normalizes (a paint server stays a `url(…)` string here).
    fill: cs.fill,
    stroke: cs.stroke,
    stroke_width: cs.strokeWidth,
    stroke_dasharray: cs.strokeDasharray,
    // NOTE SIS-1815 — read by their CSS names, exactly the strings getComputedStyle serializes; the
    // operators normalize them (KTD1).
    text_overflow: cs.getPropertyValue("text-overflow"),
    overflow_y: cs.getPropertyValue("overflow-y"),
    max_height: cs.getPropertyValue("max-height"),
    transform: cs.getPropertyValue("transform"),
    rotate: cs.getPropertyValue("rotate"),
    scale: cs.getPropertyValue("scale"),
    animation_name: cs.getPropertyValue("animation-name"),
    white_space: cs.getPropertyValue("white-space"),
    // NOTE SIS-1819 / ADR-0094:D97 — on every element, `none` included: computed-style@1 reads `none` as no fade,
    // so an element whose mask is unread could never be told from one that has none.
    mask_image: cs.getPropertyValue("mask-image"),
  });

  const describe = (el: Element, names: readonly string[] = [], fields?: Set<string>): PageElementFacts => {
    const needs = (key: string) => !fields || fields.has(key);
    const reads = names.length ? customProperties(factsOf(el).cs, names) : undefined;
    // One layout read per element: every geometric fact below derives from this rect.
    const r = bounds(el);
    const checkOcclusion = needs("text") || needs("rendered_text") || needs("visible_sequence");
    const center = checkOcclusion || needs("activation") ? centerSample(r) : null;
    // NOTE SIS-1367 #8 — a stroked straight SVG segment (an edge path drawn as one horizontal or
    // vertical line) has a ZERO-thickness bounding box: getBoundingClientRect excludes the stroke.
    // It still paints, so for SVG geometry an extent on either axis is a layout box; demanding both
    // made every straight edge unmeasurable and a `connects` rule could never judge it.
    const svgGeometry =
      typeof SVGGeometryElement !== "undefined" && el instanceof SVGGeometryElement;
    // A `path` draws one subpath per absolute/relative moveto; every other geometry element draws one.
    const subpaths = !svgGeometry || !needs("svg_subpaths")
      ? undefined
      : el.tagName.toLowerCase() === "path"
        ? ((el.getAttribute("d") ?? "").match(/[Mm]/g)?.length ?? 0)
        : 1;
    return {
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      computed_style: fields ? readStyle(el, fields) : fullStyle(factsOf(el).cs),
      text: {
        ...(needs("text") || needs("text_content") ? { text_content: el.textContent ?? "" } : {}),
        ...(needs("visible_sequence") ? { visible_sequence: visibleSequence(el) } : {}),
        ...(needs("rendered_text") ? { rendered_text: (el as HTMLElement).innerText ?? "" } : {}),
      },
      ...(needs("activation") ? { activation: activation(el, r, center) } : {}),
      facts: {
        ...(fields ? { projected: true as const } : {}),
        present: true,
        has_layout_box: svgGeometry ? r.width > 0 || r.height > 0 : r.width > 0 && r.height > 0,
        ...(needs("text") || needs("show") || needs("css_visible") ? { css_visible: cssVisible(el) } : {}),
        ...(needs("text") || needs("show") || needs("visible_sequence") ? { clipped_by_ancestor: clippedByAncestor(el, r) } : {}),
        ...(checkOcclusion ? { occluded_sample: occludedSample(el, center) } : {}),
        ...(needs("text") ? { transformed: isTransformed(el) } : {}),
      },
      attributes: attributesOf(el, fields),
      ...(needs("overflow_x_excess_px") ? { overflow_x_excess_px: overflowExcess(el) } : {}),
      ...(subpaths !== undefined ? { svg_subpaths: subpaths } : {}),
      ...(reads !== undefined ? { custom_properties: reads } : {}),
      ...(needs("drawn_marks") ? { drawn_marks: drawnMarks(el) } : {}),
      ...(needs("user_select") ? { user_select: { computed: factsOf(el).cs.getPropertyValue("user-select"), resolved: resolvedUserSelect(el) } } : {}),
      ...(needs("overflow_y_excess_px") ? { overflow_y_excess_px: overflowExcessY(el) } : {}),
      ...(!fields || [...fields].some(k => /^(content|padding)_box\./.test(k)) ? { boxes: boxesOf(el, r, factsOf(el).cs) } : {}),
      ...(needs("contrast_ratio") ? { contrast: contrastOf(el, r, factsOf(el).cs) } : {}),
      // NOTE SIS-1819 / ADR-0094:D97 as amended by PA-30 — the geometry is read on every element, not only where a
      // mask-image is set: the fade keys refuse any non-initial value, and a reader that skipped image-less elements
      // would leave a sized or offset mask unread.
      ...(needs("mask_geometry") ? { mask_geometry: {
        mask_size: factsOf(el).cs.getPropertyValue("mask-size"),
        mask_repeat: factsOf(el).cs.getPropertyValue("mask-repeat"),
        mask_position: factsOf(el).cs.getPropertyValue("mask-position"),
        mask_origin: factsOf(el).cs.getPropertyValue("mask-origin"),
        mask_clip: factsOf(el).cs.getPropertyValue("mask-clip"),
        mask_composite: factsOf(el).cs.getPropertyValue("mask-composite"),
        mask_mode: factsOf(el).cs.getPropertyValue("mask-mode"),
      } } : {}),
      // NOTE SIS-1819 / ADR-0094:D100 (PA-32) — the live offset, read here in the one observation and so before any
      // capture's `resetScrollForCapture`, which would report 0 for every scroller. Never clamped: an RTL scroller's
      // negative offset is the browser's own report, and computed-style@1 reads it as `start`.
      ...(needs("scroll_left_px") ? { scroll_left_px: el.scrollLeft } : {}),
    };
  };

  // NOTE SIS-1817 KTD4 / ADR-0094:D75 — scope membership is DOM containment in the composed tree: from each observed
  // element, itself included, walk `flatParent` (a slotted node reaches its assigned slot, so a scope element inside
  // an open shadow root that wraps the slot contains it; an open shadow root's children reach its host) and record the
  // index of every scope element met, an index into that scope subject's handles (document order, the same
  // `elementHandles()` call as every subject). Geometry is never read: a part drawn outside its row is still in it.
  // Only the scope ids the rules name are recorded, so a run naming none adds no key and keeps its snapshot ids.
  const scopeIndexes = (arg.scope_reads ?? []).flatMap((id) => {
    const scopeSubject = arg.subjects.find((x) => x.semantic_id === id);
    return scopeSubject === undefined ? [] : [{ id, index: new Map(scopeSubject.elements.map((el, i) => [el, i] as const)) }];
  });
  const scopesOf = (el: Element): Record<string, number[]> => {
    const out: Record<string, number[]> = {};
    for (const { id, index } of scopeIndexes) {
      const met: number[] = [];
      for (let node: Element | null = el; node !== null; node = flatParent(node)) {
        const i = index.get(node);
        if (i !== undefined) met.push(i);
      }
      out[id] = met.sort((a, b) => a - b);
    }
    return out;
  };
  // NOTE SIS-1819 KTD4 / ADR-0094:D84 — document order is a rank in ONE pre-order walk of the composed tree: an
  // element's open shadow root is walked before its light children, so shadow content sits at its host's place (a
  // slotted light child is reached in the light pass, at its host's place too). The walk is iterative (a deep DOM
  // never overflows the stack) and runs only when a text form names a subject, and only the listed subjects' elements
  // record the rank, so a run with no text form gains no key and keeps its snapshot ids. `compareDocumentPosition`
  // is not used: it orders the light DOM only and cannot compare across shadow roots.
  const ordered = new Set<Element>((arg.text_reads ?? []).flatMap((id) => arg.subjects.find((x) => x.semantic_id === id)?.elements ?? []));
  const orderOf = new Map<Element, number>();
  if (ordered.size > 0) {
    let rank = 0;
    const stack: Element[] = [document.documentElement];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (ordered.has(node)) orderOf.set(node, rank);
      rank += 1;
      // Pushed in reverse so the first child pops first: shadow children, then light children.
      const next = [...(node.shadowRoot === null ? [] : Array.from(node.shadowRoot.children)), ...Array.from(node.children)];
      for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]!);
    }
  }
  const withOrder = (el: Element, facts: PageElementFacts & { scopes?: Record<string, number[]> }) => {
    const order = orderOf.get(el);
    return order === undefined ? facts : { ...facts, document_order: order };
  };
  const selected = arg.observe_subjects === undefined ? undefined : new Set(arg.observe_subjects);
  const groups = arg.subjects.filter(s => arg.fields ? Object.hasOwn(arg.fields, s.semantic_id) : !selected || selected.has(s.semantic_id));
  // One union per actual node, even when different semantic names resolve to the same element.
  // Count-only groups retain their multiplicity without expanding N element payloads.
  const byNode = new Map<Element, Set<string>>();
  const cache = new Map<Element, PageElementFacts>();
  if (arg.fields) for (const group of groups) {
    for (const el of group.elements) {
      const reads = byNode.get(el) ?? new Set<string>();
      for (const name of arg.fields[group.semantic_id]!) reads.add(name);
      byNode.set(el, reads);
    }
  }
  const subjects = groups.map(s => {
    const fields = arg.fields?.[s.semantic_id];
    if (fields?.length === 1 && fields[0] === "resolved_count" && !scopeIndexes.length)
      return { semantic_id: s.semantic_id, resolved_count: s.elements.length, elements: [] };
    const wanted = (s.custom_property_names ?? []).filter(name => name.startsWith("--"));
    return { semantic_id: s.semantic_id, elements: s.elements.map(el => {
      const reads = byNode.get(el);
      const names = reads ? [...reads].filter(key => key.startsWith("--")) : wanted;
      const facts = cache.get(el) ?? describe(el, names, reads?.has("*") ? undefined : reads);
      if (reads) cache.set(el, facts);
      return withOrder(el, scopeIndexes.length ? { ...facts, scopes: scopesOf(el) } : facts);
    }) };
  });

  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node !== null && node !== document.body && parts.length < 6) {
      const parent: Element | null = node.parentElement;
      const idx =
        parent === null
          ? 1
          : Array.from(parent.children)
              .filter((c) => c.tagName === node!.tagName)
              .indexOf(node) + 1;
      parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${idx})`);
      node = parent;
    }
    return "body > " + parts.join(" > ");
  };

  const unbound: PageObservation["unbound_native_controls"] = [];
  if (arg.scope !== null) {
    const natives = arg.scope.querySelectorAll(
      "button, a[href], input, select, textarea, [role=button]",
    );
    for (const el of Array.from(natives)) {
      if (boundSet.has(el)) continue;
      // A native control nested inside a BOUND control (an icon button's inner <a>) is accounted for by its bound ancestor.
      const insideBoundControl = [...boundSet].some(
        (b) => b !== el && b.contains(el) && b.matches("button, a[href], [role=button]"),
      );
      if (insideBoundControl) continue;
      unbound.push({
        locator: pathOf(el),
        tag: el.tagName.toLowerCase(),
        rect: rectOf(el),
        text_content: (el.textContent ?? "").trim(),
      });
    }
  }

  return {
    subjects,
    unbound_native_controls: unbound,
  };
}
