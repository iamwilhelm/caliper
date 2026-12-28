import { withBinding } from "../core/test-binding";
// proves ADR-0094:D29 + ADR-0094:D87 (per text form, a faithful and a violating control on a real page through the CLI,
//        and the closed outline's 2026-11-25 false pass: text added inside a region outside every listed part fails,
//        naming the text, while the correct page passes) / ADR-0094:D84 (the closed outline: element parts and a text
//        piece, region text read as rendered) / ADR-0094:D85 (region equality fails naming both texts) / ADR-0094:D86 +
//        ADR-0094:D89 (the accessibility outline fails naming its first unmatched node; a subject with no element is
//        unverified: subject-missing, never a pass) / ADR-0094:D93 (a `{ fixture }` value read from the calibration
//        registry's one-row table passes where the page shows it and fails where it differs; a change applies first) /
//        ADR-0094:D97 (the three product gradients read through Chromium's real serialization; the audit's sized
//        substitute is unverified: capability-unsupported naming mask-size, while the same gradient at its initial
//        geometry passes) / ADR-0094:D100 (each rule states the scroll position with the fade, so a scroller at the
//        wrong position fails naming scroll_position_x, at each of the three positions) / ADR-0094:D98 (a marked
//        element that does not overflow fails the measured overflow rule: the mark is not counted as overflow) /
//        ADR-0094:D95 (a text test on a subject a rule declares absent does not load: exit 2, naming the subject; the
//        same test on a present subject loads) / ADR-0094:D99 (a subject locator naming `data-design-overflow` does not
//        load, naming the subject; the locator without it, and one with `data-design-subject` alone, load) /
//        ADR-0094:D88 (the summary is collector 8 with the capability list unchanged) / ADR-0092:D2 (one browser
//        session and one page load per run, each capture within the per-capture budget) / ADR-0092:D6 (the run's cost
//        is recorded: one capture, its files and bytes) · plan-0652 U11 / KTD13
// One run of the real CLI `main` (in process, src/cli/test-cli.ts) per control page (`--fixture`), each shared lazily by the tests that
// read it, at 375×812 and one state; three more runs for the binding check (two refused before any browser, one
// loading). Every rule is its own obligation (`CRPS-0652:<RULE-ID>`), so each row is one rule's verdict and a broken run
// fails the faithful rows' `pass` assertions.
// Plausible violators: any of plan-0652 U4–U9's, reached through the real collector — an outline that checks only that
// each part matches (the added "Draft" passes: the 2026-11-25 false pass); region text read from textContent; an
// accessibility outline matched on roles only (the unpressed Bold passes); a missing aria subject read as an empty,
// passing outline; `{ fixture }` tables never handed to a `--fixture` run (both rows subject-missing); a fade read with
// no position (the scrolled-to-mid start scroller passes); geometry ignored (the 1px-wide mask passes); the mark counted
// as overflow; a binding check that reads only present subjects, or that misses a pseudo-class's text test; one that
// refuses every `data-design-*` attribute (the `data-design-subject` run would not load).
//
// NOTE test_writer (SIS-1819) — the two control pages, `text-forms-faithful` and `text-forms-violating`, are the
// implementer's to build in a new `fixtures/text-forms.ts` (so no pinned fixture's bytes move), registered in
// `fixtures/index.ts`'s CHALLENGES. Both pages carry the same hooks, each `data-subject="<id>"` exactly once (except
// that `tf-menu` appears on neither page), and differ ONLY where the table says. Page rules the controls rely on:
// `<body style="margin:0">`, `font: 14px/20px sans-serif`; no network reference; no @keyframes; the toolbar (native
// buttons) sits BEFORE `<main id="surface">`, outside the native-control inventory's scope; everything else is inside
// `#surface`. Every scroller below is `width:200px; height:40px; overflow-x:auto; overflow-y:hidden;
// scrollbar-width:none; white-space:nowrap` holding one `<div style="width:600px;height:40px"></div>` (an overflow
// excess of 400), and its scrollLeft is set by one inline `<script>` at the end of `<body>` (synchronously, at load):
// "start" = 0 (leave it), "mid" = 200, "end" = 9999 (clamps to 400). The gradients are the product's
// (the product package's `frontend/main.css:738-748`):
//   START = linear-gradient(to right, black calc(100% - 28px), transparent)
//   MID   = linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent)
//   END   = linear-gradient(to right, transparent, black 28px)
//
//   subject            faithful page                                         violating page
//   tf-toolbar         <div role="toolbar" aria-label="Formatting">            the same, but Bold has no aria-pressed
//                      <button aria-pressed="true">Bold</button>
//                      <button>Italic</button></div>
//   tf-card            <div><span data-subject="tf-card-title">Quarterly       the same, plus ` <em>Draft</em>` after the
//                      plan</span> <span data-subject="tf-card-count">3        count span, inside the div (the
//                      items</span></div>                                      2026-11-25 false pass)
//   tf-eq-first/second <p><span …tf-eq-first>Saved</span> <span               identical
//                      …tf-eq-second>2 minutes ago</span></p>
//   tf-echo            <h2>Saved 2 minutes ago</h2>                            <h2>Saved 3 minutes ago</h2>
//   tf-doc-title       <h3>Release notes</h3>                                  <h3>Release memo</h3>
//   tf-doc-file        <code>release_notes.md</code>                           <code>release_notes.txt</code>
//   tf-banner          <p>Saved</p>                                            identical
//   tf-hooked          <div data-design-subject="tf-hooked">hooked</div>       identical (this hook is
//                      (NO data-subject; found by its data-design-subject)     `data-design-subject`, not `data-subject`)
//   tf-fade-start      scroller, START, at start                               START, scrolled to mid
//   tf-fade-mid        scroller, MID, at mid                                   MID, scrolled to end
//   tf-fade-end        scroller, END, at end                                   END, scrolled to mid
//   tf-fade-wrong      scroller, START, at start                               linear-gradient(to right, transparent,
//                                                                              black 16px) (left side, 16px), at start
//   tf-fade-sized      scroller, START, at start                               START plus `mask-size:1px 100%;
//                                                                              mask-repeat:no-repeat`, at start
//   tf-marked          scroller (overflows by 400), at start, with             the same element and attribute, but its
//                      data-design-overflow="true"                             child is 100px wide (it does not overflow)
//
// The calibration registry's records (`fixtures/index.ts` TABLES, ADR-0094:D81 / D93): BOTH ids map to the same one
// table, `tf_documents: [{ title: "Release notes", path: "docs/release_notes.md" }]` (one row).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPTURE_BUDGET_MS } from "../../workflow/budgets";
import { fixture, fixtureIds, fixtureTables } from "../../fixtures/index";
import { bounded } from "../browser/test-deadlines";
import { DiagnosticSeverity, UnverifiedReason, ViewportClass } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import { decodeRunSummary } from "../core/schema/run-summary-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import { ENVELOPE_V1, profileV1 } from "../core/test-support";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const SUMMARY = "design-verify.json";
const CLI_MS = 180_000;
const tmp = () => mkdtempSync(join(tmpdir(), "dv-text-forms-cli-"));

// ---------------------------------------------------------------- inputs
type Raw = Record<string, unknown>;
const TEXT_FORMS_FIXTURES = { faithful: "text-forms-faithful", violating: "text-forms-violating" } as const;
const CONSUMER = "text-forms";
const STATE = "default";
const REV = "CRPS-0652 plan-0652 (ADR-0094 PA-24–PA-32)";
const one = { kind: "one" };
const atLeastOne = { kind: "at-least-one" };
const READINESS = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 };
/** Each rule is its own clause, so each row is one rule's verdict. */
const textFormObligationId = (rule_id: string) => `CRPS-0652:${rule_id.toUpperCase()}`;
const TABLE = "tf_documents";
const TEXT_FORMS_TABLES = { [TABLE]: [{ title: "Release notes", path: "docs/release_notes.md" }] } as const;

type Spec = { readonly id: string; readonly dvl: string; readonly reading?: string | undefined };
function check(id: string, capability: string, body: string, reading?: string): Spec {
  return { id, reading, dvl: `@state ${STATE} {
  fixture: ${TEXT_FORMS_FIXTURES.faithful};
  where: mobile;
  @rule ${id} ${textFormObligationId(id)} [measure ${capability}] {
    ${body}
  }
}` };
}
/** One computed-style check states the position and the fade it implies together (ADR-0094:D100). */
const fade = (id: string, position: string, edges: string) => check(id, "layout-box", `@appearance ${id} {
    scroll-position-x: ${position};
    mask-fade-edges: ${edges};
    mask-fade: 28px;
  }`);
const overflow = (id: string, subject: string): Spec => ({ id, dvl: `@state ${STATE} {
  @rule ${id} ${id.toUpperCase()} [mobile] { ${subject} { overflow-x: > 0px; } }
}` });

const RULES = {
  outline: check("tf-outline", "visible-text", `@outline {
    of: tf-card;
    exact: tf-card-title "Quarterly plan";
    some-text: tf-card-count;
  }`, 'The card reads the plan title "Quarterly plan", then its item count, and nothing else.'),
  equality: check("tf-equality", "visible-text", "@region { of: tf-echo; is: tf-eq-first, tf-eq-second; }"),
  aria: check("tf-aria", "visible-text", `@accessibility {
    of: tf-toolbar;
    match: subset;
    toolbar {
      name: exact "Formatting";
      button { name: exact "Bold"; pressed: true; }
      button: exact "Italic";
    }
  }`, 'The "Formatting" toolbar holds a pressed "Bold" button, then an "Italic" button.'),
  ariaMissing: check("tf-aria-missing", "visible-text",
    '@accessibility { of: tf-menu; menu: exact "Insert"; }', 'The "Insert" menu opens beside the toolbar.'),
  fixture: check("tf-fixture", "visible-text", `@outline { of: tf-doc-title; exact: fixture ${TABLE}.title; }`),
  fixtureChange: check("tf-fixture-change", "visible-text",
    `@outline { of: tf-doc-file; exact: fixture ${TABLE}.path last-segment; }`),
  fadeStart: fade("tf-fade-start", "start", "right"),
  fadeMid: fade("tf-fade-mid", "mid", "both"),
  fadeEnd: fade("tf-fade-end", "end", "left"),
  fadeWrong: fade("tf-fade-wrong", "start", "right"),
  fadeSized: fade("tf-fade-sized", "start", "right"),
  marked: overflow("tf-marked-overflow", "tf-marked"),
} satisfies Record<string, Spec>;
const ALL: readonly Spec[] = Object.values(RULES);
const contract = (specs: readonly Spec[]) => dvlHeader("text-forms", "CRPS-0652", REV) + specs.map((s) => s.dvl).join("\n\n");
const obligations = (specs: readonly Spec[]): Raw => ({
  schema_version: "1",
  ledger_ref: "sample-text",
  obligations: specs.map((s) => ({
    source_obligation_id: textFormObligationId(s.id),
    source_revision: REV,
    complete_meaning: `${textFormObligationId(s.id)} — ${s.id} on the text-forms control pages (ADR-0094:D29 control; fixture promise, not product acceptance)`,
    ...(s.reading === undefined ? {} : { reading: s.reading }),
    applicability: { surface: CONSUMER, consumer: CONSUMER, state: STATE, where: "mobile" },
    verifier_kinds: ["measure"],
  })),
});
const hook = (id: string) => `[data-subject="${id}"]`;
const SUBJECTS = ["tf-toolbar", "tf-card", "tf-card-title", "tf-card-count", "tf-eq-first", "tf-eq-second", "tf-echo", "tf-doc-title", "tf-doc-file", "tf-banner", "tf-fade-start", "tf-fade-mid", "tf-fade-end", "tf-fade-wrong", "tf-fade-sized", "tf-marked"] as const;
const subjectOf = (semantic_id: string, locator: string, expected_cardinality: Raw = one) => ({ semantic_id, locator, expected_cardinality });
const binding = (extra: readonly Raw[] = []): Raw => ({
  schema_version: "1",
  binding_id: "text-forms-binding",
  contract_id: "text-forms",
  consumer_id: CONSUMER,
  // NOTE no locator below names `data-design-overflow` (ADR-0094:D99): `tf-marked` is found by its subject hook.
  subjects: [...SUBJECTS.map((id) => subjectOf(id, hook(id))), subjectOf("tf-menu", hook("tf-menu"), atLeastOne), ...extra],
  states: [{ state_id: STATE, setup: [{ kind: "navigate", fixture_id: TEXT_FORMS_FIXTURES.faithful }], readiness: READINESS, confirmation: { subject: "tf-card", count: 1 } }],
  actions: [],
  native_control_inventory: { scope_locator: "#surface" },
  observed_assets: [],
  fault_triggers: [],
});

// ---------------------------------------------------------------- spawns
type Spawn = { readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly out: string; readonly summary: RunSummary };
async function spawn(name: string, inputs: { readonly contract: string; readonly binding: Raw; readonly obligations: Raw }, fixtureId: string): Promise<Spawn> {
  const dir = tmp();
  const file = (n: string) => join(dir, `${name}-${n}.${n === "contract" ? "dvl" : "json"}`);
  writeFileSync(file("contract"), withBinding(inputs.contract, inputs.binding));
  writeFileSync(file("obligations"), JSON.stringify(inputs.obligations, null, 2));
  writeFileSync(file("profile"), JSON.stringify(profileV1(), null, 2));
  const out = tmp();
  const r = await cli(["run", "--contract", file("contract"), "--profile", file("profile"), "--obligations", file("obligations"), "--fixture", fixtureId, "--viewport", "375x812", "--state", STATE, "--out", out, "--capture-budget-ms", String(CAPTURE_BUDGET_MS)]);
  let summary: RunSummary;
  try {
    summary = JSON.parse(readFileSync(join(out, SUMMARY), "utf8")) as RunSummary;
  } catch {
    throw new Error(`${name}: no summary (exit ${r.code}): ${r.stderr.slice(0, 3000)}`);
  }
  return { ...r, out, summary };
}
/** Run once, on first use, and shared by the tests that read it (bun's beforeAll takes no timeout). */
const lazily = (f: () => Promise<Spawn>) => {
  let s: Promise<Spawn> | undefined;
  return () => (s ??= f());
};
const MAIN_INPUTS = { contract: contract(ALL), binding: binding(), obligations: obligations(ALL) };
const runs = { faithful: lazily(() => spawn("faithful", MAIN_INPUTS, TEXT_FORMS_FIXTURES.faithful)), violating: lazily(() => spawn("violating", MAIN_INPUTS, TEXT_FORMS_FIXTURES.violating)) };
type Side = keyof typeof runs;
const rowOf = async (side: Side, spec: Spec) => {
  const s = await runs[side]();
  const id = textFormObligationId(spec.id);
  const row = s.summary.rows.find((r) => r.contract.source_obligation_id === id && r.applicability.viewport === ViewportClass.Mobile);
  if (row === undefined) throw new Error(`no ${id} row in the ${side} run (exit ${s.code}); rows: ${JSON.stringify(s.summary.rows.map((r) => [r.contract.source_obligation_id, r.status]))}; diagnostics: ${JSON.stringify(s.summary.run_diagnostics).slice(0, 2000)}\n${s.stderr.slice(0, 2000)}`);
  return row;
};
const verdictOf = async (side: Side, spec: Spec) => {
  const row = await rowOf(side, spec);
  return { id: spec.id, status: row.status, reason: row.unverified_reason };
};
/** What a failing row says: its rationale and its observed evidence, as one string. */
const sayingOf = async (side: Side, spec: Spec) => {
  const row = await rowOf(side, spec);
  return `${row.rationale} ${JSON.stringify(row.evidence.observed ?? null)}`;
};
/** Every BLOCKED or harness-failure exit, and 6 (a budget exceeded); a run that terminates its rows exits 0 or 1. */
const NOT_TERMINATED = [2, 3, 5, 6];

describe("text-forms fixtures — registered, hooked as the NOTE table says, with the one-row table (plan-0652 KTD13 / ADR-0094:D93)", () => {
  test("both control ids are registered, and each carries every hook exactly once (tf-hooked by data-design-subject; tf-menu on neither)", async () => {
    expect(fixtureIds).toEqual(expect.arrayContaining(Object.values(TEXT_FORMS_FIXTURES)));
    for (const id of Object.values(TEXT_FORMS_FIXTURES)) {
      const html = fixture(id);
      for (const s of SUBJECTS) expect({ id, s, n: html.split(`data-subject="${s}"`).length - 1 }).toEqual({ id, s, n: 1 });
      expect({ id, hooked: html.split('data-design-subject="tf-hooked"').length - 1, menu: html.includes('data-subject="tf-menu"') }).toEqual({ id, hooked: 1, menu: false });
    }
  });

  test("the marked element carries data-design-overflow=\"true\" on both pages (only the overflow differs)", async () => {
    for (const id of Object.values(TEXT_FORMS_FIXTURES)) expect({ id, marked: /data-subject="tf-marked"[^>]*data-design-overflow="true"|data-design-overflow="true"[^>]*data-subject="tf-marked"/.test(fixture(id)) }).toEqual({ id, marked: true });
  });

  test("ADR-0094:D93: the calibration registry gives both ids the one-row tf_documents table", async () => {
    for (const id of Object.values(TEXT_FORMS_FIXTURES)) expect({ id, tables: fixtureTables(id) }).toEqual({ id, tables: TEXT_FORMS_TABLES });
  });
});

describe("text-forms cli — each run terminates inside the per-capture budget, in one session (ADR-0092:D2 / ADR-0092:D6 / ADR-0094:D88)", () => {
  for (const side of ["faithful", "violating"] as const) {
    test(`${side}: exits 0 or 1 under --capture-budget-ms ${CAPTURE_BUDGET_MS}, one capture and one page load, stamped collector 8 with the unchanged capability list, one row per rule`, async () => {
      const r = await runs[side]();
      expect({ code: r.code, blocked: NOT_TERMINATED.includes(r.code ?? -1), stderr: NOT_TERMINATED.includes(r.code ?? -1) ? r.stderr.slice(0, 2000) : "" }).toEqual({ code: r.code, blocked: false, stderr: "" });
      expect(r.out.startsWith(tmpdir())).toBe(true);
      expect(decodeRunSummary(JSON.parse(readFileSync(join(r.out, SUMMARY), "utf8"))).ok).toBe(true);
      expect(r.summary.budget).toEqual(expect.objectContaining({ capture_ms: CAPTURE_BUDGET_MS, ok: true }));
      expect(r.summary.costs).toEqual(expect.objectContaining({ captures: 1, page_loads: { state_matrix: 1, transition_resets: 0, step_resets: 0 } }));
      expect(r.summary.costs.files).toBeGreaterThan(0);
      expect(r.summary.costs.bytes).toBeGreaterThan(0);
      expect(r.summary.collector_version).toBe("8");
      expect(r.summary.capability_envelope).toEqual(ENVELOPE_V1);
      expect(new Set(r.summary.rows.map((x) => x.contract.source_obligation_id))).toEqual(new Set(ALL.map((s) => textFormObligationId(s.id))));
    }, CLI_MS);
  }
});

describe("text-forms cli — the closed outline (ADR-0094:D84 / ADR-0094:D87 / ADR-0094:D29)", () => {
  test("faithful: the card's title and count are the region's whole text, in order — pass", async () => {
    expect(await verdictOf("faithful", RULES.outline)).toEqual({ id: "tf-outline", status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("ADR-0094:D87's 2026-11-25 false pass: \"Draft\" added inside the card, outside every listed part, fails the outline, naming the text", async () => {
    expect((await verdictOf("violating", RULES.outline)).status).toBe(RowStatus.Fail);
    expect(await sayingOf("violating", RULES.outline)).toContain("Draft");
  }, CLI_MS);
});

describe("text-forms cli — region equality (ADR-0094:D85 / ADR-0094:D29)", () => {
  test("faithful: the heading reads the two regions' texts in order — pass", async () => {
    expect(await verdictOf("faithful", RULES.equality)).toEqual({ id: "tf-equality", status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("violating: the heading reads \"3 minutes\" where the regions read \"2 minutes\" — fail, naming both texts", async () => {
    expect((await verdictOf("violating", RULES.equality)).status).toBe(RowStatus.Fail);
    const said = await sayingOf("violating", RULES.equality);
    expect({ of: said.includes("Saved 3 minutes ago"), is: said.includes("2 minutes ago") && said.includes("Saved") }).toEqual({ of: true, is: true });
  }, CLI_MS);
});

describe("text-forms cli — the accessibility outline, read from Chromium's ariaSnapshot (ADR-0094:D86 / ADR-0094:D88 / ADR-0094:D89 / ADR-0094:D29)", () => {
  test("faithful: the Formatting toolbar holds a pressed Bold, then Italic — pass", async () => {
    expect(await verdictOf("faithful", RULES.aria)).toEqual({ id: "tf-aria", status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("violating: Bold is not pressed, so the listed toolbar node finds no match — fail, naming the first unmatched node", async () => {
    expect((await verdictOf("violating", RULES.aria)).status).toBe(RowStatus.Fail);
    expect(await sayingOf("violating", RULES.aria)).toContain("toolbar");
  }, CLI_MS);

  test("ADR-0094:D89: a subject with no element has no snapshot — unverified: subject-missing on both pages, never a pass", async () => {
    for (const side of ["faithful", "violating"] as const) expect({ side, ...(await verdictOf(side, RULES.ariaMissing)) }).toEqual({ side, id: "tf-aria-missing", status: RowStatus.Unverified, reason: UnverifiedReason.SubjectMissing });
  }, CLI_MS);
});

describe("text-forms cli — a value read from the fixture's one-row table (ADR-0094:D93 / ADR-0094:D94)", () => {
  test("faithful: the title shows the table's \"Release notes\", and the file shows the path's last segment — both pass", async () => {
    expect([(await verdictOf("faithful", RULES.fixture)), (await verdictOf("faithful", RULES.fixtureChange))]).toEqual([
      { id: "tf-fixture", status: RowStatus.Pass, reason: undefined },
      { id: "tf-fixture-change", status: RowStatus.Pass, reason: undefined },
    ]);
  }, CLI_MS);

  test("violating: \"Release memo\" and \"release_notes.txt\" differ from the table's values — both fail (not subject-missing: the table reached the run)", async () => {
    expect([(await verdictOf("violating", RULES.fixture)).status, (await verdictOf("violating", RULES.fixtureChange)).status]).toEqual([RowStatus.Fail, RowStatus.Fail]);
  }, CLI_MS);
});

describe("text-forms cli — the fade keys, each rule stating the position with the fade (ADR-0094:D97 / ADR-0094:D100 / ADR-0094:PA-30 / ADR-0094:PA-32)", () => {
  const POSITIONED = [RULES.fadeStart, RULES.fadeMid, RULES.fadeEnd];
  test("faithful: the three product gradients, through Chromium's real serialization, at initial geometry, read right/both/left at 28 at start/mid/end — each passes", async () => {
    for (const spec of [...POSITIONED, RULES.fadeWrong, RULES.fadeSized]) expect(await verdictOf("faithful", spec)).toEqual({ id: spec.id, status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("ADR-0094:D100: each scroller moved off its position (start→mid, mid→end, end→mid) with its gradient unchanged fails, naming scroll_position_x and the position it is at", async () => {
    const at: Readonly<Record<string, string>> = { "tf-fade-start": "mid", "tf-fade-mid": "end", "tf-fade-end": "mid" };
    for (const spec of POSITIONED) {
      const said = await sayingOf("violating", spec);
      expect({ id: spec.id, status: (await verdictOf("violating", spec)).status, names: said.includes("scroll_position_x"), at: new RegExp(`"scroll_position_x":\\s*"${at[spec.id]}"`).test(said) }).toEqual({ id: spec.id, status: RowStatus.Fail, names: true, at: true });
    }
  }, CLI_MS);

  test("ADR-0094:D97: a fade of the wrong side and length (left, 16px) at the right position fails, naming the fade", async () => {
    expect((await verdictOf("violating", RULES.fadeWrong)).status).toBe(RowStatus.Fail);
    const said = await sayingOf("violating", RULES.fadeWrong);
    expect({ edges: said.includes("mask_fade_edges"), left: /"mask_fade_edges":\s*"left"/.test(said), px: /"mask_fade_px":\s*16\b/.test(said) }).toEqual({ edges: true, left: true, px: true });
  }, CLI_MS);

  test("ADR-0094:D97 as amended (PA-30): the audit's substitute — the start gradient with mask-size 1px 100% and mask-repeat no-repeat — is unverified: capability-unsupported, quoting mask-size and its value", async () => {
    expect(await verdictOf("violating", RULES.fadeSized)).toEqual({ id: "tf-fade-sized", status: RowStatus.Unverified, reason: UnverifiedReason.CapabilityUnsupported });
    const said = await sayingOf("violating", RULES.fadeSized);
    expect({ property: said.includes("mask-size"), value: said.includes("1px 100%") }).toEqual({ property: true, value: true });
  }, CLI_MS);
});

describe("text-forms cli — a marked element that does not overflow (ADR-0094:D98)", () => {
  test("faithful: the marked scroller overflows by 400 — the measured rule passes", async () => {
    expect(await verdictOf("faithful", RULES.marked)).toEqual({ id: "tf-marked-overflow", status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("violating: the same mark on an element that fits fails the measured rule — the mark is not counted as overflow", async () => {
    expect((await verdictOf("violating", RULES.marked)).status).toBe(RowStatus.Fail);
  }, CLI_MS);
});

describe("text-forms cli — faithful against violating (ADR-0094:D29 negative control)", () => {
  test("every row the violating run fails or leaves unverified passes on the faithful run, except the missing aria subject, unverified on both; none passes on both", async () => {
    for (const spec of ALL) {
      if (spec === RULES.ariaMissing) continue;
      expect({ id: spec.id, faithful: (await rowOf("faithful", spec)).status, violating_passes: (await rowOf("violating", spec)).status === RowStatus.Pass }).toEqual({ id: spec.id, faithful: RowStatus.Pass, violating_passes: false });
    }
  }, CLI_MS);
});

// ---------------------------------------------------------------- the binding check (ADR-0094:D95 / ADR-0094:D99)
// NOTE each check runs one small contract against the faithful page. The refused runs must block at load (exit 2, zero
// rows), so they never reach a browser; the loading run must reach it and pass every row (exit 0). The refusals are
// contract-scoped (`RefusalScope.Contract`), one per offending subject, coded `binding:text-test-on-absent` and
// `binding:judgment-attribute` (the shared wire shapes); each must NAME its subject, and only it.
const countRule = (id: string, subject: string, cardinality: "one" | "absent") =>
  check(id, "presence", `@range ${cardinality} ${subject} { count: ${cardinality === "one" ? "1" : "<= 0"}; }`);
const SAVED_TEXT_TEST = `${hook("tf-banner")}:text-is("Saved")`;
const UNSAVED_TEXT_TEST = `${hook("tf-banner")}:text-is("Unsaved changes")`;
const MARKED_WITH_ATTRIBUTE = `${hook("tf-marked")}[data-design-overflow="true"]`;
const MARKED_PLAIN = hook("tf-marked");
const bindingCheck = (name: string, specs: readonly Spec[], subjects: readonly Raw[]) =>
  lazily(() => spawn(name, { contract: contract(specs), binding: { ...(binding() as Raw), subjects }, obligations: obligations(specs) }, TEXT_FORMS_FIXTURES.faithful));
const CARD = subjectOf("tf-card", hook("tf-card"));

/** An absent subject found by a text test, beside a present subject found by the same kind of test. */
const ABSENT_SPECS = [countRule("tf-bc-unsaved-absent", "tf-unsaved", "absent"), countRule("tf-bc-saved-present", "tf-saved", "one")];
const absentRun = bindingCheck("absent-text-test", ABSENT_SPECS, [CARD, subjectOf("tf-unsaved", UNSAVED_TEXT_TEST, atLeastOne), subjectOf("tf-saved", SAVED_TEXT_TEST)]);
/** A subject located through the judgment attribute, beside one found by the `data-design-subject` hook alone. */
const ATTRIBUTE_SPECS = [overflow("tf-bc-marked-judged", "tf-marked-judged"), countRule("tf-bc-hooked", "tf-hooked", "one")];
const attributeRun = bindingCheck("judgment-attribute", ATTRIBUTE_SPECS, [CARD, subjectOf("tf-marked-judged", MARKED_WITH_ATTRIBUTE), subjectOf("tf-hooked", '[data-design-subject="tf-hooked"]')]);
/** The loading control: the same text test on a present subject, the attribute removed, the subject hook alone. */
const LOADING_SPECS = [countRule("tf-bc-saved-present", "tf-saved", "one"), overflow("tf-bc-marked-plain", "tf-marked-plain"), countRule("tf-bc-hooked", "tf-hooked", "one")];
const loadingRun = lazily(() => spawn("binding-loads", { contract: contract(LOADING_SPECS), binding: { ...(binding() as Raw), subjects: [CARD, subjectOf("tf-saved", SAVED_TEXT_TEST), subjectOf("tf-marked-plain", MARKED_PLAIN), subjectOf("tf-hooked", '[data-design-subject="tf-hooked"]')] }, obligations: obligations(LOADING_SPECS) }, TEXT_FORMS_FIXTURES.faithful));

const blockingWith = (s: Spawn, code: string) => s.summary.run_diagnostics.filter((d) => d.severity === DiagnosticSeverity.Blocking && `${d.code} ${d.message}`.includes(code)).map((d) => `${d.code} ${d.message}`);

describe("text-forms cli — the binding check refuses at load (ADR-0094:D95 / ADR-0094:D99 / ADR-0094:D36)", () => {
  test("ADR-0094:D95: a `:text-is()` locator on a subject a rule declares absent blocks — exit 2, zero rows, one binding:text-test-on-absent naming tf-unsaved and not the present tf-saved", async () => {
    const r = await absentRun();
    const named = blockingWith(r, "binding:text-test-on-absent");
    expect({ code: r.code, rows: r.summary.rows.length, refusals: named.length, names: named.every((m) => m.includes("tf-unsaved")), other: named.some((m) => m.includes("tf-saved")) }).toEqual({ code: 2, rows: 0, refusals: 1, names: true, other: false });
  }, CLI_MS);

  test("ADR-0094:D99: a subject locator naming [data-design-overflow=\"true\"] blocks — exit 2, zero rows, one binding:judgment-attribute naming tf-marked-judged and the attribute, and not the data-design-subject one", async () => {
    const r = await attributeRun();
    const named = blockingWith(r, "binding:judgment-attribute");
    expect({ code: r.code, rows: r.summary.rows.length, refusals: named.length, names: named.every((m) => m.includes("tf-marked-judged") && m.includes("data-design-overflow")), other: named.some((m) => m.includes("tf-hooked")) }).toEqual({ code: 2, rows: 0, refusals: 1, names: true, other: false });
  }, CLI_MS);

  test("loading control (ADR-0094:D95 / ADR-0094:D99): the same text test on a present subject, the locator without the attribute, and data-design-subject alone load and pass — exit 0, no binding refusal", async () => {
    const r = await loadingRun();
    expect({ code: r.code, refusals: [...blockingWith(r, "binding:text-test-on-absent"), ...blockingWith(r, "binding:judgment-attribute")], stderr: r.code === 0 ? "" : r.stderr.slice(0, 2000) }).toEqual({ code: 0, refusals: [], stderr: "" });
    for (const spec of LOADING_SPECS) {
      const id = textFormObligationId(spec.id);
      expect({ id, status: r.summary.rows.find((x) => x.contract.source_obligation_id === id)?.status }).toEqual({ id, status: RowStatus.Pass });
    }
  }, CLI_MS);
});
