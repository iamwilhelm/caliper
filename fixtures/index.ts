// NOTE KTD11 / R47 — the fixture registry and the per-test HTTP server. A fixture is
// a pure `(id) => html` generator (an unknown id throws — there is no default
// markup), its identity is the sha256 of its bytes, and `serveFixtures()` binds
// 127.0.0.1 on an ephemeral port so parallel test files never collide. Serving
// over HTTP (not `page.setContent`) gives the manifest a real document URL and
// exercises real navigation readiness. The `/stall.woff2` route is held open
// forever on purpose: it is how `font-never-resolves` never resolves.
import { calibrationFixture, CALIBRATION_IDS } from "./calibration";
import { foundation } from "./foundation";
import { altMarkupTable, destructiveShuffle, faithfulMap, iterationOrderMap, labeledReorder, serializedList } from "./maps";
import { fontNeverResolves, STALL_PATH, stateUnreachable, unstableGeometry } from "./readiness";
import { classRename, flexToGrid } from "./refactors";
import { sequenceFaithful, sequenceNumberedList, sequenceShiftingLanes } from "./sequence";
import { FIGURE_MODULE_PATH, FIGURE_MODULE_SCRIPT, moduleScriptEmptyFigure, moduleScriptFaithful, moduleScriptFetchedBytes, moduleScriptOnClick, moduleScriptPreloadOnly, moduleScriptStubErrorFace, moduleScriptStubOtherHash, STUB_MODULE_PATH, STUB_MODULE_SCRIPT } from "./module-script-outcomes";
import { styleMeasurementsFaithful, styleMeasurementsViolating } from "./style-measurements";
import { textFormsFaithful, textFormsTables, textFormsViolating } from "./text-forms";
import { LAYOUT_WORKER_SCRIPT, WORKER_PATH, workerOutcomesBrokenErrorFace, workerOutcomesDisconnectedEdges, workerOutcomesFaithful, workerOutcomesFakeWorker, workerOutcomesInvalidSource, workerOutcomesMissingAsset, workerOutcomesStubEdges, workerOutcomesUnlabeledNodes } from "./worker-outcomes";

export { fixtureHash } from "./hash";

const CHALLENGES: Readonly<Record<string, () => string>> = {
  "v1-serialized-list": () => serializedList(4, 4),
  "v3-iteration-order": () => iterationOrderMap(4, 4),
  "v4-destructive-shuffle": () => destructiveShuffle(4, 4),
  "v5-labeled-reorder": () => labeledReorder(4, 4),
  "v6-map-4x4": () => faithfulMap(4, 4),
  "v6-map-3x6": () => faithfulMap(3, 6),
  "alt-markup-4x4": () => altMarkupTable(4, 4),
  "sequence-faithful": sequenceFaithful,
  "sequence-numbered-list": sequenceNumberedList,
  "sequence-shifting-lanes": sequenceShiftingLanes,
  "class-rename": classRename,
  "flex-to-grid": flexToGrid,
  foundation,
  "font-never-resolves": fontNeverResolves,
  "state-unreachable": stateUnreachable,
  "unstable-geometry": unstableGeometry,
  // SIS-1341 KTD8 — the worker-outcomes family (a real served Worker; see worker-outcomes.ts).
  "worker-outcomes-faithful": workerOutcomesFaithful,
  "worker-outcomes-invalid-source": workerOutcomesInvalidSource,
  "worker-outcomes-broken-error-face": workerOutcomesBrokenErrorFace,
  "worker-outcomes-missing-asset": workerOutcomesMissingAsset,
  // SIS-1367 negative controls: fetched-not-started Worker (#3), unlabeled nodes and disconnected edges (#8).
  "worker-outcomes-fake-worker": workerOutcomesFakeWorker,
  "worker-outcomes-unlabeled-nodes": workerOutcomesUnlabeledNodes,
  "worker-outcomes-disconnected-edges": workerOutcomesDisconnectedEdges,
  "worker-outcomes-stub-edges": workerOutcomesStubEdges,
  // SIS-1769 KTD12 — the module-script family (a real served main-thread module; see module-script-outcomes.ts).
  "module-script-faithful": moduleScriptFaithful,
  "module-script-empty-figure": moduleScriptEmptyFigure,
  "module-script-stub-other-hash": moduleScriptStubOtherHash,
  "module-script-stub-error-face": moduleScriptStubErrorFace,
  "module-script-fetched-bytes": moduleScriptFetchedBytes,
  "module-script-preload-only": moduleScriptPreloadOnly,
  "module-script-on-click": moduleScriptOnClick,
  // SIS-1815 KTD12 — the style-measurements controls (ADR-0094:D52; see style-measurements.ts).
  "style-measurements-faithful": styleMeasurementsFaithful,
  "style-measurements-violating": styleMeasurementsViolating,
  // SIS-1819 KTD13 — the text-forms controls (ADR-0094:D84–D86, D93, D97, D98, D100; see text-forms.ts).
  "text-forms-faithful": textFormsFaithful,
  "text-forms-violating": textFormsViolating,
};

export const fixtureIds: string[] = [...CALIBRATION_IDS, ...Object.keys(CHALLENGES)];

export function fixture(id: string): string {
  if (CALIBRATION_IDS.includes(id)) return calibrationFixture(id);
  const gen = CHALLENGES[id];
  if (gen === undefined) throw new Error(`Unknown fixture: ${id}`);
  return gen();
}

// NOTE SIS-1817 KTD8 / ADR-0094:D81 — the calibration registry's records: per fixture id, its tables, so a
// `--fixture` run's keyed scope finds each element's own record. Engine-owned and product-free: a family that keys its
// rows writes its tables here beside its pages; a fixture listed nowhere has no records (records unavailable).
const TABLES: Readonly<Record<string, () => Readonly<Record<string, readonly unknown[]>>>> = {
  // SIS-1819 KTD13 / ADR-0094:D93 — both text-forms pages read their `{ fixture }` values from one one-row table.
  "text-forms-faithful": textFormsTables,
  "text-forms-violating": textFormsTables,
};

/** The calibration fixture's records by table, or undefined when it has none (never an empty table). */
export function fixtureTables(id: string): Readonly<Record<string, readonly unknown[]>> | undefined {
  return TABLES[id]?.();
}

export type FixtureServer = { readonly url: (id: string) => string; readonly stop: () => void };

export function serveFixtures(): FixtureServer {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === STALL_PATH) return new Promise<Response>(() => undefined);
      // SIS-1341 KTD8 — the served layout Worker (a second file beside the HTML; its identity is the
      // served-asset record + the dependency declaration, never `fixture_hash`). Any other path — including
      // the missing-asset fixture's `/layout-worker-missing.js` — is a real 404, not a simulated one.
      if (u.pathname === WORKER_PATH) return new Response(LAYOUT_WORKER_SCRIPT, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      // SIS-1769 KTD12 — the genuine figure module and the stub, at distinct paths both matched by
      // `**/figure-module.js`; a JavaScript MIME type, or the browser refuses them as module scripts.
      if (u.pathname === FIGURE_MODULE_PATH) return new Response(FIGURE_MODULE_SCRIPT, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      if (u.pathname === STUB_MODULE_PATH) return new Response(STUB_MODULE_SCRIPT, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      const id = u.searchParams.get("case");
      if (id === null || !fixtureIds.includes(id)) return new Response("no such fixture", { status: 404 });
      return new Response(fixture(id), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    },
  });
  return {
    url: (id) => `http://127.0.0.1:${server.port}/?case=${id}`,
    stop: () => {
      server.stop(true);
    },
  };
}
