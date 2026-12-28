import { withBinding } from "../core/test-binding";
// proves ADR-0094:D52 (for each key and measurement of ADR-0094:D46–D51, a control observed in a real browser through
//        the CLI on calibration HTML, with a faithful and a violating page; a max-height of calc(infinity * 1px) and a
//        color-mix() foreground or backdrop are capability-unsupported; a zero-size box is capability-unsupported for
//        contrast while its boxes measure zero; a pair above its floor passes, one below fails, a translucent foreground
//        is composited first; over a gradient, an image, a translucent stack that reaches no opaque layer, under an
//        opacity ancestor, and with a positioned sibling painted behind its center, a contrast row is unverified, never
//        a number) / ADR-0094:D29 (this leaf's part: a faithful and a violating control per new key) / ADR-0094:D41
//        ADR-0094:G1 / ADR-0094:D7 (one real browser session per run) / ADR-0094:D45 (the summary is collector 4 with the
//        unchanged capability list) / ADR-0092:D1 (the summary is the only evidence, written to tmpdir) / ADR-0092:D2
//        (each capture stays inside the per-capture budget) / plan-0648 U8 / KTD12
// Two runs of the real CLI `main` (in process, src/cli/test-cli.ts), one per control page (`--fixture`), each shared lazily by the tests
// that read it, at one viewport and one state. Inputs come from test-support's style-measurements builders: one
// obligation per rule, so each row is one rule's verdict. What each page must render is fixed in test-support's NOTE.
// Plausible violators: any of plan-0648 U3–U7's, reached through the real page — a collector whose new records never
// reach the snapshot (the faithful rows would be subject-missing); the computed user-select keyword taken as the value
// in use (the faithful gutter row would fail); a contrast read over a gradient as the gradient's base color (the
// violating row would pass or fail instead of staying unverified); an alpha-ignoring foreground (the violating
// translucent row would pass at 21); a re-normalized existing key (the module-script and outcome CLI suites would move).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPTURE_BUDGET_MS } from "../../workflow/budgets";
import { UnverifiedReason } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import { decodeRunSummary } from "../core/schema/run-summary-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import {
  ENVELOPE_V1,
  profileV1,
  STYLE_MEASUREMENT_FIXTURES as FIXTURES,
  STYLE_MEASUREMENT_KEY_RULES,
  STYLE_MEASUREMENT_RANGE_RULES,
  STYLE_MEASUREMENT_REFUSAL_RULES,
  STYLE_MEASUREMENT_STATE,
  STYLE_MEASUREMENT_ZERO_BOX_RULE,
  STYLE_RECORD,
  styleMeasurementObligationId as obligationOf,
  styleMeasurementsBinding,
  STYLE_REV,
  styleMeasurementsObligations,
} from "../core/test-support";
import { bounded } from "../browser/test-deadlines";
import { cli, closeCliBrowser, dvlHeader } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const tmp = () => mkdtempSync(join(tmpdir(), "dv-style-measurements-cli-"));
const readJson = <T,>(p: string) => JSON.parse(readFileSync(p, "utf8")) as T;

const INPUTS = tmp();
const FILES = { contract: join(INPUTS, "contract.dvl"), obligations: join(INPUTS, "obligations.json"), profile: join(INPUTS, "profile.json") };
const ALL_RULES = [...STYLE_MEASUREMENT_KEY_RULES, ...STYLE_MEASUREMENT_RANGE_RULES, ...STYLE_MEASUREMENT_REFUSAL_RULES, STYLE_MEASUREMENT_ZERO_BOX_RULE];
const contract = `${dvlHeader("style-measurements", "STYLE", STYLE_REV)}
@state ${STYLE_MEASUREMENT_STATE} {
  fixture: ${FIXTURES.faithful};
  viewport: mobile;
  verify: measure;
${ALL_RULES.map(({ rule_id, dvl }) => `  @rule ${rule_id} ${obligationOf(rule_id)} { ${dvl} }`).join("\n")}
}`;
writeFileSync(FILES.contract, withBinding(contract, styleMeasurementsBinding()));
writeFileSync(FILES.obligations, JSON.stringify(styleMeasurementsObligations(), null, 2));
writeFileSync(FILES.profile, JSON.stringify(profileV1(), null, 2));

/** One run of one control page, under the per-capture budget production passes (ADR-0092:D2, plan-0648 KTD4). */
function run(fixtureId: string, out: string) {
  return cli(["run", "--contract", FILES.contract, "--profile", FILES.profile, "--obligations", FILES.obligations, "--fixture", fixtureId, "--viewport", "375x812", "--state", STYLE_MEASUREMENT_STATE, "--out", out, "--capture-budget-ms", String(CAPTURE_BUDGET_MS)]);
}
const SUMMARY = "design-verify.json";
// NOTE each page's run is made once, on first use, and shared by the tests that read it (bun's beforeAll takes
// no timeout; each reading test carries the CLI budget instead).
const runs = new Map<string, { out: string; code: number | null; stderr: string }>();
const runOf = async (fixtureId: string) => {
  let r = runs.get(fixtureId);
  if (r === undefined) {
    const out = tmp();
    const res = await run(fixtureId, out);
    r = { out, code: res.code, stderr: res.stderr };
    runs.set(fixtureId, r);
  }
  return r;
};
const summaryOf = async (fixtureId: string) => readJson<RunSummary>(join((await runOf(fixtureId)).out, SUMMARY));
const rowOf = async (fixtureId: string, rule_id: string) => {
  const row = (await summaryOf(fixtureId)).rows.find((r) => r.contract.source_obligation_id === obligationOf(rule_id));
  if (row === undefined) throw new Error(`no row for ${rule_id} in the ${fixtureId} run`);
  return row;
};
const verdictOf = async (fixtureId: string, rule_id: string) => {
  const row = await rowOf(fixtureId, rule_id);
  return { rule_id, status: row.status, reason: row.unverified_reason, rationale: row.rationale, observed: JSON.stringify(row.evidence.observed ?? null) };
};
/** Every BLOCKED or harness-failure exit, and 6 (a budget exceeded); a run that terminates its rows exits 0 or 1. */
const NOT_TERMINATED = [2, 3, 5, 6];
const CLI_MS = 120000;

describe("style-measurements cli — each run terminates inside the per-capture budget (ADR-0092:D1 / ADR-0092:D2 / ADR-0094:D45)", () => {
  for (const fixtureId of Object.values(FIXTURES)) {
    test(`${fixtureId}: exits 0 or 1 under --capture-budget-ms ${CAPTURE_BUDGET_MS}; its summary, in tmpdir, decodes stamped collector 8 with the unchanged capability list and one row per rule`, async () => {
      const r = await runOf(fixtureId);
      expect({ code: r.code, blocked: NOT_TERMINATED.includes(r.code ?? -1), stderr: NOT_TERMINATED.includes(r.code ?? -1) ? r.stderr.slice(0, 2000) : "" }).toEqual({ code: r.code, blocked: false, stderr: "" });
      expect(r.out.startsWith(tmpdir())).toBe(true);
      expect(decodeRunSummary(readJson<unknown>(join(r.out, SUMMARY))).ok).toBe(true);
      const summary = await summaryOf(fixtureId);
      expect(summary.budget).toEqual(expect.objectContaining({ capture_ms: CAPTURE_BUDGET_MS, ok: true }));
      expect(summary.collector_version).toBe("8");
      expect(summary.capability_envelope).toEqual(ENVELOPE_V1);
      expect(summary.rows.length).toBe(ALL_RULES.length);
    }, CLI_MS);
  }
});

describe("style-measurements cli — the faithful page passes every new key, measurement and refusal twin (ADR-0094:D52 faithful controls)", () => {
  test("every new computed-style key's row passes on its faithful value (ADR-0094:D46 / ADR-0094:D47) — the gutter's auto under none included (ADR-0094:G9)", async () => {
    for (const r of STYLE_MEASUREMENT_KEY_RULES) expect(await verdictOf(FIXTURES.faithful, r.rule_id)).toMatchObject({ rule_id: r.rule_id, status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("every new measurement's row passes: no vertical excess, the 200×40 content and 220×60 padding boxes, the dark pair and the 0.87-alpha ink on white (ADR-0094:D48 / ADR-0094:D49 / ADR-0094:D50)", async () => {
    for (const r of STYLE_MEASUREMENT_RANGE_RULES) expect(await verdictOf(FIXTURES.faithful, r.rule_id)).toMatchObject({ rule_id: r.rule_id, status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);

  test("each refusal shape's faithful twin, over a solid surface, passes its contrast floor, and the sized zero-size twin passes its box rule (ADR-0094:D51)", async () => {
    for (const r of [...STYLE_MEASUREMENT_REFUSAL_RULES, STYLE_MEASUREMENT_ZERO_BOX_RULE]) expect(await verdictOf(FIXTURES.faithful, r.rule_id)).toMatchObject({ rule_id: r.rule_id, status: RowStatus.Pass, reason: undefined });
  }, CLI_MS);
});

describe("style-measurements cli — the violating page fails each value and leaves each refusal unverified for its reason (ADR-0094:D52 violating controls)", () => {
  test("each new key's row fails on its violating value; `none` fails the cap and is reported as none, and the case-changed animation name fails (ADR-0094:D46 / ADR-0094:D47)", async () => {
    for (const r of STYLE_MEASUREMENT_KEY_RULES.filter((k) => k.rule_id !== "sm-max-height-infinite")) {
      expect(await verdictOf(FIXTURES.violating, r.rule_id)).toMatchObject({ rule_id: r.rule_id, status: RowStatus.Fail });
    }
    expect((await verdictOf(FIXTURES.violating, "sm-max-height")).observed).toContain('"none"');
    expect((await verdictOf(FIXTURES.violating, "sm-animation-name")).observed).toContain("Pulse");
    expect((await verdictOf(FIXTURES.violating, "sm-user-select")).observed).toContain('"text"');
  }, CLI_MS);

  test("ADR-0094:D52: the calc(infinity * 1px) cap is unverified: capability-unsupported, quoting Chromium's clamped value — never a number", async () => {
    const v = await verdictOf(FIXTURES.violating, "sm-max-height-infinite");
    expect({ status: v.status, reason: v.reason }).toEqual({ status: RowStatus.Unverified, reason: UnverifiedReason.CapabilityUnsupported });
    expect(v.rationale).toContain("3.35544e+07px");
  }, CLI_MS);

  test("each new measurement's row fails on its violating value — the translucent foreground composited before the ratio (an alpha-ignoring read would pass at 21)", async () => {
    for (const r of STYLE_MEASUREMENT_RANGE_RULES) expect(await verdictOf(FIXTURES.violating, r.rule_id)).toMatchObject({ rule_id: r.rule_id, status: RowStatus.Fail });
  }, CLI_MS);

  test("each refusal shape's contrast row is unverified: capability-unsupported naming its recorded reason, and carries no ratio", async () => {
    const C = STYLE_RECORD.contrastRefusal;
    const named: [string, string][] = [
      ["sm-over-gradient", C.backgroundImage],
      ["sm-over-image", C.backgroundImage],
      ["sm-translucent-stack", C.noOpaqueLayer],
      ["sm-opacity-ancestor", C.compositing],
      ["sm-positioned-sibling", C.foreignPainter],
      ["sm-zero-size-contrast", C.notPainted],
      ["sm-color-mix-foreground", "color(srgb"],
      ["sm-color-mix-backdrop", "color(srgb"],
    ];
    expect(named.map(([id]) => id).sort()).toEqual(STYLE_MEASUREMENT_REFUSAL_RULES.map((r) => r.rule_id).sort());
    for (const [rule_id, name] of named) {
      const v = await verdictOf(FIXTURES.violating, rule_id);
      expect({ rule_id, status: v.status, reason: v.reason, names: v.rationale.includes(name), ratio: /"contrast_ratio":\s*-?\d/.test(v.observed) }).toEqual({ rule_id, status: RowStatus.Unverified, reason: UnverifiedReason.CapabilityUnsupported, names: true, ratio: false });
    }
  }, CLI_MS);

  test("ADR-0094:D52: the zero-size subject's box rule fails on its zero measurement — zero is a measurement, not unverified", async () => {
    const v = await verdictOf(FIXTURES.violating, STYLE_MEASUREMENT_ZERO_BOX_RULE.rule_id);
    expect(v.status).toBe(RowStatus.Fail);
    expect(v.observed).toMatch(/"content_box\.width":\s*0\b/);
  }, CLI_MS);
});

describe("style-measurements cli — faithful against violating (ADR-0094:D29 / ADR-0094:D52 negative control)", () => {
  test("every row the violating run fails or leaves unverified passes on the faithful run, and none passes on both", async () => {
    for (const r of ALL_RULES) {
      expect({ rule_id: r.rule_id, faithful: (await rowOf(FIXTURES.faithful, r.rule_id)).status, violating_passes: (await rowOf(FIXTURES.violating, r.rule_id)).status === RowStatus.Pass }).toEqual({ rule_id: r.rule_id, faithful: RowStatus.Pass, violating_passes: false });
    }
  }, CLI_MS);
});
