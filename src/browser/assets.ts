// NOTE SIS-1341 KTD5 / R17 — the NETWORK witness of a declared asset's delivery. Installed ONCE
// before navigation on the caller-owned page, it records every response / request failure whose
// URL matches a declared pattern, with the served body's sha256, and whether a Worker started from
// that URL. Delivery is decided by the body hash, never by the status: a route-fulfilled substitute
// returns 200 with a different hash, a packaging regression returns 404, an abort has no body
// (F5). Nothing here reads the DOM and nothing here judges — the classifier compares the recorded
// hash against the declared one. Playwright is a type import only (ADR-0094 D1); the listeners
// are method calls on the page the CLI hands in.
import type { Page, Request, Response, Worker } from "playwright";
import { AssetBoundary, DeliveryEvent } from "../core/enums";
import { sha256Hex } from "../core/identity";
import { assetBoundary, type ObservedAsset } from "../core/schema/binding-schema";
import type { ServedAssetRecord } from "../core/schema/snapshot-schema";

export type ServedAssetObserver = {
  /** A fresh copy of every record so far, in arrival order. */
  readonly records: () => ServedAssetRecord[];
  /**
   * Resolves once every in-flight body hash has landed, or after `deadline_ms` — whichever is first
   * (the CLI awaits this before it snapshots). A body still streaming at the deadline keeps a null
   * hash and gains a `failure_text` saying so: the record is incomplete evidence, never a hang.
   */
  readonly settled: (deadline_ms?: number) => Promise<void>;
  /**
   * SIS-1769 / ADR-0094:D21 — resolves once the module-evaluation witness (the page's JS coverage) is
   * running, or at once when no `module-script` asset is declared. The caller awaits it before
   * navigating, as it installs the observer before navigating. It never rejects: a coverage that cannot
   * start leaves every module-script record unevaluated, which keeps its row open (fail closed).
   */
  readonly ready: Promise<void>;
};

/** The CLI's `--timeout-ms` is the readiness budget; a body that has not landed by then is not going to close anything. */
export const DEFAULT_SETTLE_DEADLINE_MS = 30_000;

/** Playwright-style glob → RegExp: `**` spans path segments, `*` one segment, `?` one character; everything else literal. */
export function globToRegExp(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i += 1;
      } else re += "[^/]*";
    } else if (c === "?") re += ".";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function matchesPattern(url: string, pattern: string): boolean {
  return globToRegExp(pattern).test(url);
}

/** The observer's own working copy: hash, size and worker_started land after the record is filed; callers only ever see the readonly clone. */
type PendingAssetRecord = { -readonly [K in keyof ServedAssetRecord]: ServedAssetRecord[K] };

export function observeServedAssets(page: Page, declared: readonly ObservedAsset[]): ServedAssetObserver {
  const records: PendingAssetRecord[] = [];
  // NOTE SIS-1769 / ADR-0094:D21 (PA-5) — a module on the main thread has no "Worker started" event, and
  // its network record cannot tell a modulepreload (bytes fetched, never run) from an import that reused
  // that preload. The page's own JS coverage can: a script URL with a function range counted at least
  // once was evaluated. Coverage runs only when the binding declares a module-script asset, so a Worker
  // binding's run, records and costs are unchanged. Evaluation is accumulated across harvests: the
  // session's records are session-wide, as `worker_started` is.
  const moduleAssets = new Set(declared.filter((d) => assetBoundary(d) === AssetBoundary.ModuleScript).map((d) => d.asset_id));
  const evaluated = new Set<string>();
  let coverageRunning = false;
  const ready: Promise<void> =
    moduleAssets.size === 0
      ? Promise.resolve()
      : page.coverage
          .startJSCoverage({ resetOnNavigation: false })
          .then(() => {
            coverageRunning = true;
          })
          .catch(() => undefined);
  const evaluationOf = (asset_id: string, url: string): Pick<PendingAssetRecord, "module_evaluated"> => (moduleAssets.has(asset_id) ? { module_evaluated: evaluated.has(url) } : {});
  /** Read the coverage gathered so far, mark every evaluated URL, and keep coverage running for the next capture. */
  const harvestEvaluation = async (): Promise<void> => {
    await ready;
    if (!coverageRunning) return;
    try {
      const entries = await page.coverage.stopJSCoverage();
      coverageRunning = false;
      for (const entry of entries) if (entry.functions.some((f) => f.ranges.some((r) => r.count > 0))) evaluated.add(entry.url);
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      coverageRunning = true;
    } catch {
      // A closed or crashed page: keep what was harvested; an unharvested evaluation stays false (fail closed).
    }
    for (const record of records) if (moduleAssets.has(record.asset_id)) record.module_evaluated = evaluated.has(record.url);
  };
  const workers = new Set<string>();
  const pending: { readonly landed: Promise<void>; readonly records: readonly PendingAssetRecord[] }[] = [];
  // Every declared pattern the URL matches gets its own record: two declarations over one URL (a
  // declared asset and a trigger on the same script) are two witnesses, not one filed under the first.
  const assetsFor = (url: string): ObservedAsset[] => declared.filter((d) => matchesPattern(url, d.url_pattern));

  // Chromium announces a Worker for a script URL that then 404s (investigation F8 probe C), so the
  // `worker` event alone is not "started": a Worker started only if its script was delivered 2xx.
  const started = (url: string, status: number | null): boolean => workers.has(url) && status !== null && status >= 200 && status < 300;
  page.on("worker", (w: Worker) => {
    workers.add(w.url());
    for (const r of records) if (r.url === w.url()) r.worker_started = started(r.url, r.status);
  });
  page.on("response", (response: Response) => {
    const url = response.url();
    const matched = assetsFor(url);
    if (matched.length === 0) return;
    // SIS-1769 KTD5 / ADR-0094:D13 — the resource type is read from the request at filing time, on both
    // paths: it is what tells a script load of the bytes from a fetch() of the same bytes.
    const resource_type = response.request().resourceType();
    const mine = matched.map((asset): PendingAssetRecord => ({ asset_id: asset.asset_id, url, delivery: DeliveryEvent.Response, status: response.status(), sha256: null, size: null, worker_started: started(url, response.status()), resource_type, ...evaluationOf(asset.asset_id, url) }));
    records.push(...mine);
    // The body may be unavailable (aborted mid-flight, a redirect, a closed page); that is a
    // record with a null hash, never a dropped record.
    const landed = response
      .body()
      .then((body) => {
        const sha256 = sha256Hex(body);
        for (const record of mine) {
          record.sha256 = sha256;
          record.size = body.byteLength;
        }
      })
      .catch(() => undefined);
    pending.push({ landed, records: mine });
  });
  page.on("requestfailed", (request: Request) => {
    const url = request.url();
    const failure = request.failure()?.errorText ?? "request failed";
    for (const asset of assetsFor(url)) {
      records.push({ asset_id: asset.asset_id, url, delivery: DeliveryEvent.RequestFailed, status: null, sha256: null, size: null, worker_started: false, failure_text: failure, resource_type: request.resourceType(), ...(moduleAssets.has(asset.asset_id) ? { module_evaluated: false } : {}) });
    }
  });

  return {
    records: () => records.map((r): ServedAssetRecord => ({ ...r })),
    // NOTE adversarial review of PR #591 (F-5): `response.body()` resolves only when the body is
    // COMPLETE. A server that sends headers and then streams forever (a Worker endpoint that never
    // finishes) left this promise pending, the CLI stuck before its capture, and no rows or exit code
    // ever emitted — `--timeout-ms` bounds readiness, not this wait. The deadline turns that into a
    // recorded incomplete body: the hash stays null (so no closing evidence), the record says why.
    settled: async (deadline_ms = DEFAULT_SETTLE_DEADLINE_MS) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<"deadline">((resolve) => {
        timer = setTimeout(() => resolve("deadline"), deadline_ms);
      });
      const outcome = await Promise.race([Promise.all(pending.map((p) => p.landed)).then(() => "landed" as const), deadline]);
      clearTimeout(timer);
      if (outcome !== "landed") {
        for (const p of pending) {
          for (const record of p.records) {
            if (record.sha256 === null && record.failure_text === undefined) record.failure_text = `body not complete within ${deadline_ms} ms of settle; hash unavailable`;
          }
        }
      }
      // Bounded like the body wait: a page that never answers the coverage call leaves evaluation as harvested.
      let harvestTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([harvestEvaluation(), new Promise<void>((resolve) => { harvestTimer = setTimeout(resolve, deadline_ms); })]);
      clearTimeout(harvestTimer);
    },
    ready,
  };
}
