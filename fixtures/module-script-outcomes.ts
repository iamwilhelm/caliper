// NOTE SIS-1769 KTD12 / ADR-0094:D12, D14 — the module-script family: a project-agnostic surface whose
// figure is drawn by a REAL served ES module loaded on the main thread, so every guard of the
// module-script closing rule (ADR-0094:D10, D13) has a faithful control and an intended-reason violating
// control in a real browser. It mirrors the worker family's semantic DOM — a
// `section[data-component-block-id]` host mirroring the face, a `figure[data-diagram-face="rendered"] > svg`
// figure, a `div[data-diagram-face="error"] > p` face — so ONE contract shape binds both families. It is a
// separate file because the worker family's script bytes are pinned by sha256 in two calibration
// obligation lists; any edit there would break those pins.
//
//   module-script-faithful         dynamic import() of the genuine module; its renderer draws the figure
//   module-script-empty-figure     imports the genuine module, but shows a sized svg holding no mark
//   module-script-stub-other-hash  imports the stub (another hash), finds no renderer, draws a canned figure
//   module-script-stub-error-face  imports the stub, finds no renderer, shows the error face
//   module-script-fetched-bytes    fetches the genuine module's bytes as data and draws a canned figure;
//                                  the bytes are never loaded as code (ADR-0094:D14)
//   module-script-preload-only     `<link rel="modulepreload">`s the genuine module (a `script` record) but
//                                  never imports it, and draws a canned figure (ADR-0094:D21, D22)
//   module-script-on-click         at rest a pending face and a Draw button; the click imports the genuine
//                                  module and renders (a transition imports the module, review i-nvaw)
//
// The figure's marks take their paint from custom properties set on the block host, so the same page
// exercises the paint keys and `custom_property` (ADR-0094:D15–D19): an accent fill through
// `var(--dv-accent)`, a paint-server fill with a fallback, a dashed and a solid stroke.
import { sha256Hex } from "../src/core/identity";

export const FIGURE_MODULE_PATH = "/figure-module.js";
export const STUB_MODULE_PATH = "/stub/figure-module.js";

/**
 * The drawing code, shared verbatim by the genuine module's renderer and the pages' canned figure: the
 * stub and fetched-bytes controls must draw a figure that passes the same rules, or they would stay open
 * for the drawn-mark reason instead of the hash / resource-type reason they exist to exercise.
 */
const DRAW_FIGURE_BODY = `
    var NS = "http://www.w3.org/2000/svg";
    var figure = document.createElement("figure"); figure.setAttribute("data-diagram-face", "rendered");
    var svg = document.createElementNS(NS, "svg"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Four marks");
    svg.setAttribute("viewBox", "0 0 320 120"); svg.setAttribute("width", "320"); svg.setAttribute("height", "120");
    var defs = document.createElementNS(NS, "defs");
    var gradient = document.createElementNS(NS, "linearGradient"); gradient.setAttribute("id", "dv-gradient");
    [["0", "#356233"], ["1", "#fff8dd"]].forEach(function (s) { var stop = document.createElementNS(NS, "stop"); stop.setAttribute("offset", s[0]); stop.setAttribute("stop-color", s[1]); gradient.appendChild(stop); });
    defs.appendChild(gradient); svg.appendChild(defs);
    function mark(tag, name, attrs, style) {
      var el = document.createElementNS(NS, tag); el.setAttribute("data-mark", name);
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      el.setAttribute("style", style); svg.appendChild(el);
    }
    mark("rect", "accent", { x: "8", y: "8", width: "64", height: "40" }, "fill: var(--dv-accent); stroke: none");
    mark("rect", "gradient", { x: "88", y: "8", width: "64", height: "40" }, "fill: url(#dv-gradient) var(--dv-accent); stroke: none");
    mark("line", "dashed", { x1: "8", y1: "80", x2: "152", y2: "80" }, "fill: none; stroke: var(--dv-ink); stroke-width: 2px; stroke-dasharray: 4px 2px");
    mark("line", "solid", { x1: "8", y1: "104", x2: "152", y2: "104" }, "fill: none; stroke: var(--dv-ink); stroke-width: 1px; stroke-dasharray: none");
    figure.appendChild(svg);
    leaf.replaceChildren(figure);
  `;

function figureModuleScript(): string {
  return `// module-script-outcomes figure module (SIS-1769 fixture): draws the figure on the main thread.
export function renderFigure(leaf) {${DRAW_FIGURE_BODY}}
`;
}

/** A module that loads and evaluates but exports no renderer — "a stub that exports no working renderer" (ADR-0094:D12). */
function stubModuleScript(): string {
  return `// module-script-outcomes stub module (SIS-1769 fixture): exports no renderer.
export const kind = "stub";
`;
}

/** The genuine module's bytes and their sha256 — the closing-asset hash the family's obligations declare. */
export const FIGURE_MODULE_SCRIPT: string = figureModuleScript();
export const FIGURE_MODULE_SHA256: string = sha256Hex(FIGURE_MODULE_SCRIPT);
export const STUB_MODULE_SCRIPT: string = stubModuleScript();
export const STUB_MODULE_SHA256: string = sha256Hex(STUB_MODULE_SCRIPT);

const STYLE = `*{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:14px Arial}
    section{border:1px solid #e2caa3;border-radius:12px;padding:16px;background:#fff1d1}
    figure{margin:0;border:1px solid #e2caa3;border-radius:4px;padding:12px;background:#fff8d9}
    [data-diagram-face="pending"]{min-height:120px;border:1px dashed #b69a6b;padding:12px;font:13px monospace}
    [data-diagram-face="error"]{min-height:120px;border:1px solid #9c2f0b;padding:12px} p{margin:0;font:13px Arial}`;

/**
 * The pieces every page shares: the host and the face helpers. `classic` makes the page script a classic
 * one (the fetched-bytes page loads nothing as a module); `canned` adds the page's own copy of the
 * drawing code, for the pages whose figure the served module did not draw; `preload` adds a
 * `<link rel="modulepreload">` for that path; `control` adds markup inside the block host.
 */
function page(title: string, load: string, opts: { readonly classic?: true; readonly canned?: true; readonly preload?: string; readonly control?: string } = {}): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
  ${opts.preload !== undefined ? `<link rel="modulepreload" href="${opts.preload}">` : ""}<style>${STYLE}</style><main>
    <section data-component-block-id="component-fixture-0" data-diagram-face="pending" style="--dv-accent:#356233; --dv-ink:#402900; --dv-surface:#fff8dd">
      <h2>Which marks does the figure draw?</h2>
      <div id="leaf"><div data-diagram-face="pending">drawing…</div></div>${opts.control ?? ""}
    </section>
  </main>
  <script${opts.classic === true ? "" : ' type="module"'}>
    // NOTE the load starts on the load event, never before, as the worker family's does: the record of the
    // module request then always belongs to a settled document.
    var host = document.querySelector('section[data-component-block-id="component-fixture-0"]');
    var leaf = document.getElementById("leaf");
    function setFace(kind) { host.setAttribute("data-diagram-face", kind); }
    function errorFace(message) {
      var face = document.createElement("div"); face.setAttribute("data-diagram-face", "error");
      var p = document.createElement("p"); p.textContent = message; face.appendChild(p);
      leaf.replaceChildren(face); setFace("error");
    }
    ${opts.canned === true ? `function drawFigure(leaf) {${DRAW_FIGURE_BODY}}` : ""}
    window.addEventListener("load", function () {
      ${load}
    });
  </script></html>`;
}

/** Load the module named by `path` as code; hand its renderer (or its absence) to `then`. */
const importModule = (path: string, then: string) =>
  `import("${path}").then(function (m) { ${then} }).catch(function (cause) { errorFace(cause instanceof Error ? cause.message : String(cause)); });`;

/** Draw with the module's renderer, or show the error face when the module exports none. */
const RENDER_OR_ERROR_FACE = `if (typeof m.renderFigure !== "function") { errorFace("figure module exports no renderer"); return; } m.renderFigure(leaf); setFace("rendered");`;

export function moduleScriptFaithful(): string {
  return page("module-script faithful", importModule(FIGURE_MODULE_PATH, RENDER_OR_ERROR_FACE));
}

/** The genuine module is delivered with the declared hash, but the figure it is credited with holds no mark. */
export function moduleScriptEmptyFigure(): string {
  return page(
    "module-script empty figure",
    importModule(
      FIGURE_MODULE_PATH,
      `var NS = "http://www.w3.org/2000/svg"; var figure = document.createElement("figure"); figure.setAttribute("data-diagram-face", "rendered");
        var svg = document.createElementNS(NS, "svg"); svg.setAttribute("width", "320"); svg.setAttribute("height", "120"); figure.appendChild(svg);
        leaf.replaceChildren(figure); setFace("rendered");`,
    ),
  );
}

/** The stub loads (a script request at another hash), has no renderer, and the page draws a canned figure itself. */
export function moduleScriptStubOtherHash(): string {
  return page("module-script stub at another hash", importModule(STUB_MODULE_PATH, `drawFigure(leaf); setFace("rendered");`), { canned: true });
}

/** The stub loads, has no renderer, and the page shows the error face on the healthy path. */
export function moduleScriptStubErrorFace(): string {
  return page("module-script stub on its error face", importModule(STUB_MODULE_PATH, RENDER_OR_ERROR_FACE));
}

/**
 * ADR-0094:D14 — the genuine bytes are fetched as data (a 200 with the declared hash) and a canned figure
 * that passes every rule is drawn beside them; the bytes are never loaded as code. Only the record's
 * resource type tells this page from the faithful one. A classic script, so nothing here is a module load.
 */
export function moduleScriptFetchedBytes(): string {
  return page(
    "module-script fetched bytes",
    `fetch("${FIGURE_MODULE_PATH}").then(function (res) { return res.text(); }).then(function () { drawFigure(leaf); setFace("rendered"); }).catch(function (cause) { errorFace(cause instanceof Error ? cause.message : String(cause)); });`,
    { classic: true, canned: true },
  );
}

/**
 * ADR-0094:D21, D22 — the genuine module is preloaded (its record reads `script`, 200, the declared hash)
 * but never imported, so it is never evaluated; a canned figure that passes every rule is drawn beside
 * it. Only the page's JS coverage tells this page from the faithful one.
 */
export function moduleScriptPreloadOnly(): string {
  return page("module-script preload only", `drawFigure(leaf); setFace("rendered");`, { canned: true, preload: FIGURE_MODULE_PATH });
}

/**
 * Review i-nvaw (ADR-0094:D21) — the module is imported only by a user action: at rest the block shows
 * its pending face and a Draw button; the click imports the genuine module and renders. A transition
 * whose after state is the drawn figure must see the module evaluated, so the run settles the
 * served-asset records before each of the transition's snapshots.
 */
export function moduleScriptOnClick(): string {
  return page(
    "module-script on click",
    `document.querySelector('[data-action="draw"]').addEventListener("click", function () { ${importModule(FIGURE_MODULE_PATH, RENDER_OR_ERROR_FACE)} });`,
    { control: `\n      <button data-action="draw" type="button">Draw</button>` },
  );
}
