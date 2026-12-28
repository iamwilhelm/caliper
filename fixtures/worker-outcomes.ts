// NOTE SIS-1341 KTD8 / ADR-0094 D7 — the worker-outcomes family: a project-agnostic surface with a
// REAL served Worker script so every outcome-matrix guard has a faithful control and an
// intended-reason violating control in a real browser (mocks cannot stand in for a Worker that
// never answers). The page mirrors the product's semantic DOM (investigation F9) so ONE contract
// shape binds fixture and product: a `section[data-component-block-id]` host mirroring the diagram
// face, a `figure[data-diagram-face="rendered"] > svg > g[data-id]` figure, and a
// `div[data-diagram-face="error"] > pre + p` face that retains the authored source. The Worker
// speaks the elk-shaped protocol (`register` → `{id, data}`; `layout` → `{id, data} | {id, error}`),
// which is also what the engine's generated stub speaks, so the same declared trigger induces
// `layout-rejection` on the fixture and on the product. Like elk-api, the page installs only
// `onmessage`: a Worker that never answers (404, abort, silence) is turned into `layout timeout`
// by the page's own 1 500 ms deadline — exactly the product's failure shape (investigation F8).
//
//   worker-outcomes-faithful           healthy render; the declared trigger induces the error face
//   worker-outcomes-invalid-source     raw editable text + a lint marker; no diagram block at all
//   worker-outcomes-broken-error-face  the error face drops the retained source (blind case iii)
//   worker-outcomes-missing-asset      the Worker path 404s: an AMBIENT failure, no trigger (case i)
//   worker-outcomes-fake-worker        fetch()es the genuine script (200, matching hash) but renders
//                                      canned geometry with NO Worker — SIS-1367 #3 / CRH-0035 control
//   worker-outcomes-unlabeled-nodes    the real Worker lays out, but node <text> labels are dropped (SIS-1367 #8)
//   worker-outcomes-disconnected-edges the real Worker lays out, but every edge path is the same
//                                      segment touching no node (SIS-1367 #8)
//   worker-outcomes-stub-edges         the real Worker lays out, every edge path has the connecting
//                                      segment's exact bounding box but is drawn as two stubs
//                                      (`M a L b M c L d`) touching both nodes and nothing between
import { sha256Hex } from "../src/core/identity";

export const WORKER_PATH = "/layout-worker.js";
const MISSING_WORKER_PATH = "/layout-worker-missing.js";

/** The authored D2 source of the shopping example, retained verbatim in the error face. */
const SOURCE_LINES = [
  "direction: right",
  "browser -> backend: search",
  'backend -> browser: "matching items"',
  "browser -> backend: selection",
  'backend -> browser: "updated basket"',
  "browser -> sync: changes",
  "sync -> backend: refresh",
];
const NODES = [
  { id: "browser", label: "Browser" },
  { id: "backend", label: "Backend" },
  { id: "sync", label: "Sync service" },
];
const EDGES = [
  { id: "browser -> backend", src: "browser", dst: "backend" },
  { id: "backend -> browser", src: "backend", dst: "browser" },
  { id: "browser -> backend#2", src: "browser", dst: "backend" },
  { id: "backend -> browser#2", src: "backend", dst: "browser" },
  { id: "browser -> sync", src: "browser", dst: "sync" },
  { id: "sync -> backend", src: "sync", dst: "backend" },
];

/**
 * The served layout Worker. A deterministic layered layout (direction right: browser, sync, backend
 * left to right — the same column order the real ELK produced on the served product); the exact
 * geometry is irrelevant to the rows, the protocol and the delivery are what the matrix observes.
 */
function layoutWorkerScript(): string {
  return `// worker-outcomes layout Worker (SIS-1341 fixture): elk-shaped protocol, deterministic layered layout.
self.onmessage = function (e) {
  var m = e.data || {};
  if (m.cmd === "register") { self.postMessage({ id: m.id, data: null }); return; }
  if (m.cmd !== "layout") { self.postMessage({ id: m.id, error: new Error("unknown command: " + m.cmd) }); return; }
  try {
    var graph = m.graph;
    var order = ["browser", "sync", "backend"];
    var nodes = graph.nodes.map(function (n) {
      var col = order.indexOf(n.id); if (col < 0) col = order.length;
      return { id: n.id, x: 20 + col * 140, y: 40, width: 96, height: 40 };
    });
    var byId = {}; nodes.forEach(function (n) { byId[n.id] = n; });
    var edges = graph.edges.map(function (ed, i) {
      var a = byId[ed.src], b = byId[ed.dst];
      if (!a || !b) throw new Error("unknown endpoint in edge " + ed.id);
      var dy = (i % 3) * 6;
      return { id: ed.id, points: [{ x: a.x + a.width / 2, y: a.y + a.height / 2 + dy }, { x: b.x + b.width / 2, y: b.y + b.height / 2 + dy }] };
    });
    self.postMessage({ id: m.id, data: { width: 20 + order.length * 140, height: 120, nodes: nodes, edges: edges } });
  } catch (err) { self.postMessage({ id: m.id, error: err }); }
};
`;
}

/** sha256 of the served script bytes — the closing-asset hash the fixture's obligations declare (AC7 / R25). */
export const LAYOUT_WORKER_SCRIPT: string = layoutWorkerScript();
export const LAYOUT_WORKER_SHA256: string = sha256Hex(LAYOUT_WORKER_SCRIPT);

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const BASE_RESET = "*{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:14px Arial}";

const STYLE = `${BASE_RESET}
    section{border:1px solid #e2caa3;border-radius:12px;padding:16px;background:#fff1d1}
    figure{margin:0;border:1px solid #e2caa3;border-radius:4px;padding:12px;background:#fff8d9;overflow-x:auto}
    [data-diagram-face="pending"]{min-height:120px;border:1px dashed #b69a6b;padding:12px;font:13px monospace}
    [data-diagram-face="error"]{min-height:120px;border:1px solid #9c2f0b;padding:12px}
    pre{margin:0 0 8px;font:12px monospace;white-space:pre-wrap} p{margin:0;font:13px Arial}
    svg text{font:13px Arial;fill:#493400}`;


/** The faithful layout path: a real Worker constructed from the served script, elk-shaped protocol, 1 500 ms deadline. */
function workerLayout(workerPath: string): string {
  return `window.addEventListener("load", function () {
      var settled = false;
      var worker = new Worker("${workerPath}");
      var next = 0; var resolvers = {};
      function post(msg) { var id = next++; msg.id = id; return new Promise(function (resolve, reject) { resolvers[id] = { resolve: resolve, reject: reject }; worker.postMessage(msg); }); }
      worker.onmessage = function (answer) { var r = resolvers[answer.data.id]; if (!r) return; delete resolvers[answer.data.id]; if (answer.data.error) r.reject(answer.data.error); else r.resolve(answer.data.data); };
      post({ cmd: "register", algorithms: ["layered"] }).catch(function () {});
      var deadline = new Promise(function (_, reject) { setTimeout(function () { reject(new Error("layout timeout")); }, DEADLINE_MS); });
      Promise.race([post({ cmd: "layout", graph: GRAPH }), deadline]).then(function (geometry) {
        if (settled) return; settled = true; render(geometry);
      }).catch(function (cause) {
        if (settled) return; settled = true; errorFace(cause instanceof Error ? cause.message : String(cause));
      });
    });`;
}

/**
 * SIS-1367 #3 (CRH-0035) — the harness attack: the page fetches the GENUINE script (the session records a
 * 200 with the declared hash) and then renders geometry it computed itself, never constructing a Worker.
 * Every figure rule passes; only `worker_started: false` on the record tells the two apart.
 */
function fetchCannedLayout(workerPath: string): string {
  return `window.addEventListener("load", function () {
      fetch("${workerPath}").then(function (res) { return res.text(); }).then(function () {
        var order = ["browser", "sync", "backend"];
        var nodes = GRAPH.nodes.map(function (n) { var col = order.indexOf(n.id); return { id: n.id, x: 20 + col * 140, y: 40, width: 96, height: 40 }; });
        var byId = {}; nodes.forEach(function (n) { byId[n.id] = n; });
        var edges = GRAPH.edges.map(function (ed, i) { var a = byId[ed.src], b = byId[ed.dst]; var dy = (i % 3) * 6; return { id: ed.id, points: [{ x: a.x + a.width / 2, y: a.y + a.height / 2 + dy }, { x: b.x + b.width / 2, y: b.y + b.height / 2 + dy }] }; });
        render({ width: 20 + order.length * 140, height: 120, nodes: nodes, edges: edges });
      }).catch(function (cause) { errorFace(cause instanceof Error ? cause.message : String(cause)); });
    });`;
}

type FaceVariant = {
  readonly workerPath: string;
  readonly retainSource: boolean;
  /** `worker` constructs the real Worker; `fetch-canned` fetches the script bytes and renders canned geometry without one. */
  readonly layout?: "worker" | "fetch-canned";
  /** Drop every node label (the figure keeps its rects and ids). */
  readonly dropLabels?: boolean;
  /** Route every edge as one identical segment that touches no node. */
  readonly disconnectEdges?: boolean;
  /** Draw every edge as two short stubs at its endpoints: same bounding box as the segment, no connection. */
  readonly stubEdges?: boolean;
};

function diagramPage(title: string, v: FaceVariant): string {
  const graph = JSON.stringify({ nodes: NODES, edges: EDGES });
  const source = SOURCE_LINES.join("\n");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
  <style>${STYLE}</style><main>
    <section data-component-block-id="component-fixture-0" data-diagram-face="pending">
      <h2>Which path carries the token?</h2>
      <div id="leaf"><div data-diagram-face="pending">laying out…</div></div>
      <footer>source: credential-token-lifecycle</footer>
    </section>
  </main>
  <script type="text/plain" id="authored-source">${source}</script>
  <script>
    // NOTE the layout starts on the load event, never before: a pending Worker request that begins
    // before it holds navigation open and would turn a readiness failure into a navigation failure.
    var GRAPH = ${graph};
    var SOURCE = document.getElementById("authored-source").textContent;
    var RETAIN_SOURCE = ${v.retainSource ? "true" : "false"};
    var DROP_LABELS = ${v.dropLabels === true ? "true" : "false"};
    var DISCONNECT_EDGES = ${v.disconnectEdges === true ? "true" : "false"};
    var STUB_EDGES = ${v.stubEdges === true ? "true" : "false"};
    var DEADLINE_MS = 1500;
    var host = document.querySelector('section[data-component-block-id="component-fixture-0"]');
    var leaf = document.getElementById("leaf");
    // The host mirrors the face (as the product's block host does); the face element itself is the
    // one data-diagram-face element under the leaf, so a binding can address it with cardinality one.
    function setFace(kind) { host.setAttribute("data-diagram-face", kind); }
    function errorFace(message) {
      var face = document.createElement("div"); face.setAttribute("data-diagram-face", "error");
      if (RETAIN_SOURCE) { var pre = document.createElement("pre"); pre.textContent = SOURCE; face.appendChild(pre); }
      var p = document.createElement("p"); p.textContent = message; face.appendChild(p);
      leaf.replaceChildren(face); setFace("error");
    }
    function render(geometry) {
      var NS = "http://www.w3.org/2000/svg";
      var figure = document.createElement("figure"); figure.setAttribute("data-diagram-face", "rendered");
      var svg = document.createElementNS(NS, "svg"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Directed diagram");
      svg.setAttribute("viewBox", "0 0 " + geometry.width + " " + geometry.height); svg.setAttribute("width", geometry.width); svg.setAttribute("height", geometry.height);
      var labels = {}; GRAPH.nodes.forEach(function (n) { labels[n.id] = n.label; });
      // Edges are appended first so node boxes and labels paint above them and stay legible.
      geometry.edges.forEach(function (ed) {
        var g = document.createElementNS(NS, "g"); g.setAttribute("data-id", ed.id);
        var path = document.createElementNS(NS, "path"); path.setAttribute("fill", "none"); path.setAttribute("stroke", "#493400");
        // The disconnected variant keeps every edge's data-id but draws one segment below the nodes.
        var points = DISCONNECT_EDGES ? [{ x: 8, y: geometry.height - 8 }, { x: 60, y: geometry.height - 8 }] : ed.points;
        var d = points.map(function (pt, i) { return (i === 0 ? "M" : "L") + pt.x + " " + pt.y; }).join(" ");
        if (STUB_EDGES) {
          // Two stubs sharing the segment's bounding box: from each endpoint 22px toward the other, nothing between.
          var a = ed.points[0], b = ed.points[ed.points.length - 1]; var dir = b.x >= a.x ? 1 : -1;
          d = "M" + a.x + " " + a.y + " L" + (a.x + dir * 22) + " " + a.y + " M" + (b.x - dir * 22) + " " + b.y + " L" + b.x + " " + b.y;
        }
        path.setAttribute("d", d);
        g.appendChild(path); svg.appendChild(g);
      });
      geometry.nodes.forEach(function (n) {
        var g = document.createElementNS(NS, "g"); g.setAttribute("data-id", n.id);
        var r = document.createElementNS(NS, "rect"); r.setAttribute("x", n.x); r.setAttribute("y", n.y); r.setAttribute("width", n.width); r.setAttribute("height", n.height); r.setAttribute("fill", "#fff8d9"); r.setAttribute("stroke", "#b69a6b");
        g.appendChild(r);
        if (!DROP_LABELS) {
          var t = document.createElementNS(NS, "text"); t.setAttribute("x", n.x + n.width / 2); t.setAttribute("y", n.y + n.height / 2); t.setAttribute("text-anchor", "middle"); t.setAttribute("dominant-baseline", "middle"); t.textContent = labels[n.id] || n.id;
          g.appendChild(t);
        }
        svg.appendChild(g);
      });
      var caption = document.createElement("figcaption"); caption.textContent = "Directed relationships in the authored diagram.";
      figure.appendChild(svg); figure.appendChild(caption);
      leaf.replaceChildren(figure); setFace("rendered");
    }
    ${v.layout === "fetch-canned" ? fetchCannedLayout(v.workerPath) : workerLayout(v.workerPath)}
  </script></html>`;
}

export function workerOutcomesFaithful(): string {
  return diagramPage("worker-outcomes faithful", { workerPath: WORKER_PATH, retainSource: true });
}

export function workerOutcomesBrokenErrorFace(): string {
  return diagramPage("worker-outcomes broken error face", { workerPath: WORKER_PATH, retainSource: false });
}

export function workerOutcomesMissingAsset(): string {
  return diagramPage("worker-outcomes missing asset", { workerPath: MISSING_WORKER_PATH, retainSource: true });
}

/** SIS-1367 #3: the genuine script is fetched (200, declared hash) but no Worker is started; the figure is canned. */
export function workerOutcomesFakeWorker(): string {
  return diagramPage("worker-outcomes fake worker", { workerPath: WORKER_PATH, retainSource: true, layout: "fetch-canned" });
}

/** SIS-1367 #8: the real Worker lays out, every node rect and id is present, but no node carries its label. */
export function workerOutcomesUnlabeledNodes(): string {
  return diagramPage("worker-outcomes unlabeled nodes", { workerPath: WORKER_PATH, retainSource: true, dropLabels: true });
}

/** gpt-6-astra review of SIS-1367: every edge keeps its id and the connecting segment's bounding box, but is two stubs — no connection is drawn. */
export function workerOutcomesStubEdges(): string {
  return diagramPage("worker-outcomes stub edges", { workerPath: WORKER_PATH, retainSource: true, stubEdges: true });
}

/** SIS-1367 #8: the real Worker lays out, every edge id is present, but every path is one segment touching no node. */
export function workerOutcomesDisconnectedEdges(): string {
  return diagramPage("worker-outcomes disconnected edges", { workerPath: WORKER_PATH, retainSource: true, disconnectEdges: true });
}

/** The fence stays raw editable text with a source-located lint mark; no widget is rendered and no Worker is started. */
export function workerOutcomesInvalidSource(): string {
  const invalid = SOURCE_LINES.map((l) => l.replace("sync -> backend: refresh", "sync -> nowhere: refresh"));
  const lines = invalid
    .map((l) => {
      const marked = l.includes("nowhere") ? escapeHtml(l).replace("nowhere", '<span class="cm-lintRange cm-lintRange-error">nowhere</span>') : escapeHtml(l);
      return `<div class="cm-line">${marked}</div>`;
    })
    .join("\n      ");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>worker-outcomes invalid source</title>
  <style>${BASE_RESET}
    .cm-editor{border:1px solid #e2caa3;border-radius:4px;background:#fff8d9} .cm-content{font:13px monospace;padding:8px;min-height:120px;outline:none}
    .cm-line{white-space:pre} .cm-lintRange-error{text-decoration:underline wavy #9c2f0b}</style><main>
    <div class="cm-editor"><div class="cm-content" contenteditable="true" spellcheck="false">
      <div class="cm-line">\`\`\`component</div>
      <div class="cm-line">{ title: "Which path carries the token?", diagram: { lang: "d2", source: |</div>
      ${lines}
      <div class="cm-line">} }</div>
      <div class="cm-line">\`\`\`</div>
    </div></div>
  </main></html>`;
}
