import { withBinding } from "../core/test-binding";
// proves ADR-0094:D38 (on a calibration pack: an edit that breaks a claim is caught, an edit the contract does not
//        catch is missed, a claim no edit fails is uncovered, a no-op edit is broken; the correct page still passes and
//        no edit touches it) / ADR-0094:D29 (the edit check's two named controls, an edit that changes nothing and a
//        claim no edit fails, beside a faithful and a violating case) / ADR-0094:D27 (no edits file → no edit check,
//        and the run is exactly today's) / ADR-0094:D3 + ADR-0094:D106 (the edit run writes no row, capture, screenshot
//        or file; a catch is a fail on the edited page that the correct page passes) / ADR-0094:D103 + ADR-0094:D104
//        (`--edits <path>`; a file that cannot be enumerated is `invalid`, exit 2, with the correct-page run
//        untouched; an unknown state or clause breaks only that edit, at load) / ADR-0094:D105 (each edit on its own
//        load: applied after a stepped state's data-change step, after the after-state confirmation of a transition
//        into S, and at every width S is captured at; a same-as rule's other state captured WITHOUT the edit) /
//        ADR-0094:D107 (a script that throws, rejects or never settles, CSS with a dropped rule or an empty rule, and
//        an edit that changes nothing are broken with the error, never caught, even when the half-applied page would
//        fail a rule) / ADR-0094:D110 + ADR-0094:D111 (claims per rule as written; a closed outline names both of
//        two failing parts; a line names its failed claims; an instance that never passes on the correct page covers
//        nothing) / ADR-0094:D112 (the summary's `edit_check`, its counts line, exit 1 for a missed or broken edit or
//        an uncovered claim, and the summary still decodes) / ADR-0094:D113 + ADR-0092:D21 (`edit_check.page_loads`
//        counts the edit run's loads apart; `costs.page_loads` is unchanged) / ADR-0094:D114 (an edits file with a
//        blocked or unavailable correct-page run: `not-run` with the run's reason and its own exit code) ·
//        plan-0654 U5 / U6 / U9
// Each describe serves ONE engine-owned inline page (no product import) and runs the CLI once (memoized), as
// `steps-same-as-cli.test.ts` does. The plain run and the edits run share the page, contract, binding and obligations,
// so every difference between their summaries is the edit check's.
//
// Plausible violators rejected here:
//   - isolation: an edit applied on the correct-page context after its last capture (rows still pass, but the edit
//     run made no load of its own: `edit_loads` 0); edit-run captures appended to `summary.captures` or its
//     screenshots written to the out directory; edit-run loads summed into `costs.page_loads`.
//   - catching: any `fail` counted as caught (the red-title edit, already failing on the correct page, would be
//     caught); `unverified` on the correct page read as a pass (the absent-subject edit would be caught); a broken
//     edit judged anyway (the half-applied script and CSS each hide the card count, so the card outline fails).
//   - reaching S: an edit applied before the data-change step (the step overwrites it, so the status edit is missed);
//     an edit applied before the after-state confirmation, or not at all, on a transition into S (the steady edit is
//     missed); the edit also applied to a same-as rule's other state (both sides grow, so the same edit is missed); an
//     edit applied at the first capture key only (the title edit fails at one layout only).
//   - coverage: claims read from the diagnostic text; a closed outline that names only its first failing part (the
//     card count would read uncovered); every claim of a caught rule credited (the line's `equal` would read
//     covered); a no-op edit reported missed, which would blame the contract for the edit's own fault.
//
// NOTE test_writer (SIS-1820) — the `edit_check` wire shape below is the contract these tests fix for ADR-0094:D112 and
// ADR-0094:D113 (the ADR names the contents; the member names are chosen here, following plan-0654 U6):
//   edit_check: {
//     path: string, sha256: string,                       // the edits file as given, and the sha256 of its bytes
//     status: "ran" | "invalid" | "not-run",             // ADR-0094:D112 / ADR-0094:D114
//     diagnostic?: string,                                // present for "invalid" (the problem) and "not-run" (the run's reason)
//     entries: EditEntry[],                               // one per element of the file's `edits`, in file order
//     uncovered: { rule_id: string, claim: string }[],   // once per rule and claim (ADR-0094:D110)
//     counts: { caught, missed, broken, uncovered: number },
//     wall_ms: number,
//     page_loads: { edit_loads, transition_resets, step_resets: number },
//   }
//   EditEntry = { edit_id: string | null, cites: { id, revision }, state: string, outcome: "caught" | "missed" | "broken",
//     failing?: { rule_id, cites: string /* the clause id */, viewport: ViewportClass, failed_claims: string[] }[],  // caught
//     judged?:  { rule_id, cites: string, viewport: ViewportClass, edited: Disposition, correct: Disposition }[],   // missed
//     error?: string }                                                                                               // broken
//   Disposition = "pass" | "fail" | "unverified". `viewport` is the row cell's class, as on ledger rows.
// Claim names follow claims.test.ts: a line claim by member name, a closed-outline element part by its subject id,
// `nothing-else`; the one claim of any other rule is not pinned by name.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounded } from "../browser/test-deadlines";
import { ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import { decodeRunSummary, type RunSummary } from "../core/schema/run-summary-schema";
import { profileV1 } from "../core/test-support";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const SUMMARY = "design-verify.json";
const E2E_MS = 180_000;
const tmp = () => mkdtempSync(join(tmpdir(), "dv-edit-check-"));
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");


// ---------------------------------------------------------------- the edit_check wire shape (NOTE above)
enum Outcome {
  Caught = "caught",
  Missed = "missed",
  Broken = "broken",
}
type Disposition = "pass" | "fail" | "unverified";
type FailingInstance = { readonly rule_id: string; readonly cites: string; readonly viewport: ViewportClass; readonly failed_claims: readonly string[] };
type JudgedInstance = { readonly rule_id: string; readonly cites: string; readonly viewport: ViewportClass; readonly edited: Disposition; readonly correct: Disposition };
type EditEntry = {
  readonly edit_id: string | null;
  readonly cites: { readonly id: string; readonly revision: string };
  readonly state: string;
  readonly outcome: Outcome;
  readonly failing?: readonly FailingInstance[];
  readonly judged?: readonly JudgedInstance[];
  readonly error?: string;
};
type EditCheck = {
  readonly path: string;
  readonly sha256: string;
  readonly status: "ran" | "invalid" | "not-run";
  readonly diagnostic?: string;
  readonly entries: readonly EditEntry[];
  readonly uncovered: readonly { readonly rule_id: string; readonly claim: string }[];
  readonly counts: { readonly caught: number; readonly missed: number; readonly broken: number; readonly uncovered: number };
  readonly wall_ms: number;
  readonly page_loads: { readonly edit_loads: number; readonly transition_resets: number; readonly step_resets: number };
};

// ---------------------------------------------------------------- the page
// Every part sits at its own absolute position inside #surface, so one edit's change cannot move another part. The
// open button sits before #surface, outside the native-control inventory's scope. The page implements ADR-0094:D68's
// data-change protocol: change `fill` writes "filled" into #status.
// The card's two parts are inline-block with a min height, so a part an edit empties keeps its box and fails its
// match (the part's own claim), rather than reading as a part that does not show.
const ROW = `<div class="row"><span class="lead"></span><span class="label">label</span><span class="tail"></span></div>`;
const PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/20px sans-serif}
#surface{position:relative;height:420px}
#title{position:absolute;top:0;left:0;width:200px;height:24px;margin:0;font-size:16px;line-height:24px}
.rows{position:absolute;top:40px;left:0;width:300px}
.row{display:flex;gap:8px;align-items:center;height:24px;width:300px;padding:0;margin:0 0 4px 0}
.lead,.label,.tail{display:block;flex:none;height:16px;background:#cccccc}
.lead{width:20px}.label{width:80px}.tail{width:40px}
#card{position:absolute;top:150px;left:0;width:300px}
#card-title,#card-count{display:inline-block;min-width:4px;min-height:20px}
#steady{position:absolute;top:200px;left:0;width:120px;height:44px}
#same{position:absolute;top:260px;left:0;width:120px;height:44px}
#status{position:absolute;top:320px;left:0;width:200px;height:24px;margin:0}
#subtitle{position:absolute;top:370px;left:0;width:200px;height:24px;margin:0}
</style>
<button id="open" onclick="document.body.className='opened'">Open</button>
<main id="surface">
<h1 id="title">Inbox</h1>
<section class="rows" data-scope="rows">${ROW}${ROW}${ROW}</section>
<div id="card"><span id="card-title">Quarterly plan</span> <span id="card-count">3 items</span></div>
<div id="steady">steady</div>
<div id="same">same</div>
<p id="status">old</p>
<p id="subtitle">Drafts</p>
</main>
<script>
window.__designFixture = {
  applyChange: async (id) => {
    if (id !== "fill") return { ok: false, error: "no change named " + id };
    document.getElementById("status").textContent = "filled";
    return { ok: true };
  },
};
</script>`;

// ---------------------------------------------------------------- inputs
type Raw = Record<string, unknown>;
const CONSUMER = "edit-check";
const REV = "r1";
const one = { kind: "one" };
const atLeastOne = { kind: "at-least-one" };
const READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };
const ALL = { where: "all" };
const RUN_ARGS = ["--viewport", "375x812,1280x720", "--state", "default,opened,stepped"];

const C = {
  title: "EC:TITLE",
  row: "EC:ROW",
  card: "EC:CARD",
  steady: "EC:STEADY",
  same: "EC:SAME",
  status: "EC:STATUS",
  red: "EC:RED",
  absent: "EC:ABSENT",
} as const;

function sameAs(id: string, clause: string, state: string, other: string) {
  return `@rule ${id} {
    cite: "${clause}" "${REV}";
    fixture: "page";
    in: "${state}";
    where: "all";
    verify: measure;
    capability: layout-box;
    @same-as same { state: ${other}; }
  }`;
}
const checks = {
  [C.title]: `@state default { @rule ec-title TITLE { title { text: "Inbox"; } } }`,
  // Three claims cite EC:ROW. No edit changes the parts' heights, so no edit fails `equal`.
  [C.row]: `@rule ec-row {
    cite: "${C.row}" "${REV}";
    fixture: "page";
    in: "default";
    where: "all";
    verify: measure;
    capability: layout-box;
    within: {"subject":"rows","count":3};
    @line {
      tolerance: 0;
      parts: lead, label, tail;
      in-order: ${C.row};
      even-gaps: ${C.row};
      equal: ${C.row} height of lead, tail;
      unclaimed: on-one-line starts-at gives-way nearer-than hides-only-when-not-fit;
    }
  }`,
  [C.card]: `@rule ec-card {
    cite: "${C.card}" "${REV}";
    fixture: "page";
    in: "default";
    where: "all";
    verify: measure;
    capability: visible-text;
    @outline { of: card; exact: card-title "Quarterly plan"; some-text: card-count; }
  }`,
  [C.steady]: `@rule ec-steady {
    cite: "${C.steady}" "${REV}";
    fixture: "page";
    transition: {"from":"default","action_id":"open","to":"opened"};
    where: "all";
    verify: measure;
    capability: layout-box;
    @geometry steady { unchanged: y, height; }
  }`,
  [C.same]: sameAs("ec-same", C.same, "opened", "default"),
  [C.status]: `@state stepped { @rule ec-status STATUS { status { text: "filled"; } } }`,
  // The red-correct pack checks a rule already failing and another with a missing subject.
  [C.red]: `@state default { @rule ec-red RED { subtitle { text: "Outbox"; } } }`,
  [C.absent]: `@state default { @rule ec-absent ABSENT { late { height: >= 30px; } } }`,
};
type Clause = keyof typeof checks;
const CLAUSE_STATE: Readonly<Record<string, string>> = { [C.title]: "default", [C.row]: "default", [C.card]: "default", [C.steady]: "default", [C.same]: "opened", [C.status]: "stepped", [C.red]: "default", [C.absent]: "default" };
// A quoted match value must be quoted from its clause's reading (ADR-0094:D35's copied-literal refusal).
const READING: Readonly<Record<string, string>> = { [C.card]: 'The card reads the plan title "Quarterly plan", then its item count, and nothing else.' };
const contract = (id: string, clauses: readonly Clause[]) =>
  dvlHeader(id, "EC", REV) + "\n" + clauses.map((clause) => checks[clause]).join("\n\n");
const obligations = (ref: string, clauses: readonly Clause[]): Raw => ({
  schema_version: "1",
  ledger_ref: ref,
  obligations: clauses.map((id) => ({
    source_obligation_id: id,
    source_revision: REV,
    complete_meaning: `${id} — ec-${id.slice(3).toLowerCase()} on the edit-check calibration page (ADR-0094:D29 control; fixture promise, not product acceptance)`,
    ...(READING[id] === undefined ? {} : { reading: READING[id] }),
    applicability: { surface: "page", consumer: CONSUMER, state: CLAUSE_STATE[id], ...ALL },
    verifier_kinds: ["measure"],
  })),
});
const subject = (semantic_id: string, locator: string, expected_cardinality: Raw = one): Raw => ({ semantic_id, locator, expected_cardinality });
const NAV = { kind: "navigate", fixture_id: "page" };
const state = (state_id: string, setup: readonly Raw[], confirmation: Raw): Raw => ({ state_id, setup, readiness: READINESS, confirmation });
const binding = (id: string): Raw => ({
  schema_version: "1",
  binding_id: `${id}-binding`,
  contract_id: id,
  consumer_id: CONSUMER,
  subjects: [
    subject("title", "#title"),
    subject("rows", '[data-scope="rows"] .row', atLeastOne),
    subject("lead", ".lead", atLeastOne),
    subject("label", ".label", atLeastOne),
    subject("tail", ".tail", atLeastOne),
    subject("card", "#card"),
    subject("card-title", "#card-title"),
    subject("card-count", "#card-count"),
    subject("steady", "#steady"),
    subject("same", "#same"),
    subject("status", "#status"),
    subject("subtitle", "#subtitle"),
    subject("late", "#late"),
    subject("open", "#open"),
    subject("body", "body"),
  ],
  states: [
    state("default", [NAV], { subject: "title", count: 1 }),
    state("opened", [], { subject: "body", attribute: "class", equals: "opened" }),
    // Confirmed by presence, not by the changed text, so an edit to the text cannot unconfirm the state; the step's
    // own `{ ok: true }` is what shows the change landed (ADR-0094:D67).
    state("stepped", [NAV, { kind: "data-change", change_id: "fill" }], { subject: "status", count: 1 }),
  ],
  actions: [{ action_id: "open", action: { kind: "click", subject: "open" }, expected_after_state: "opened" }],
  native_control_inventory: { scope_locator: "#surface" },
  observed_assets: [],
  fault_triggers: [],
});

type EditSpec = { readonly edit_id: string; readonly clause: string; readonly state: string; readonly css?: string; readonly script?: string };
const editOf = (e: EditSpec): Raw => ({
  edit_id: e.edit_id,
  cites: { id: e.clause, revision: REV },
  builds: `A wrong build for the edit-check calibration pack (${e.edit_id}).`,
  state: e.state,
  ...(e.css === undefined ? {} : { css: e.css }),
  ...(e.script === undefined ? {} : { script: e.script }),
});

// The main pack's edits. Seven are caught, one missed, six broken on their own load, and two broken at load.
const MAIN_EDITS: readonly EditSpec[] = [
  { edit_id: "title-caught", clause: C.title, state: "default", script: "document.getElementById('title').textContent = 'Inbx';" },
  // Missed: the title's background changes (the page changes) but no rule reads it.
  { edit_id: "title-missed", clause: C.title, state: "default", css: "#title{background:#ff0000}" },
  // Broken (ADR-0094:D29 control): parses, applies, matches no element — the page does not change.
  { edit_id: "noop", clause: C.title, state: "default", css: "#no-such-element{color:#ff0000}" },
  // Broken, though the half it ran empties the card count (the card outline would fail on the half-applied page).
  { edit_id: "script-throws", clause: C.card, state: "default", script: "document.getElementById('card-count').textContent = ''; throw new Error('edit script boom after a write');" },
  { edit_id: "script-rejects", clause: C.title, state: "default", script: "await new Promise((_, reject) => setTimeout(() => reject(new Error('edit script rejects')), 20));" },
  { edit_id: "script-never-settles", clause: C.title, state: "default", script: "await new Promise(() => {});" },
  // Broken, though its valid half hides the card count: the second rule's selector does not parse and is dropped.
  { edit_id: "css-dropped-rule", clause: C.card, state: "default", css: "#card-count{display:none} !!! {color:#ff0000}" },
  { edit_id: "css-empty-rule", clause: C.title, state: "default", css: "#title{colr:#ff0000}" },
  // Caught: the label overlaps the lead (in_order) and the gaps become uneven (even_gaps); heights are untouched.
  { edit_id: "row-overlap", clause: C.row, state: "default", css: '[data-scope="rows"] .label{margin-left:-30px}' },
  // Caught: both parts fail their match — the closed outline must name both.
  { edit_id: "card-parts", clause: C.card, state: "default", script: "document.getElementById('card-title').textContent = 'Quarterly plans'; document.getElementById('card-count').textContent = '';" },
  // Caught: text inside the region outside every part (ADR-0094:D84's false pass).
  { edit_id: "card-extra", clause: C.card, state: "default", script: "document.getElementById('card').insertAdjacentHTML('beforeend', ' <em>Draft</em>');" },
  // Caught only if applied after the after-state confirmation of `default —open→ opened` (state S = opened).
  { edit_id: "steady-moves", clause: C.steady, state: "opened", css: "#steady{top:240px}" },
  // Caught only if `default`, the same-as rule's other state, is captured WITHOUT the edit.
  { edit_id: "same-grows", clause: C.same, state: "opened", css: "#same{height:60px}" },
  // Caught only if applied after the data-change step (the step would overwrite an earlier write).
  { edit_id: "status-empty", clause: C.status, state: "stepped", script: "document.getElementById('status').textContent = 'empty';" },
  // Broken at load: a state the binding does not declare, and a clause the obligation list does not hold.
  { edit_id: "ghost-state", clause: C.title, state: "ghost", css: "#title{color:#ff0000}" },
  { edit_id: "unknown-clause", clause: "EC:C99", state: "default", css: "#title{color:#ff0000}" },
];
const LOADABLE_MAIN = MAIN_EDITS.filter((e) => e.state !== "ghost" && e.clause !== "EC:C99").length;
const MAIN_CLAUSES = [C.title, C.row, C.card, C.steady, C.same, C.status];

// ---------------------------------------------------------------- spawns
type Spawn = { readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly out: string; readonly raw: Raw; readonly summary: RunSummary };
type Inputs = { readonly contract: string; readonly binding: Raw; readonly obligations: Raw };
/** Write the inputs, serve PAGE, run the CLI once; `edits` is the edits file's text, or null for no `--edits`. */
function scenario(name: string, inputs: Inputs, edits: string | null, opts: { readonly url?: string; readonly contractText?: string } = {}): () => Promise<Spawn & { readonly editsPath: string | null }> {
  let result: (Spawn & { readonly editsPath: string | null }) | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
    writeFileSync(file("contract"), withBinding(opts.contractText ?? inputs.contract, inputs.binding));
    writeFileSync(file("obligations"), JSON.stringify(inputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    const editsPath = edits === null ? null : file("edits");
    if (editsPath !== null && edits !== null) writeFileSync(editsPath, edits);
    const server = Bun.serve({ port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const url = opts.url ?? `http://127.0.0.1:${server.port}/`;
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", url, "--out", out, ...RUN_ARGS, ...(editsPath === null ? [] : ["--edits", editsPath])]);
      let raw: Raw;
      try {
        raw = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as Raw;
      } catch {
        throw new Error(`${name}: no ${SUMMARY} (exit ${r.code})\nstdout: ${r.stdout}\nstderr: ${r.stderr.slice(0, 3000)}`);
      }
      return (result = { ...r, out, raw, summary: raw as unknown as RunSummary, editsPath });
    } finally {
      server.stop(true);
    }
  };
}

const MAIN_INPUTS: Inputs = { contract: contract("ec", MAIN_CLAUSES), binding: binding("ec"), obligations: obligations("edit-check", MAIN_CLAUSES) };
const MAIN_EDITS_TEXT = JSON.stringify({ schema_version: "1", edits: MAIN_EDITS.map(editOf) }, null, 2);
const plainRun = scenario("plain", MAIN_INPUTS, null);
const editsRun = scenario("edits", MAIN_INPUTS, MAIN_EDITS_TEXT);

const editCheckOf = (s: Spawn): EditCheck => {
  const ec = s.raw["edit_check"] as EditCheck | undefined;
  if (ec === undefined) throw new Error(`no edit_check in the summary (exit ${s.code}); keys: ${Object.keys(s.raw).join(", ")}\nstderr: ${s.stderr.slice(0, 2000)}`);
  return ec;
};
const entryOf = (s: Spawn, id: string): EditEntry => {
  const e = editCheckOf(s).entries.find((x) => x.edit_id === id);
  if (e === undefined) throw new Error(`no entry ${id}; entries: ${JSON.stringify(editCheckOf(s).entries.map((x) => [x.edit_id, x.outcome, x.error]))}`);
  return e;
};
const outcomeOf = (s: Spawn, id: string) => {
  const e = entryOf(s, id);
  return { id, outcome: e.outcome, error: e.outcome === Outcome.Broken ? "…" : e.error };
};
const as = (id: string, outcome: Outcome) => ({ id, outcome, error: outcome === Outcome.Broken ? "…" : undefined });
const brokenError = (s: Spawn, id: string): string => {
  const e = entryOf(s, id);
  if (e.outcome !== Outcome.Broken) throw new Error(`${id} is ${e.outcome}, not broken: ${JSON.stringify(e)}`);
  if (e.error === undefined) throw new Error(`${id} is broken with no error`);
  return e.error;
};
const failedClaimsOf = (s: Spawn, id: string, rule_id: string) => [...new Set((entryOf(s, id).failing ?? []).filter((f) => f.rule_id === rule_id).flatMap((f) => f.failed_claims))].sort();
const uncoveredOf = (s: Spawn) => editCheckOf(s).uncovered.map((u) => `${u.rule_id} ${u.claim}`).sort();

/** The correct-page rows, without run-specific identifiers: what each obligation's cell decided, and on what. */
const rowsProjection = (s: Spawn) => s.summary.rows.map((r) => JSON.stringify([r.contract.source_obligation_id, r.applicability.state, r.applicability.viewport, r.verifier.rule_id, r.status, r.unverified_reason ?? null, r.evidence.expected, r.evidence.observed])).sort();
const capturesProjection = (s: Spawn) => s.summary.captures.map((c) => `${c.state_id} ${c.viewport.w}x${c.viewport.h} ${c.screenshot} ${c.screenshot_sha256}`).sort();
const statusesOf = (s: Spawn) => s.summary.rows.map((r) => `${r.contract.source_obligation_id} ${r.applicability.viewport} ${r.status}${r.unverified_reason === undefined ? "" : ` ${r.unverified_reason}`}`).sort();
const filesOf = (s: Spawn) => readdirSync(s.out).filter((f) => f !== SUMMARY).sort();
// NOTE SIS-1820 — `costs.bytes` counts the summary file's own serialized size, and the summary of an edits run
// must carry `edit_check` (ADR-0094:D112) and the `--edits` argv, so it is larger by construction. ADR-0092:D21 asks
// that the correct-page run be unchanged by the edit check, so bytes compares the correct-page artifacts only: the
// screenshots `costs.bytes` sums, read from disk, without the summary's own size.
const costsWithoutTime = (s: Spawn) => ({ ...s.summary.costs, wall_ms: 0, bytes: s.summary.captures.reduce((n, c) => n + statSync(join(s.out, c.screenshot)).size, 0) });

// ================================================================= ADR-0094:D27 — no edits file
describe("edit check CLI — with no edits file the run is exactly today's (ADR-0094:D27 / ADR-0094:D38)", () => {
  test("ADR-0094:D38 faithful precondition: the calibration contract passes on the correct page — every row of every clause passes at both layouts, exit 0", async () => {
    const s = await plainRun();
    const statuses = statusesOf(s);
    // NOTE a fixture that the engine refuses would make every later control vacuous: name what it said.
    if (statuses.some((l) => !l.endsWith(" pass"))) throw new Error(`the correct page does not pass: ${JSON.stringify(statuses)}\ndiagnostics: ${JSON.stringify(s.summary.run_diagnostics)}\nfailures: ${JSON.stringify(s.summary.collection_failures)}`);
    expect(statuses.length).toBe(MAIN_CLAUSES.length * 2);
    for (const id of MAIN_CLAUSES) {
      for (const vp of [ViewportClass.Mobile, ViewportClass.Desktop]) expect(statuses).toContain(`${id} ${vp} ${RowStatus.Pass}`);
    }
    expect(s.code).toBe(0);
  }, E2E_MS);

  test("ADR-0094:D27 / ADR-0094:D112: a run given no --edits holds no edit_check key, and prints no edit-check line", async () => {
    const s = await plainRun();
    expect(Object.keys(s.raw)).not.toContain("edit_check");
    expect(s.stdout).not.toMatch(/edit[ _-]?check/i);
  }, E2E_MS);
});

// ================================================================= ADR-0094:D38 — the edits run
describe("edit check CLI — each wrong build as a page edit: caught, missed, broken and uncovered (ADR-0094:D38 / ADR-0094:D29 / ADR-0094:D106 / ADR-0094:D107 / ADR-0094:D112)", () => {
  test("ADR-0094:D112: the summary holds edit_check with status ran, the file's path and sha256, and one entry per edit in file order", async () => {
    const s = await editsRun();
    const ec = editCheckOf(s);
    expect(ec.status).toBe("ran");
    expect(ec.path).toBe(s.editsPath!);
    expect(ec.sha256).toBe(sha256(MAIN_EDITS_TEXT));
    expect(ec.entries.map((e) => e.edit_id)).toEqual(MAIN_EDITS.map((e) => e.edit_id));
    for (const [i, e] of ec.entries.entries()) {
      expect({ id: e.edit_id, cites: e.cites, state: e.state }).toEqual({ id: MAIN_EDITS[i]!.edit_id, cites: { id: MAIN_EDITS[i]!.clause, revision: REV }, state: MAIN_EDITS[i]!.state });
    }
  }, E2E_MS);

  test("ADR-0094:D38 / ADR-0094:D106 faithful case: an edit that breaks a claim is caught — the title edit fails the title rule at both layouts, each failing instance naming its clause and the rule's one claim", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "title-caught")).toEqual(as("title-caught", Outcome.Caught));
    const failing = entryOf(s, "title-caught").failing ?? [];
    // Applied before EVERY capture of S, not only at the first key (the hover-re-arrival violator's shape).
    expect(failing.filter((f) => f.rule_id === "ec-title").map((f) => f.viewport).sort()).toEqual([ViewportClass.Desktop, ViewportClass.Mobile]);
    for (const f of failing) {
      expect(f.cites).toBe(C.title);
      expect(f.failed_claims).toHaveLength(1);
    }
  }, E2E_MS);

  test("ADR-0094:D29 violating case / ADR-0094:D106: an edit that changes the page in a way no rule checks is missed, listing the judged instance's disposition on both pages (pass on each)", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "title-missed")).toEqual(as("title-missed", Outcome.Missed));
    const judged = entryOf(s, "title-missed").judged ?? [];
    expect(judged.map((j) => `${j.rule_id} ${j.cites} ${j.viewport} ${j.edited}/${j.correct}`).sort()).toEqual([`ec-title ${C.title} ${ViewportClass.Desktop} pass/pass`, `ec-title ${C.title} ${ViewportClass.Mobile} pass/pass`]);
  }, E2E_MS);

  test("ADR-0094:D29 named control (an edit that changes nothing) / ADR-0094:D107 / ADR-0094:D108: a CSS edit that matches no element is broken with an error — never missed, so the contract is not blamed", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "noop")).toEqual(as("noop", Outcome.Broken));
    expect(brokenError(s, "noop")).toMatch(/\S/);
  }, E2E_MS);

  test("ADR-0094:D107 malformed input: a script that throws is broken with its error, never caught, though the half it ran empties the card count", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "script-throws")).toEqual(as("script-throws", Outcome.Broken));
    expect(brokenError(s, "script-throws")).toContain("edit script boom after a write");
  }, E2E_MS);

  test("ADR-0094:D107: a script that rejects is broken with its error", async () => {
    const s = await editsRun();
    expect(brokenError(s, "script-rejects")).toContain("edit script rejects");
  }, E2E_MS);

  test("ADR-0094:D107: a script that does not settle within the capture budget is broken with an error, and the run goes on to the edits after it", async () => {
    const s = await editsRun();
    expect(brokenError(s, "script-never-settles")).toMatch(/\S/);
    expect(outcomeOf(s, "row-overlap")).toEqual(as("row-overlap", Outcome.Caught));
  }, E2E_MS);

  test("ADR-0094:D107 malformed input: CSS holding a rule the parser drops is broken, never caught, though its valid half hides the card count", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "css-dropped-rule")).toEqual(as("css-dropped-rule", Outcome.Broken));
    expect(brokenError(s, "css-dropped-rule")).toMatch(/\S/);
  }, E2E_MS);

  test("ADR-0094:D107: CSS whose style rule keeps no declaration is broken", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "css-empty-rule")).toEqual(as("css-empty-rule", Outcome.Broken));
  }, E2E_MS);

  test("ADR-0094:D104 malformed input: an edit naming an unknown state and an edit citing an unknown clause are broken at load, naming the state and the clause", async () => {
    const s = await editsRun();
    expect(brokenError(s, "ghost-state")).toContain("ghost");
    expect(brokenError(s, "unknown-clause")).toContain("EC:C99");
  }, E2E_MS);

  test("ADR-0094:D111: a line edit names the claims it failed — in_order and even_gaps — and never `equal`, which it did not break", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "row-overlap")).toEqual(as("row-overlap", Outcome.Caught));
    const claims = failedClaimsOf(s, "row-overlap", "ec-row");
    expect(claims).toContain("in_order");
    expect(claims).toContain("even_gaps");
    expect(claims).not.toContain("equal");
  }, E2E_MS);

  test("ADR-0094:D111: a closed outline with two failing parts names BOTH parts (violator: naming only the first)", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "card-parts")).toEqual(as("card-parts", Outcome.Caught));
    const claims = failedClaimsOf(s, "card-parts", "ec-card");
    expect(claims).toContain("card-title");
    expect(claims).toContain("card-count");
  }, E2E_MS);

  test("ADR-0094:D111: text added in the region outside every part fails the outline's nothing-else claim", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "card-extra")).toEqual(as("card-extra", Outcome.Caught));
    expect(failedClaimsOf(s, "card-extra", "ec-card")).toContain("nothing-else");
  }, E2E_MS);

  test("ADR-0094:D105: an edit on a transition's to-state is applied after the after-state confirmation — the stable-geometry rule on the transition into S fails", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "steady-moves")).toEqual(as("steady-moves", Outcome.Caught));
    expect((entryOf(s, "steady-moves").failing ?? []).map((f) => f.rule_id)).toContain("ec-steady");
  }, E2E_MS);

  test("ADR-0094:D105: a same-as rule's other state is captured on the edit run WITHOUT the edit — the grown part differs from the unedited default and is caught", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "same-grows")).toEqual(as("same-grows", Outcome.Caught));
    expect((entryOf(s, "same-grows").failing ?? []).map((f) => f.rule_id)).toContain("ec-same");
  }, E2E_MS);

  test("ADR-0094:D105: an edit on a stepped state is applied after its data-change step — the status rule fails on the edited text", async () => {
    const s = await editsRun();
    expect(outcomeOf(s, "status-empty")).toEqual(as("status-empty", Outcome.Caught));
    expect((entryOf(s, "status-empty").failing ?? []).map((f) => f.rule_id)).toContain("ec-status");
  }, E2E_MS);

  test("ADR-0094:D29 named control (a claim no edit fails) / ADR-0094:D110 / ADR-0094:D111: the line's `equal` claim is the one uncovered claim, listed once by rule id and claim name", async () => {
    const s = await editsRun();
    expect(uncoveredOf(s)).toEqual(["ec-row equal"]);
  }, E2E_MS);

  test("ADR-0094:D112: the counts are 7 caught, 1 missed, 8 broken and 1 uncovered, with the edit run's wall time", async () => {
    const ec = editCheckOf((await editsRun()));
    expect(ec.counts).toMatchObject({ caught: 7, missed: 1, broken: 8, uncovered: 1 });
    expect(ec.wall_ms).toBeGreaterThan(0);
  }, E2E_MS);

  test("ADR-0094:D112: a missed edit, a broken edit or an uncovered claim makes the run exit 1, though every correct-page row passes", async () => {
    const s = await editsRun();
    for (const line of statusesOf(s)) expect(line).toMatch(/ pass$/);
    expect(s.code).toBe(1);
  }, E2E_MS);

  test("ADR-0094:D112 / ADR-0094:D113: the printed output shows the edit check's counts, with its loads on the same line", async () => {
    const s = await editsRun();
    const lines = s.stdout.split("\n").filter((l) => /caught/.test(l));
    expect(lines).toHaveLength(1);
    for (const word of ["missed", "broken", "uncovered", "edit_loads", "transition_resets", "step_resets"]) expect(lines[0]).toContain(word);
  }, E2E_MS);

  test("ADR-0094:D112: the summary with an edit check still decodes under the run-summary schema, keeping the edit check", async () => {
    const s = await editsRun();
    const decoded = decodeRunSummary(s.raw);
    if (!decoded.ok) throw new Error(`the summary does not decode: ${JSON.stringify(decoded.error)}`);
    expect((decoded.value as unknown as Raw)["edit_check"]).toEqual(s.raw["edit_check"]);
  }, E2E_MS);
});

// ================================================================= ADR-0094:D38 — edits never touch the page whose verdict counts
describe("edit check CLI — edits never run on the page whose verdict counts (ADR-0094:D38 / ADR-0094:D3 / ADR-0094:D106 / ADR-0094:D113 / ADR-0092:D21)", () => {
  test("ADR-0094:D38 / ADR-0094:D3: the correct-page rows are identical with and without --edits — same status, expected and observed for every cell", async () => {
    expect(rowsProjection((await editsRun()))).toEqual(rowsProjection((await plainRun())));
  }, E2E_MS);

  test("ADR-0094:D106: the edit run adds no capture and no screenshot — the capture list and each screenshot's sha256 are identical with and without --edits", async () => {
    expect(capturesProjection((await editsRun()))).toEqual(capturesProjection((await plainRun())));
  }, E2E_MS);

  test("ADR-0094:D106: the out directory holds the same files with and without --edits, and the outcome matrix is identical", async () => {
    expect(filesOf((await editsRun()))).toEqual(filesOf((await plainRun())));
    expect((await editsRun()).summary.matrix).toEqual((await plainRun()).summary.matrix);
  }, E2E_MS);

  test("ADR-0092:D21: the correct-page costs (captures, files, bytes, page_loads) are identical with and without --edits", async () => {
    expect(costsWithoutTime((await editsRun()))).toEqual(costsWithoutTime((await plainRun())));
  }, E2E_MS);

  test("ADR-0094:D113 / ADR-0094:D105: each edit that loads makes its own fresh load — edit_loads equals the loadable edits, and the two edits broken at load make none", async () => {
    const loads = editCheckOf((await editsRun())).page_loads;
    expect(loads.edit_loads).toBe(LOADABLE_MAIN);
    expect(Number.isInteger(loads.transition_resets) && loads.transition_resets >= 0).toBe(true);
    expect(Number.isInteger(loads.step_resets) && loads.step_resets >= 0).toBe(true);
  }, E2E_MS);
});

// ================================================================= ADR-0094:D106 — a catch is a fail the correct page passes
// A rule already failing on the correct page (ec-red), and one whose subject the correct page lacks (ec-absent,
// unverified there). Each gets an edit that makes it fail on the edited page. Neither may be caught, and neither rule's
// claim is covered. The title edit beside them is the faithful catch, so a run that judged nothing fails it.
const RED_CLAUSES = [C.title, C.red, C.absent];
const RED_EDITS: readonly EditSpec[] = [
  { edit_id: "title-caught", clause: C.title, state: "default", script: "document.getElementById('title').textContent = 'Inbx';" },
  { edit_id: "red-again", clause: C.red, state: "default", script: "document.getElementById('subtitle').textContent = 'Draftz';" },
  { edit_id: "absent-added", clause: C.absent, state: "default", script: "const d = document.createElement('div'); d.id = 'late'; d.style.height = '10px'; d.style.width = '10px'; document.getElementById('surface').appendChild(d);" },
  // The title clause is judged only in `default`, so an edit in `stepped` is where the contract does not look.
  { edit_id: "title-wrong-state", clause: C.title, state: "stepped", script: "document.getElementById('title').textContent = 'Inbx';" },
];
const redRun = scenario("red", { contract: contract("ecr", RED_CLAUSES), binding: binding("ecr"), obligations: obligations("edit-check-red", RED_CLAUSES) }, JSON.stringify({ schema_version: "1", edits: RED_EDITS.map(editOf) }));

describe("edit check CLI — an instance that is not `pass` on the correct page never makes a catch (ADR-0094:D106 / ADR-0094:D111)", () => {
  test("precondition: ec-red fails and ec-absent is unverified on the correct page; ec-title passes", async () => {
    const statuses = statusesOf((await redRun()));
    expect(statuses.filter((l) => l.startsWith(C.red))).toEqual([`${C.red} ${ViewportClass.Desktop} ${RowStatus.Fail}`, `${C.red} ${ViewportClass.Mobile} ${RowStatus.Fail}`]);
    expect(statuses.filter((l) => l.startsWith(C.absent)).every((l) => l.includes(RowStatus.Unverified))).toBe(true);
    expect(statuses.filter((l) => l.startsWith(C.title))).toEqual([`${C.title} ${ViewportClass.Desktop} ${RowStatus.Pass}`, `${C.title} ${ViewportClass.Mobile} ${RowStatus.Pass}`]);
  }, E2E_MS);

  test("ADR-0094:D106: an edit whose rule fails on both pages is missed, its instances listed fail/fail (violator: any fail counted as caught)", async () => {
    const s = await redRun();
    expect(outcomeOf(s, "red-again")).toEqual(as("red-again", Outcome.Missed));
    expect((entryOf(s, "red-again").judged ?? []).map((j) => `${j.rule_id} ${j.viewport} ${j.edited}/${j.correct}`).sort()).toEqual([`ec-red ${ViewportClass.Desktop} fail/fail`, `ec-red ${ViewportClass.Mobile} fail/fail`]);
  }, E2E_MS);

  test("ADR-0094:D106: an edit whose rule is unverified on the correct page and fails on the edited one is missed (violator: unverified read as a pass)", async () => {
    const s = await redRun();
    expect(outcomeOf(s, "absent-added")).toEqual(as("absent-added", Outcome.Missed));
    const judged = entryOf(s, "absent-added").judged ?? [];
    expect(judged.length).toBeGreaterThan(0);
    for (const j of judged) expect({ rule: j.rule_id, edited: j.edited, correct: j.correct }).toEqual({ rule: "ec-absent", edited: "fail", correct: "unverified" });
  }, E2E_MS);

  test("ADR-0094:D106: an edit whose state no rule citing its clause is judged in is missed", async () => {
    expect(outcomeOf((await redRun()), "title-wrong-state")).toEqual(as("title-wrong-state", Outcome.Missed));
  }, E2E_MS);

  test("ADR-0094:D111 / ADR-0094:D110: a rule that never passes on the correct page is in the check and its claim is uncovered — ec-red and ec-absent each listed once, ec-title covered", async () => {
    const s = await redRun();
    expect(outcomeOf(s, "title-caught")).toEqual(as("title-caught", Outcome.Caught));
    expect(editCheckOf(s).uncovered.map((u) => u.rule_id).sort()).toEqual(["ec-absent", "ec-red"]);
  }, E2E_MS);
});

// ================================================================= ADR-0094:D104 — an invalid edits file
const invalidRun = scenario("invalid", MAIN_INPUTS, "{ not json");

describe("edit check CLI — an edits file that cannot be enumerated is invalid, and the correct-page run is unaffected (ADR-0094:D104 / ADR-0094:D112)", () => {
  test("ADR-0094:D104 / ADR-0094:D112: text that is not JSON makes the edit check invalid with a diagnostic, and the run exit 2", async () => {
    const s = await invalidRun();
    const ec = editCheckOf(s);
    expect(ec.status).toBe("invalid");
    expect(ec.diagnostic ?? "").toMatch(/\S/);
    expect(ec.entries).toEqual([]);
    expect(ec.page_loads.edit_loads).toBe(0);
    expect(s.code).toBe(2);
  }, E2E_MS);

  test("ADR-0094:D104: the correct-page rows, captures and page loads are those of the run with no edits file", async () => {
    const s = await invalidRun();
    expect(rowsProjection(s)).toEqual(rowsProjection((await plainRun())));
    expect(capturesProjection(s)).toEqual(capturesProjection((await plainRun())));
    expect(s.summary.costs.page_loads).toEqual((await plainRun()).summary.costs.page_loads);
  }, E2E_MS);
});

// ================================================================= ADR-0094:D114 — the correct-page run cannot be judged
const blockedRun = scenario("blocked", MAIN_INPUTS, MAIN_EDITS_TEXT, { contractText: MAIN_INPUTS.contract.replace("@dvl 2", "@dvl 9") });
const unavailableRun = scenario("unavailable", MAIN_INPUTS, MAIN_EDITS_TEXT, { url: "http://127.0.0.1:1/" });

describe("edit check CLI — an edits file beside a blocked or unavailable correct-page run is not-run (ADR-0094:D114)", () => {
  test("ADR-0094:D114: a blocked correct-page run (a malformed contract) keeps its exit 2, and edit_check is not-run with a reason and no edit load", async () => {
    const s = await blockedRun();
    expect(s.code).toBe(2);
    const ec = editCheckOf(s);
    expect(ec.status).toBe("not-run");
    expect(ec.diagnostic ?? "").toMatch(/\S/);
    expect(ec.entries).toEqual([]);
    expect(ec.page_loads.edit_loads).toBe(0);
  }, E2E_MS);

  test("ADR-0094:D114: an unavailable producer keeps its exit 3, and edit_check is not-run with a reason and no edit load", async () => {
    const s = await unavailableRun();
    expect(s.code).toBe(3);
    const ec = editCheckOf(s);
    expect(ec.status).toBe("not-run");
    expect(ec.diagnostic ?? "").toMatch(/\S/);
    expect(ec.page_loads.edit_loads).toBe(0);
  }, E2E_MS);
});

// ================================================================= ADR-0094:D115 — a same-as other state on another document
// With `--url`, every state's navigate step names the one CLI document, so the binding reaches a second document inside
// one run through a harness step: a state whose setup names a harness is a different target from one that names none,
// and the run loads it apart (`run-command.ts` `targetOf` / `sameTarget`). Here the same-as rule is judged in `default`
// (document A, no harness) against `other` (document B, reached by the harness, which loads `?doc=b`). The two documents
// lay `#same` out identically, so the rule passes on the correct page; the one CSS edit on `default` grows `#same`.
// Per ADR-0094:D105 the edit's run captures `default` edited and `other` without the edit; `other` is on another
// document, so its run makes a second fresh load, which ADR-0094:D115 counts under `edit_loads` — one load for S's
// document plus one for O's, per edit (KTD3 plans S and O; KTD5 gives each edit one context and one lane; KTD17 maps the
// loop's `state_matrix` counter to `edit_loads`). No step and no transition is planned, so neither reset counter moves.
// Plausible violators: the second document's load not counted at all (edit_loads 1), counted under a fourth counter or a
// reset counter, or added to `costs.page_loads`.
const DOC_CLAUSE = "EC:DOCSAME";
const DOC_HARNESS = "dv-edit-check-doc-b";
const DOC_PAGE = (doc: string) => `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/20px sans-serif}
#surface{position:relative;height:200px}
#same{position:absolute;top:20px;left:0;width:120px;height:44px}
</style><body data-doc="${doc}"><main id="surface"><div id="same">same</div></main></body>`;
const DOC_EDITS_TEXT = JSON.stringify({ schema_version: "1", edits: [editOf({ edit_id: "doc-same-grows", clause: DOC_CLAUSE, state: "default", css: "#same{height:60px}" })] });
const DOC_LOADABLE_EDITS = 1;
const docInputs = (): Inputs => ({
  contract: dvlHeader("ecd", "EC", REV) + sameAs("ec-doc-same", DOC_CLAUSE, "default", "other"),
  obligations: {
    schema_version: "1",
    ledger_ref: "edit-check-doc",
    obligations: [{ source_obligation_id: DOC_CLAUSE, source_revision: REV, complete_meaning: `${DOC_CLAUSE} — ec-doc-same across two documents (ADR-0094:D115 control; fixture promise, not product acceptance)`, applicability: { surface: "page", consumer: CONSUMER, state: "default", ...ALL }, verifier_kinds: ["measure"] }],
  },
  binding: {
    schema_version: "1",
    binding_id: "ecd-binding",
    contract_id: "ecd",
    consumer_id: CONSUMER,
    subjects: [subject("same", "#same"), subject("body", "body")],
    states: [
      state("default", [NAV], { subject: "body", attribute: "data-doc", equals: "a" }),
      state("other", [NAV, { kind: "harness", harness_id: DOC_HARNESS }], { subject: "body", attribute: "data-doc", equals: "b" }),
    ],
    actions: [],
    native_control_inventory: { scope_locator: "#surface" },
    observed_assets: [],
    fault_triggers: [],
  },
});
/** Serve document A at `/` and document B at `?doc=b`; run the CLI once with the harness that lands on B. */
function docScenario(name: string, edits: string | null): () => Promise<Spawn> {
  let result: Spawn | undefined;
  return async () => {
    if (result !== undefined) return result;
    const dir = tmp();
    const inputs = docInputs();
    const file = (n: string, ext = "json") => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : ext}`);
    writeFileSync(file("contract"), withBinding(inputs.contract, inputs.binding));
    writeFileSync(file("obligations"), JSON.stringify(inputs.obligations));
    writeFileSync(file("profile"), JSON.stringify(profileV1()));
    writeFileSync(
      file("harness", "ts"),
      `export const harness_id = ${JSON.stringify(DOC_HARNESS)};
export async function apply(page, baseUrl, timeoutMs) {
  try {
    const url = new URL(baseUrl); url.searchParams.set("doc", "b");
    await page.goto(url.href, { waitUntil: "load", timeout: timeoutMs });
    return { ok: true, value: { path: url.pathname + url.search } };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
`,
    );
    if (edits !== null) writeFileSync(file("edits"), edits);
    const server = Bun.serve({ port: 0, fetch: (req) => new Response(DOC_PAGE(new URL(req.url).searchParams.get("doc") === "b" ? "b" : "a"), { headers: { "content-type": "text/html" } }) });
    try {
      const out = tmp();
      const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--harness", file("harness", "ts"), "--out", out, "--viewport", "375x812,1280x720", "--state", "default,other", ...(edits === null ? [] : ["--edits", file("edits")])]);
      let raw: Raw;
      try {
        raw = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as Raw;
      } catch {
        throw new Error(`${name}: no ${SUMMARY} (exit ${r.code})\nstdout: ${r.stdout}\nstderr: ${r.stderr.slice(0, 3000)}`);
      }
      return (result = { ...r, out, raw, summary: raw as unknown as RunSummary });
    } finally {
      server.stop(true);
    }
  };
}
const docPlainRun = docScenario("doc-plain", null);
const docEditsRun = docScenario("doc-edits", DOC_EDITS_TEXT);

describe("edit check CLI — a same-as rule's other state on another document is loaded inside the edit's run and counted under edit_loads (ADR-0094:D115 / ADR-0094:D113 / ADR-0094:D105 / ADR-0092:D21)", () => {
  test("ADR-0094:D115: a load an edit's run makes for a same-as other state on another document is counted under edit_check.page_loads.edit_loads — one load for S's document plus one for O's per edit, no reset, and costs.page_loads unchanged", async () => {
    const plain = await docPlainRun();
    // NOTE precondition: the rule passes on the correct page at both layouts, so the catch below is the edit's.
    const statuses = statusesOf(plain);
    if (statuses.some((l) => !l.endsWith(" pass"))) throw new Error(`the correct page does not pass: ${JSON.stringify(statuses)}\ndiagnostics: ${JSON.stringify(plain.summary.run_diagnostics)}\nfailures: ${JSON.stringify(plain.summary.collection_failures)}\nstderr: ${plain.stderr.slice(0, 2000)}`);
    expect(statuses).toEqual([`${DOC_CLAUSE} ${ViewportClass.Desktop} ${RowStatus.Pass}`, `${DOC_CLAUSE} ${ViewportClass.Mobile} ${RowStatus.Pass}`]);
    const s = await docEditsRun();
    const ec = editCheckOf(s);
    expect(ec.status).toBe("ran");
    // The other state was reached on its own document and captured WITHOUT the edit (ADR-0094:D105): the grown part
    // differs from it, so the edit is caught.
    expect(outcomeOf(s, "doc-same-grows")).toEqual(as("doc-same-grows", Outcome.Caught));
    expect(ec.page_loads).toEqual({ edit_loads: DOC_LOADABLE_EDITS * 2, transition_resets: 0, step_resets: 0 });
    expect(s.summary.costs.page_loads).toEqual(plain.summary.costs.page_loads);
  }, E2E_MS * 2);
});

test("a transition edit that loses its destination cannot earn a catch for moving the control", async () => {
  const leave = editOf({ edit_id: "leave", clause: C.steady, state: "opened",
    script: "document.body.className = 'closed'; document.getElementById('steady').style.height = '99px';" });
  const run = await scenario("leave", MAIN_INPUTS, JSON.stringify({ schema_version: "1", edits: [leave] }))();
  expect(entryOf(run, "leave")).toMatchObject({
    outcome: Outcome.Missed,
    collection_failures: expect.arrayContaining([expect.objectContaining({ state_id: "default|open", reason: "state-unreachable" })]),
  });
}, E2E_MS);
