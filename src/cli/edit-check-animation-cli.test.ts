import { withBinding } from "../core/test-binding";
// proves the edit check settles an edited page the way it settles a capture (SIS-1807, found converting DSB-9202):
// on a base-URL run every capture's readiness runs under the deterministic presentation, whose stylesheet stops
// animations, so a page with an infinite animation (a running tool row's pulsing caret) is captured fine. The edit
// check's own settle wait, after an edit is applied, ran under the page's authored presentation instead: the sampler's
// running-animation count never reached 0, so every edit on such a page read `broken` ("the page did not settle after
// the edit"), a correct wrong build included, and readiness then blocked the leaf.
//
// Plausible violators rejected here:
//   - the old settle wait (authored presentation): the title edit reads broken with "did not settle", not caught.
//   - stopping the animation for good (the presentation sheet left on the page after the wait): the after fingerprint
//     would differ from the before one by the sheet alone, so a no-op edit would read changed; the no-op control below
//     must still be broken as changing nothing.
//   - a fix that skips the wait: the correct page still passes, so only the catch shows it; the faithful case pins it.
//   - any wait in the edit check that runs out its timeout on the pulse, such as the state re-check after a resize
//     (ADR-0094:D124) collecting its snapshot under the authored presentation: the edit still reads as caught, so only
//     the time shows it. The bound is the run's own timeout (15 s) for both edits on two lanes, so one wait that runs
//     out fails it; the old re-check spent about 60 s per edit at this timeout. Healthy: about 3.5 s.
// One engine-owned inline page, run once (memoized), in the style of edit-check-cli.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounded } from "../browser/test-deadlines";
import { profileV1 } from "../core/test-support";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const E2E_MS = 180_000;
const REV = "r1";
const CONSUMER = "edit-check-animation";
const CLAUSE = "ECA:TITLE";

// The pulse runs forever, as Tailwind's `animate-pulse` does on a live row.
const PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/20px sans-serif}
@keyframes pulse{50%{opacity:.5}}
#live{width:12px;height:12px;background:#888888;animation:pulse 2s cubic-bezier(.4,0,.6,1) infinite}
#title{width:200px;height:24px;margin:0;font-size:16px;line-height:24px}
</style>
<main id="surface"><span id="live"></span><h1 id="title">Inbox</h1></main>`;

type Raw = Record<string, unknown>;
const one = { kind: "one" };
const inputs = {
  contract: `${dvlHeader("eca", "ECA", REV)}
@state default { @rule eca-title TITLE { title { text: "Inbox"; } } }
`,
  binding: {
    schema_version: "1", binding_id: "eca-binding", contract_id: "eca", consumer_id: CONSUMER,
    subjects: [{ semantic_id: "title", locator: "#title", expected_cardinality: one }, { semantic_id: "live", locator: "#live", expected_cardinality: one }],
    states: [{ state_id: "default", setup: [{ kind: "navigate", fixture_id: "page" }], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 }, confirmation: { subject: "title", count: 1 } }],
    actions: [], native_control_inventory: { scope_locator: "#surface" }, observed_assets: [], fault_triggers: [],
  },
  obligations: {
    schema_version: "1", ledger_ref: "edit-check-animation",
    obligations: [{
      source_obligation_id: CLAUSE, source_revision: REV,
      complete_meaning: `${CLAUSE} — the title reads Inbox on a page with an infinite animation (control; fixture promise, not product acceptance)`,
      applicability: { surface: "page", consumer: CONSUMER, state: "default", where: "all" }, verifier_kinds: ["measure"],
    }],
  },
};
const edit = (edit_id: string, body: Raw): Raw => ({ edit_id, cites: { id: CLAUSE, revision: REV }, builds: `A wrong build for the animation control (${edit_id}).`, state: "default", ...body });
const EDITS = { schema_version: "1", edits: [
  // Caught: the title's text changes, and the animation never stops on the authored page.
  edit("title-renamed", { script: "document.getElementById('title').textContent = 'Inbx';" }),
  // Broken (control): parses, applies, matches no element.
  edit("noop", { css: "#no-such-element{color:#ff0000}" }),
] };

type Entry = { readonly edit_id: string; readonly outcome: string; readonly error?: string };
let memo: { readonly code: number | null; readonly entries: readonly Entry[]; readonly rows: readonly string[]; readonly edit_wall_ms: number } | undefined;
/** The run's readiness timeout, short so a wait that runs it out shows in the edit check's time. */
const RUN_TIMEOUT_MS = 15_000;
/** Serve PAGE for every path (the fixture route and the manifest endpoint alike: a manifest that is not JSON falls back to the page's own hash), make one base-URL run with the edits. */
async function run(): Promise<NonNullable<typeof memo>> {
  if (memo !== undefined) return memo;
  const dir = mkdtempSync(join(tmpdir(), "dv-edit-anim-"));
  const file = (n: string) => join(dir, `${n}.${n === "contract" ? "dvl" : "json"}`);
  for (const [n, v] of Object.entries({ contract: inputs.contract, obligations: inputs.obligations, profile: profileV1(), edits: EDITS })) writeFileSync(file(n), n === "contract" ? withBinding(inputs.contract, inputs.binding) : JSON.stringify(v));
  const server = Bun.serve({ port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
  try {
    const out = mkdtempSync(join(tmpdir(), "dv-edit-anim-out-"));
    const args = ["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"),
      "--base-url", `http://127.0.0.1:${server.port}`, "--out", out, "--viewport", "375x812,1280x720", "--state", "default", "--edits", file("edits"), "--timeout-ms", String(RUN_TIMEOUT_MS)];
    const proc = await cli(args);
    let raw: Raw;
    try {
      raw = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")) as Raw;
    } catch {
      throw new Error(`no summary (exit ${proc.code})\nstdout: ${proc.stdout}\nstderr: ${proc.stderr.slice(0, 3000)}`);
    }
    const editCheck = raw["edit_check"] as { entries?: Entry[]; wall_ms?: number } | undefined;
    const entries = editCheck?.entries ?? [];
    const rows = (raw["rows"] as { status: string; applicability: { viewport: string } }[]).map((r) => `${r.applicability.viewport} ${r.status}`).sort();
    return (memo = { code: proc.code, entries, rows, edit_wall_ms: editCheck?.wall_ms ?? Number.POSITIVE_INFINITY });
  } finally {
    server.stop(true);
  }
}
const entry = async (id: string): Promise<Entry> => {
  const e = (await run()).entries.find((x) => x.edit_id === id);
  if (e === undefined) throw new Error(`no entry ${id}: ${JSON.stringify((await run()).entries)}`);
  return e;
};

describe("edit check CLI — an edited page settles under the capture presentation, so an infinite animation does not break every edit (SIS-1807)", () => {
  test("faithful precondition: the correct page passes at both layouts on a base-URL run, the infinite animation running", async () => {
    expect((await run()).rows).toEqual(["desktop pass", "mobile pass"]);
  }, E2E_MS);

  test("faithful case: an edit that breaks the claim is caught, not broken by a settle wait that waits for the animation to end", async () => {
    expect({ outcome: (await entry("title-renamed")).outcome, error: (await entry("title-renamed")).error }).toEqual({ outcome: "caught", error: undefined });
  }, E2E_MS);

  test("control: an edit that changes nothing is still broken as changing nothing — the presentation sheet is gone before the after fingerprint", async () => {
    const e = await entry("noop");
    expect(e.outcome).toBe("broken");
    expect(e.error ?? "").not.toMatch(/did not settle/);
  }, E2E_MS);

  test("the state re-check after a resize collects under the capture presentation: no wait runs out its timeout", async () => {
    expect((await run()).edit_wall_ms).toBeLessThan(RUN_TIMEOUT_MS);
  }, E2E_MS);
});
