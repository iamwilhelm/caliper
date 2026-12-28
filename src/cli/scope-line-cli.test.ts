import { withBinding } from "../core/test-binding";
// proves ADR-0094:D29 (for each new form, a faithful and a violating control, and the condition that skipped its own
//        violation) / ADR-0094:D30 (each claim, judged on a real page, fails by name on its violating region and passes
//        on its faithful one) / ADR-0094:D77 (an uncited claim reads contract-invalid naming it, while the faithful
//        rules beside it are still judged) / ADR-0094:D31 (a part clipped by an ancestor is not showing; a part under an
//        opaque overlay and unclipped is) / ADR-0094:D44 (at every captured width: a flex part that grows and hides
//        passes; a part hidden while the room holds it fails; a room a fraction of a pixel either side of the need takes
//        the arithmetic's verdict) / ADR-0094:D28 + ADR-0094:D76 (a scope whose locator selects only collapsed rows, on
//        a page where one row is open at load, fails its count) / ADR-0094:D40 (a row found by its key keeps a row
//        with a wrong name, so the rule about the name fails and the line rule on the same row passes; a keyed scope
//        with no fixture records is reported) / ADR-0092:D2 + ADR-0092:D6 (one browser session per run, each capture
//        inside the per-capture budget) · plan-0650 U9 / KTD13
// ONE inline page, served over HTTP, holds every region: each region is its own scope subject with three rows, and
// every rule is one obligation, so one Chromium launch proves every claim's faithful and violating side and a broken
// run fails the faithful rows' `pass` assertions. Parts are three shared subjects (`lead`, `label`, `tail`); scope
// membership is what keeps one region's parts out of another region's rules.
// Plausible violators: any of plan-0650 U3–U7's, reached through the real collector — membership by rect overlap,
// `occluded_sample` read as not showing, a count checked only where the locator matched, the padding box or the
// declared flex basis used as room, a rounded room.
//
// NOTE test_writer (SIS-1817): the wire shapes are test-support's SIS-1817 NOTE block; the `--url` run has no fixture
// records, so a keyed scope reports `key:records-unavailable` (plan-0650 KTD8).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPTURE_BUDGET_MS } from "../../workflow/budgets";
import { bounded } from "../browser/test-deadlines";
import { UnverifiedReason, ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { LINE_CLAIMS, lineOf, profileV1, type LineClaim } from "../core/test-support";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const SUMMARY = "design-verify.json";
const E2E_MS = 240_000;
const tmp = () => mkdtempSync(join(tmpdir(), "dv-scope-line-"));

// ---------------------------------------------------------------- the page
type Raw = Record<string, unknown>;
const CONSUMER = "scope-line";
const PARTS = ["lead", "label", "tail"] as const;
/** A region: three `.row`s inside `<section data-scope=id>`, each with lead (20), label (80), tail (40), gap 8. */
type Region = { readonly id: string; readonly css?: string; readonly rows?: readonly string[]; readonly wrap?: (rows: string) => string };
const row = (inner = `<span class="lead"></span><span class="label">label</span><span class="tail"></span>`, attrs = "") => `<div class="row"${attrs}>${inner}</div>`;
const REGIONS: readonly Region[] = [
  { id: "order-ok" },
  { id: "order-bad", css: "§ .label{margin-left:-30px}" },
  { id: "line-ok", css: "§ .lead{height:10px}" },
  { id: "line-bad", css: "§ .row{flex-wrap:wrap;width:120px;height:auto}" },
  { id: "gaps-ok" },
  { id: "gaps-bad", css: "§ .tail{margin-left:6px}" },
  { id: "starts-ok" },
  { id: "starts-bad", css: "§ .lead{margin-left:10px}" },
  { id: "equal-ok" },
  { id: "equal-bad", css: "§ .tail{height:20px}" },
  { id: "nearer-ok", css: "§ .lead{margin-right:-4px}" },
  { id: "nearer-bad" },
  // label cut (its text overflows a hidden 80px box) while tail is at its 40px floor; the bad twin's tail is 60 wide.
  { id: "giveway-ok", css: "§ .label{overflow:hidden;white-space:nowrap}", rows: [0, 1, 2].map(() => row(`<span class="lead"></span><span class="label">a label far too long for its eighty pixels</span><span class="tail"></span>`)) },
  { id: "giveway-bad", css: "§ .label{overflow:hidden;white-space:nowrap}§ .tail{width:60px}", rows: [0, 1, 2].map(() => row(`<span class="lead"></span><span class="label">a label far too long for its eighty pixels</span><span class="tail"></span>`)) },
  // tail starts at 116 inside a 110px row that clips (label, 28..108, is whole): present, laid out, CSS-visible, and clipped by the row.
  { id: "shows-clipped", css: "§ .row{overflow:hidden;width:110px}" },
  { id: "shows-occluded", css: "§ .overlay{position:absolute;inset:0;background:#000000;z-index:2}", wrap: (rows) => `<div style="position:relative">${rows}<div class="overlay"></div></div>` },
  // The fits regions: `tail` is marked "where it shows" with floor 40; the line box is the row (padding 0).
  // fits-flex: label grows to fill, so whenever tail is hidden (row < 156) the room is 0 — rightly hidden.
  { id: "fits-flex", css: "§ .row{width:calc(100vw - 200px);container-type:inline-size}§ .label{flex:1 1 80px;min-width:0}@container (max-width:155px){§ .tail{display:none}}" },
  // fits-eager: label stays 80; tail hides below a 250px row, so at 375 (row 175, room 67) it hides while it fits.
  { id: "fits-eager", css: "§ .row{width:calc(100vw - 200px);container-type:inline-size}@container (max-width:249px){§ .tail{display:none}}" },
  // Sub-pixel: room = W − 20 − 80 − 8; the need is 40 + 8. W 155.6 → 47.6 (pass); W 156.4 → 48.4 (fail).
  { id: "fits-sub-ok", css: "§ .row{width:155.6px}§ .tail{display:none}" },
  { id: "fits-sub-bad", css: "§ .row{width:156.4px}§ .tail{display:none}" },
  { id: "uncited" },
  // ADR-0094:D28's false pass: the scope selects collapsed rows only; row 2 of `open` is open at load, in markup.
  { id: "open", rows: [row(undefined, ' aria-expanded="false"'), row(undefined, ' aria-expanded="true"'), row(undefined, ' aria-expanded="false"')] },
  { id: "closed", rows: [0, 1, 2].map(() => row(undefined, ' aria-expanded="false"')) },
  // ADR-0094:D40: rows keyed k1..k3; k2's label reads "BETA!" where its rule wants "beta".
  { id: "keyed", rows: [["k1", "alpha"], ["k2", "BETA!"], ["k3", "gamma"]].map(([k, t]) => row(`<span class="lead"></span><span class="label">${t}</span><span class="tail"></span>`, ` data-design-key="${k}"`)) },
];
/** A region's CSS writes `§` for its own section, so no rule reaches another region. */
const scoped = (css: string, id: string) => css.replaceAll("§", `[data-scope="${id}"]`);
const PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/16px sans-serif}
.row{display:flex;gap:8px;align-items:center;height:24px;width:300px;padding:0;margin:0 0 4px 0}
.lead,.label,.tail{display:block;flex:none;height:16px;background:#cccccc}
.lead{width:20px}.label{width:80px}.tail{width:40px}
section{margin:0 0 8px 0}
${REGIONS.map((r) => scoped(r.css ?? "", r.id)).join("\n")}
</style><main id="surface">${REGIONS.map((r) => {
  const rows = (r.rows ?? [row(), row(), row()]).join("");
  return `<section data-scope="${r.id}">${r.wrap === undefined ? rows : r.wrap(rows)}</section>`;
}).join("")}</main>`;

// ---------------------------------------------------------------- inputs
const READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };
const scopeId = (region: string) => `s-${region}`;
type Case = { id: string; dvl: string };
function lineLaw(id: string, scope: string, declarations: string, count = 3): Case {
  return { id, dvl: `@state default {
  where: mobile;
  width: by-width;
  within: ${scope} ${count};
  @rule ${id} ${id} {
    @line { tolerance: 0px; ${declarations} }
  }
}` };
}
function claimLaw(id: string, region: string, claim: LineClaim, args = "", parts = PARTS.join(", "), count = 3) {
  const other = LINE_CLAIMS.filter(key => key !== claim).map(key => key.replaceAll("_", "-"));
  return lineLaw(id, scopeId(region), `
    parts: ${parts};
    ${claim.replaceAll("_", "-")}: ${id}${args ? " " + args : ""};
    unclaimed: ${other.join(", ")};`, count);
}
const fitsLaw = (id: string, region: string) =>
  claimLaw(id, region, "hides_only_when_not_fit", "tail within " + scopeId(region), "lead, label, tail 40px where-shown 3");
const GIVE_WAY = "lead, label 30px, tail 40px";

/** Each rule id is its own clause id, so each row is one rule's verdict. [rule, region, expected status]. */
const CLAIM_RULES: readonly [Case, RowStatus][] = [
  [claimLaw("SL:in-order-ok", "order-ok", "in_order"), RowStatus.Pass],
  [claimLaw("SL:in-order-bad", "order-bad", "in_order"), RowStatus.Fail],
  [claimLaw("SL:one-line-ok", "line-ok", "on_one_line"), RowStatus.Pass],
  [claimLaw("SL:one-line-bad", "line-bad", "on_one_line"), RowStatus.Fail],
  [claimLaw("SL:gaps-ok", "gaps-ok", "even_gaps"), RowStatus.Pass],
  [claimLaw("SL:gaps-bad", "gaps-bad", "even_gaps"), RowStatus.Fail],
  [claimLaw("SL:starts-ok", "starts-ok", "starts_at", scopeId("starts-ok")), RowStatus.Pass],
  [claimLaw("SL:starts-bad", "starts-bad", "starts_at", scopeId("starts-bad")), RowStatus.Fail],
  [claimLaw("SL:equal-ok", "equal-ok", "equal", "height of lead, tail"), RowStatus.Pass],
  [claimLaw("SL:equal-bad", "equal-bad", "equal", "height of lead, tail"), RowStatus.Fail],
  [claimLaw("SL:nearer-ok", "nearer-ok", "nearer_than", "lead, label than label, tail"), RowStatus.Pass],
  [claimLaw("SL:nearer-bad", "nearer-bad", "nearer_than", "lead, label than label, tail"), RowStatus.Fail],
  [claimLaw("SL:giveway-ok", "giveway-ok", "gives_way", "tail, label", GIVE_WAY), RowStatus.Pass],
  [claimLaw("SL:giveway-bad", "giveway-bad", "gives_way", "tail, label", GIVE_WAY), RowStatus.Fail],
];
const CLAIM_NAME: Readonly<Record<string, string>> = { "SL:in-order-bad": "in_order", "SL:one-line-bad": "on_one_line", "SL:gaps-bad": "even_gaps", "SL:starts-bad": "starts_at", "SL:equal-bad": "equal", "SL:nearer-bad": "nearer_than", "SL:giveway-bad": "gives_way" };
const SHOWS_RULES = [claimLaw("SL:shows-clipped", "shows-clipped", "in_order"), claimLaw("SL:shows-occluded", "shows-occluded", "in_order")];
const FITS_RULES = [fitsLaw("SL:fits-flex", "fits-flex"), fitsLaw("SL:fits-eager", "fits-eager"), fitsLaw("SL:fits-sub-ok", "fits-sub-ok"), fitsLaw("SL:fits-sub-bad", "fits-sub-bad")];
// Intentionally use a literal to omit the citation on this single claim.
const UNCITED = lineLaw("SL:uncited", scopeId("uncited"), `line: ${JSON.stringify(lineOf([...PARTS], { in_order: {} }))};`);
const COUNT_RULES = [claimLaw("SL:open-at-load", "open", "in_order"), claimLaw("SL:all-closed", "closed", "in_order")];
const KEY_RULES = [
  claimLaw("SL:keyed-line", "keyed-k2", "in_order", "", PARTS.join(", "), 1),
  { id: "SL:keyed-name", dvl: `@state default {
  where: mobile;
  width: by-width;
  within: ${scopeId("keyed-k2")} 1;
  @rule SL:keyed-name SL:keyed-name {
    @text label { text: "beta"; normalize-whitespace: true; }
  }
}` },
  claimLaw("SL:keyed-all", "keyed", "in_order"),
];
const RULES: readonly Case[] = [...CLAIM_RULES.map(([r]) => r), ...SHOWS_RULES, ...FITS_RULES, UNCITED, ...COUNT_RULES, ...KEY_RULES];

const contract = `${dvlHeader("scope-line", "SL", "r1", "widths: 320 375 767 768 1280;")}

${RULES.map((r) => r.dvl).join("\n\n")}`;
const obligations = { schema_version: "1", ledger_ref: "scope-line", obligations: RULES.map((r) => ({ source_obligation_id: r.id, source_revision: "r1", complete_meaning: `${r.id} — a scope-line calibration control (ADR-0094:D29; fixture promise, not product acceptance)`, applicability: { surface: "line", consumer: CONSUMER, state: "default", where: "mobile", width: "by-width" }, verifier_kinds: ["measure"] })) };
const subjectOf = (semantic_id: string, locator: string, extra: Raw = {}) => ({ semantic_id, locator, expected_cardinality: { kind: "at-least-one" }, ...extra });
const binding = {
  schema_version: "1",
  binding_id: "scope-line-binding",
  contract_id: "scope-line",
  consumer_id: CONSUMER,
  subjects: [
    subjectOf("surface", "#surface"),
    ...PARTS.map((p) => subjectOf(p, `.${p}`)),
    ...REGIONS.filter((r) => r.id !== "open" && r.id !== "closed").map((r) => subjectOf(scopeId(r.id), `[data-scope="${r.id}"] .row`, r.id === "keyed" ? { key: { table: "messages", field: ["call_id"] } } : {})),
    subjectOf(scopeId("open"), '[data-scope="open"] .row[aria-expanded="false"]'),
    subjectOf(scopeId("closed"), '[data-scope="closed"] .row[aria-expanded="false"]'),
    // ADR-0094:D40 — the row found by the key the product renders, not by its (wrong) name.
    subjectOf(scopeId("keyed-k2"), '[data-scope="keyed"] [data-design-key="k2"]'),
  ],
  states: [{ state_id: "default", setup: [{ kind: "navigate", fixture_id: "page" }], readiness: READINESS, confirmation: { subject: "surface", count: 1 } }],
  actions: [],
  native_control_inventory: { scope_locator: "#surface" },
  observed_assets: [],
  fault_triggers: [],
};

// ---------------------------------------------------------------- the one run
type Spawn = { readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly summary: RunSummary };
let spawned: Spawn | undefined;
async function run(): Promise<Spawn> {
  if (spawned !== undefined) return spawned;
  const dir = tmp();
  const file = (n: string) => join(dir, `${n}.${n === "contract" ? "dvl" : "json"}`);
  writeFileSync(file("contract"), withBinding(contract, binding));
  writeFileSync(file("obligations"), JSON.stringify(obligations));
  writeFileSync(file("profile"), JSON.stringify(profileV1()));
  const server = Bun.serve({ port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
  try {
    const out = tmp();
    const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--url", `http://127.0.0.1:${server.port}/`, "--viewport", "375x812", "--state", "default", "--out", out, "--capture-budget-ms", String(CAPTURE_BUDGET_MS)]);
    let summary: RunSummary;
    try {
      summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
    } catch {
      throw new Error(`no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
    }
    return (spawned = { ...r, summary });
  } finally {
    server.stop(true);
  }
}
const rowOf = async (id: string) => {
  const s = await run();
  const row = s.summary.rows.find((r) => r.contract.source_obligation_id === id && r.applicability.viewport === ViewportClass.Mobile);
  if (row === undefined) throw new Error(`no ${id} row; rows: ${JSON.stringify(s.summary.rows.map((r) => [r.contract.source_obligation_id, r.status]))}\n${s.stderr.slice(0, 2000)}`);
  return row;
};
const verdictOf = async (id: string) => {
  const r = await rowOf(id);
  return { id, status: r.status, reason: r.unverified_reason };
};

describe("scope-line cli — the run terminates inside the per-capture budget (ADR-0092:D2 / ADR-0092:D6)", () => {
  test("exits 1 (violating rows fail), within budget, stamped collector 8, one row per rule", async () => {
    const s = await run();
    expect({ code: s.code, stderr: s.code === 1 ? "" : s.stderr.slice(0, 3000) }).toEqual({ code: 1, stderr: "" });
    expect(s.summary.budget).toEqual(expect.objectContaining({ capture_ms: CAPTURE_BUDGET_MS, ok: true }));
    expect(s.summary.collector_version).toBe("8");
    expect(new Set(s.summary.rows.map((r) => r.contract.source_obligation_id))).toEqual(new Set(RULES.map((r) => r.id)));
  }, E2E_MS);
});

describe("scope-line cli — each claim's faithful region passes and its violating region fails by name (ADR-0094:D30 / ADR-0094:D29)", () => {
  test("faithful: in order, on one line, starts at, even gaps, equal, nearer than and gives way each pass", async () => {
    for (const [r, want] of CLAIM_RULES) if (want === RowStatus.Pass) expect(await verdictOf(r.id)).toEqual({ id: r.id, status: RowStatus.Pass, reason: undefined });
  }, E2E_MS);

  test("violating: each fails, and its rationale names the claim", async () => {
    for (const [r, want] of CLAIM_RULES) {
      if (want !== RowStatus.Fail) continue;
      const row = await rowOf(r.id);
      expect({ id: r.id, status: row.status, names: row.rationale.includes(CLAIM_NAME[r.id]!) }).toEqual({ id: r.id, status: RowStatus.Fail, names: true });
    }
  }, E2E_MS);

  test("ADR-0094:D77: the uncited claim reads contract-invalid naming in_order, while the faithful rows beside it were judged", async () => {
    const row = await rowOf("SL:uncited");
    expect({ status: row.status, reason: row.unverified_reason, names: row.rationale.includes("in_order") }).toEqual({ status: RowStatus.Unverified, reason: UnverifiedReason.ContractInvalid, names: true });
    expect((await verdictOf("SL:in-order-ok")).status).toBe(RowStatus.Pass);
  }, E2E_MS);
});

describe("scope-line cli — \"shows\" on a real page (ADR-0094:D31)", () => {
  test("a part clipped by its row is not showing: in order fails, naming `tail`", async () => {
    const row = await rowOf("SL:shows-clipped");
    expect({ status: row.status, names: row.rationale.includes("tail") }).toEqual({ status: RowStatus.Fail, names: true });
  }, E2E_MS);

  test("a part under an opaque overlay and unclipped is showing: in order passes (occlusion is not read)", async () => {
    expect((await verdictOf("SL:shows-occluded")).status).toBe(RowStatus.Pass);
  }, E2E_MS);
});

describe("scope-line cli — \"hides only when it does not fit\" at every captured width (ADR-0094:D44)", () => {
  test("a growing flex part leaves no room when tail hides at 320: pass", async () => {
    expect((await verdictOf("SL:fits-flex"))).toEqual({ id: "SL:fits-flex", status: RowStatus.Pass, reason: undefined });
  }, E2E_MS);

  test("tail hidden at 375 (row 175, room 67) while the room holds it: fail, naming the claim", async () => {
    const row = await rowOf("SL:fits-eager");
    expect({ status: row.status, names: row.rationale.includes("hides_only_when_not_fit") }).toEqual({ status: RowStatus.Fail, names: true });
  }, E2E_MS);

  test("sub-pixel: room 47.6 against a need of 48 passes; room 48.4 fails", async () => {
    expect([(await verdictOf("SL:fits-sub-ok")).status, (await verdictOf("SL:fits-sub-bad")).status]).toEqual([RowStatus.Pass, RowStatus.Fail]);
  }, E2E_MS);
});

describe("scope-line cli — the condition that skipped its own violation (ADR-0094:D28 / ADR-0094:D76 / ADR-0094:D29)", () => {
  test("open at load: the collapsed-rows scope finds 2 where the rule says 3 — fail, naming both numbers", async () => {
    const row = await rowOf("SL:open-at-load");
    expect(row.status).toBe(RowStatus.Fail);
    expect(row.rationale).toMatch(/\b3\b/);
    expect(row.rationale).toMatch(/\b2\b/);
  }, E2E_MS);

  test("negative control: every row collapsed — the same scope finds 3 — pass", async () => {
    expect((await verdictOf("SL:all-closed")).status).toBe(RowStatus.Pass);
  }, E2E_MS);
});

describe("scope-line cli — a row found by its key (ADR-0094:D40)", () => {
  test("k2's wrong name fails only the rule about the name; the line rule on the same row passes", async () => {
    expect([(await verdictOf("SL:keyed-name")).status, (await verdictOf("SL:keyed-line")).status]).toEqual([RowStatus.Fail, RowStatus.Pass]);
  }, E2E_MS);

  test("plan-0650 KTD8: the keyed scope in a --url run (no fixture records) is reported as key:records-unavailable, a warning that leaves its line rule judged", async () => {
    const s = await run();
    const d = s.summary.run_diagnostics.filter((x) => x.code === "key:records-unavailable");
    expect(d.length).toBe(1);
    expect(d[0]!.message).toContain(scopeId("keyed"));
    // All three DOM keys exist even when their fixture table is unavailable.
    expect(s.summary.run_diagnostics.filter(x => x.code === "key:missing-attribute")).toEqual([]);
    expect((await verdictOf("SL:keyed-all")).status).toBe(RowStatus.Pass);
  }, E2E_MS);
});
