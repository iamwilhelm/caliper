import { readBindingFile, readExecutionFile } from "../../workflow/dvl-source";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bounded } from "../browser/test-deadlines";
import { cli, cliBrowserLaunches, closeCliBrowser } from "./test-cli";

const dir = mkdtempSync("/tmp/dvl-designer-");
afterAll(bounded(closeCliBrowser));
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const example = "documentation/examples/provider";
const provider = readFileSync(join(example, "design.dvl"), "utf8");

test("lint hands off a design without requiring DOM bindings or launching Chromium", async () => {
  const before = cliBrowserLaunches();
  writeFileSync(join(dir, "dialog.dvl"), provider);
  const result = await cli(["lint", "--contract", "dialog.dvl"], dir);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    subjects: ["add-button", "cancel-button"], states: ["provider-menu"], actions: ["choose-custom"], diagnostics: [],
  });
  expect(cliBrowserLaunches()).toBe(before);
});

test("lint collects actionable errors and cannot silently skip missing inputs", async () => {
  const path = join(dir, "invalid.dvl");
  writeFileSync(path, `@cite C11 { @state default {
    control { heigth: >= 44px; }
    label { colro: #334455; }
  } }`);
  const args = ["lint", "--contract", path];
  const result = await cli(args);
  expect(result.code).toBe(2);
  const { diagnostics } = JSON.parse(result.stdout);
  expect(diagnostics.map((d: {line: number}) => d.line)).toEqual([2, 3]);
  expect(diagnostics[0].suggestion).toContain("height");
  expect(diagnostics[1].suggestion).toContain("color");
  expect((await cli([...args, "--profile", join(dir, "missing.json")])).code).toBe(2);
  expect((await cli([...args, "--edits", "@inline"])).code).toBe(5);
  expect((await cli(["lint"])).code).toBe(5);
});

// The same designer file is linted before implementation, then linked to real controls.
test("the documented provider design detects an 18px jump after a click and a mixed border", async () => {
  const args = ["--contract", join(example, "contract.dvl"), "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", join(example, "obligations.json")];
  const check = await cli(["check", ...args]);
  expect(check.code, check.stderr).toBe(0);
  const page = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const broken = new URL(request.url).pathname === "/broken";
    return new Response(`<!doctype html>
      <style>
        #add { font-family: Arial, sans-serif; border: 1px solid; border-radius: 4px; }
        ${broken ? '#form[data-choice=custom] main { transform: translateY(-18px) } #add { border-right-style: dotted }' : ""}
      </style>
      <div id="form"><button id="custom" onclick="document.getElementById('form').dataset.choice='custom'">Custom</button>
      <main><button id="add">Add</button><button id="cancel">Cancel</button></main></div>`,
    { headers: { "content-type": "text/html" } });
  } });
  try {
    for (const variant of ["clean", "broken"]) {
      const out = join(dir, variant);
      const run = await cli(["run", ...args, "--url", String(new URL(variant, page.url)), "--out", out]);
      expect(run.code, run.stderr).toBe(variant === "clean" ? 0 : 1);
      const summary = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
      expect(summary.collection_failures).toEqual([]);
      expect(summary.rows.map((row: {status: string}) => row.status)).toEqual(
        variant === "clean" ? ["pass", "pass"] : ["fail", "fail"],
      );
      if (variant === "broken") {
        expect(JSON.stringify(summary.rows)).toContain('"delta":18');
        expect(JSON.stringify(summary.rows)).toContain("solid dotted");
      }
    }
  } finally {
    page.stop(true);
  }
}, 30000);

test("metadata readers reject a malformed imported design before returning the binding", () => {
  const root = join(dir, "contract.dvl");
  writeFileSync(root, readFileSync(join(example, "contract.dvl")));
  const module = join(dir, "design.dvl");
  writeFileSync(module, provider.replace("x: unchanged", "x unchanged"));
  for (const read of [readBindingFile, readExecutionFile]) expect(() => read(root)).toThrow("expected property: value");
  writeFileSync(module, provider);
  expect(readBindingFile(root).contract_id).toBe("provider");
  expect(readExecutionFile(root).binding.contract_id).toBe("provider");
});

test("scaffold emits missing links only and rejects malformed design values once per source", async () => {
  const args = ["scaffold", "--contract", join(example, "design.dvl")];
  const before = cliBrowserLaunches();
  const draft = await cli(args);
  expect(draft.code).toBe(0);
  expect(draft.stdout).toContain('@import "./design.dvl";');
  expect(draft.stdout).toContain('add-button: [data-design-subject="add-button"]');
  expect(draft.stdout).toContain("@scene provider-menu");
  expect(draft.stdout).toContain("@action choose-custom");
  const linked = await cli([...args, "--entry", join(example, "contract.dvl")]);
  expect(linked.code).toBe(0);
  expect(linked.stdout).not.toContain("@import ");
  expect(linked.stdout).not.toContain("@bind ");
  expect(linked.stdout).not.toContain("@action ");
  expect(linked.stdout).not.toContain("@scene ");
  const typo = join(dir, "mistyped.dvl");
  writeFileSync(typo, provider.replace("y: unchanged", "y: unchagned"));
  const result = await cli(["lint", "--contract", typo]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stdout).diagnostics).toMatchObject([{
    line: 8, message: expect.stringContaining("unchagned"), suggestion: expect.stringContaining("y: unchanged ± 0.5px;"),
  }]);
  expect((await cli(["scaffold", "--contract", typo])).code).toBe(2);
  expect(cliBrowserLaunches()).toBe(before);
});

test("approved position tests reject missing axes and relaxed tolerances before launch", async () => {
  const module = join(dir, "approved.dvl");
  const root = join(dir, "bounds.dvl");
  writeFileSync(root, readFileSync(join(example, "contract.dvl"), "utf8").replace("./design.dvl", "./approved.dvl") + `
@defect vertical for C33 in custom-form {
  builds: "Add jumps vertically.";
  add-button { y: beyond 0.5px; }
}`);
  const args = ["check", "--contract", root, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", join(example, "obligations.json")];
  writeFileSync(module, provider);
  const good = await cli(args);
  expect(good.code, good.stderr).toBe(0);
  expect(JSON.parse(good.stdout).boundary_probes).toHaveLength(4);
  for (const change of ["", "y: unchanged ± 20px;"]) {
    writeFileSync(module, provider.replace("y: unchanged ± 0.5px;", change));
    const bad = await cli(args);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("add-button.y");
  }
});

test("focus plans one rule with its relevant edits only and leaves full evidence alone", async () => {
  const file = join(dir, "focused.dvl");
  const prior = join(dir, "design-verify.json");
  writeFileSync(prior, "existing evidence");
  writeFileSync(file, readFileSync("calibration/inputs/controls.dvl", "utf8") + `
@defect short for C11 in default {
  builds: "Control too short.";
  control { height: 20px; min-height: 0; }
}
@defect narrow for C11 in default {
  builds: "Control too narrow.";
  control { width: 20px; min-width: 0; }
}
@defect other for C18 in default {
  builds: "Text missing.";
  answer { remove: true; }
}`);
  const args = ["focus", "--contract", file, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", "calibration/inputs/obligations.json", "--fixture", "faithful", "--state", "default",
    "--viewport", "375x812", "--edits", "@inline", "--out", dir, "--rule"];
  expect((await cli([...args, "unknown"])).code).toBe(5);
  const result = await cli([...args, "control-height-min"]);
  expect(result.code, result.stderr).toBe(0);
  const preview = JSON.parse(result.stdout);
  expect(preview).toMatchObject({ mode: "focus", authoritative: false, edits: { caught: 2, missed: 0, uncovered: 0 } });
  expect(preview.measurements).toHaveLength(1);
  expect(preview.tested).toContainEqual({ id: "narrow", outcome: "caught", rules: ["control-width-min"] });
  const width = await cli([...args, "control-width-min"]);
  expect(width.code).toBe(0);
  expect(JSON.parse(width.stdout).measurements).toMatchObject([{rule_id: "control-width-min", expected: { min: 44 }}]);
  const both = readFileSync(file, "utf8");
  writeFileSync(file, both.slice(0, both.indexOf("@defect short")) + both.slice(both.indexOf("@defect narrow")));
  const uncovered = await cli([...args, "control-height-min"]);
  expect(uncovered.code).toBe(1);
  expect(JSON.parse(uncovered.stdout).edits).toEqual({ caught: 1, missed: 0, broken: 0, uncovered: 1 });
  expect(readFileSync(prior, "utf8")).toBe("existing evidence");
}, 30000);

test("check names an unclaimed evidence route independently from the designer's assertions", async () => {
  const root = join(dir, "missing.dvl");
  writeFileSync(root, readFileSync(join(example, "contract.dvl"), "utf8").replace("transition-only: custom-form;", "").replace('@import "./design.dvl";',
    '@state provider-menu { @cite C34 { add-button { border-style: solid; } } }'));
  const check = await cli(["check", "--contract", root, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", join(example, "obligations.json")]);
  expect(check.code, check.stderr).toBe(0);
  expect(JSON.parse(check.stdout).missing_routes).toEqual([{ clause: "DIALOG:C33", kind: "browser" }]);
});

test("scaffold includes missing action and confirmation subjects before full linkage", async () => {
  const entry = join(dir, "partial.dvl");
  const design = join(dir, "design.dvl");
  writeFileSync(design, provider);
  writeFileSync(entry, readFileSync(join(example, "contract.dvl"), "utf8")
    .replace("  custom-option: #custom;", "").replace("  form: #form;", ""));
  expect(() => readExecutionFile(entry)).toThrow("undeclared subject");
  const draft = await cli(["scaffold", "--entry", entry, "--contract", design]);
  expect(draft.code, draft.stderr).toBe(0);
  expect(draft.stdout).toContain('custom-option: [data-design-subject="custom-option"];');
  expect(draft.stdout).toContain('form: [data-design-subject="form"];');
  expect(draft.stdout).not.toContain("add-button:");
  writeFileSync(entry, readFileSync(entry, "utf8") + draft.stdout);
  expect(readExecutionFile(entry).binding.subjects).toHaveLength(4);
});

test("focus before probes gives a clean preview without executing inline edits", bounded(async () => {
  const file = join(dir, "preview.dvl");
  writeFileSync(file, readFileSync("calibration/inputs/controls.dvl", "utf8") + `
@defect poison for C11 in default { builds: "Hidden"; script: "throw Error('unexpected')"; }`);
  const args = ["focus", "--contract", file, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", "calibration/inputs/obligations.json", "--fixture", "faithful", "--state", "default",
    "--viewport", "375x812", "--out", dir, "--rule", "control-height-min"];
  const result = await cli(args);
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ mode: "preview", authoritative: false, measurements: [{ rule_id: "control-height-min" }] });
  expect(JSON.parse(result.stdout).edits).toBeUndefined();
  expect((await cli([...args, "--edits", "@inline"])).code).not.toBe(0);
}));

test("scaffold flags a repeated binding before a single-element check reaches Chromium", async () => {
  const entry = join(dir, "repeated.dvl");
  const design = join(dir, "design.dvl");
  writeFileSync(design, provider);
  writeFileSync(entry, readFileSync(join(example, "contract.dvl"), "utf8").replace("add-button: #add;", "every add-button: #add;"));
  const draft = await cli(["scaffold", "--entry", entry, "--contract", design]);
  expect(draft.code, draft.stderr).toBe(0);
  expect(draft.stdout).toContain("every add-button");
  expect(draft.stdout).not.toContain("@bind ");
});

test("draft emits separate, reviewable movement edits and check never treats plans as catches", async () => {
  const before = cliBrowserLaunches();
  const args = ["--contract", join(example, "contract.dvl"), "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", join(example, "obligations.json")];
  const draft = await cli(["draft", ...args]);
  expect(draft.code, draft.stderr).toBe(0);
  expect(draft.stdout.match(/beyond APPROVED/g)).toHaveLength(4);
  expect(draft.stdout).toContain("@defects for provider;");
  expect(draft.stdout).toContain("cancel-button { y: beyond APPROVED; }");
  expect(draft.stdout).toContain("@defect cancel-button-y-");
  const file = join(dir, "generated.dvl");
  writeFileSync(file, draft.stdout);
  const pending = await cli(["check", ...args, "--edits", file]);
  expect(pending.code).toBe(2);
  expect(pending.stderr).toContain("Replace choose");
  const reviewedSource = draft.stdout.replaceAll("builds: choose;", 'builds: "Synthetic linkage test.";');
  writeFileSync(file, reviewedSource);
  const missingLimit = await cli(["check", ...args, "--edits", file]);
  expect(missingLimit.code).toBe(2);
  expect(missingLimit.stderr).toContain("approved tolerance");
  writeFileSync(file, reviewedSource.replaceAll("APPROVED", "0.5px"));
  const reviewed = await cli(["check", ...args, "--edits", file]);
  expect(reviewed.code, reviewed.stderr).toBe(0);
  const plan = JSON.parse(reviewed.stdout);
  expect(plan.defect_plan.probes.filter((p: {change: string}) => p.change.includes("beyond"))).toHaveLength(4);
  expect(plan.defect_plan.probes.every((p: {matching_edits: string[]}) => p.matching_edits.length === 1)).toBe(true);
  expect(plan.edits.length).toBe(plan.defect_plan.probes.length);
  expect((await cli(["draft", ...args, "--edits", file])).code).toBe(5);
  expect(cliBrowserLaunches()).toBe(before);
});

test("drafted probes fail independently in Chromium and stay fixed when the assertion is weakened", async () => {
  const contract = join(dir, "control.dvl");
  const edits = join(dir, "reviewed.dvl");
  const input = readFileSync("calibration/inputs/controls.dvl", "utf8")
    .replace(/  @rule control-type-role.*\n/, "")
    .replace(/@from default[\s\S]*?@binding/, "@binding");
  writeFileSync(contract, input);
  const args = ["--contract", contract, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", "calibration/inputs/obligations.json"];
  const draft = await cli(["draft", ...args]);
  expect(draft.code, draft.stderr).toBe(0);
  const approved = ["The target is too short.", "The target is too narrow.", "The answer has changed."];
  const source = draft.stdout.replaceAll("builds: choose;", () => "builds: " + JSON.stringify(approved.shift()) + ";");
  expect(approved).toEqual([]);
  writeFileSync(edits, source);
  const focus = ["focus", ...args, "--fixture", "faithful", "--state", "default", "--viewport", "375x812", "--edits", edits, "--rule"];
  for (const rule of ["control-height-min", "control-width-min", "answer-region-text"]) {
    const result = await cli([...focus, rule]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).edits).toMatchObject({ uncovered: 0, broken: 0, missed: 0 });
  }
  writeFileSync(contract, input.replace("height: >= $touch-target-min-mobile", "height: >= 30px"));
  const weak = await cli([...focus, "control-height-min"]);
  expect(weak.code).toBe(1);
  expect(JSON.parse(weak.stdout).edits).toMatchObject({ uncovered: 1, missed: 1 });
  expect(readFileSync(edits, "utf8")).toBe(source);
}, 30000);

test("automatic probes use fresh Chromium edits without manufacturing independent evidence", async () => {
  const contract = join(dir, "mechanical.dvl");
  const out = join(dir, "auto-evidence");
  const input = readFileSync("calibration/inputs/controls.dvl", "utf8")
    .replace(/  @rule control-type-role.*\n/, "  @rule no-border C11 { @appearance answer { border: none; } }\n")
    .replace(/@from default[\s\S]*?@binding/, "@binding");
  writeFileSync(contract, input);
  const ledger = join(dir, "controls-ledger.json");
  const original = JSON.parse(readFileSync("calibration/inputs/obligations.json", "utf8"));
  writeFileSync(ledger, JSON.stringify({ ...original, obligations: original.obligations.filter(
    (o: {source_obligation_id: string}) => ["DSB-9200:C11", "DSB-9200:C18"].includes(o.source_obligation_id)) }));
  const args = ["run", "--contract", contract, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", ledger, "--fixture", "faithful", "--state", "default",
    "--viewport", "375x812", "--out", out, "--mechanical", "auto"];
  expect((await cli([...args.slice(0,-1), "unknown"])).code).toBe(5);
  expect((await cli(["inspect", ...args.slice(1)])).code).toBe(5);
  const run = await cli(args);
  expect(run.code, run.stderr + run.stdout).toBe(0);
  const report = () => JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
  expect(report().edit_check).toBeUndefined();
  expect(report().mechanical_check.counts).toEqual({ caught: 4, missed: 0, broken: 0, uncovered: 0 });
  expect(report().mechanical_check.planning_ms).toBeGreaterThanOrEqual(0);
  expect(report().mechanical_check.incomplete).toEqual([]);
  expect(report().mechanical_check.page_loads.edit_loads).toBeGreaterThan(0);
  const file = join(dir, "independent.dvl");
  writeFileSync(file, `@dvl 2; @defects for calibration-controls;
    @defect weak for C11 in default { builds: "Wrong height."; control { height: 54px; } }`);
  const combined = await cli([...args, "--edits", file]);
  expect(combined.code).toBe(1);
  expect(report().edit_check.counts.missed).toBe(1);
  expect(report().edit_check.counts.uncovered).toBe(4);
  expect(report().mechanical_check.counts.caught).toBe(4);
  expect(readFileSync(contract, "utf8")).toBe(input);

  // A bad clean control should return immediately with every mechanical
  // target outstanding. The independent example must still be attempted.
  writeFileSync(contract, input.replace("The browser holds the token.", "Incorrect copy."));
  const dirty = await cli([...args, "--edits", file]);
  expect(dirty.code).toBe(1);
  expect(report().edit_check.entries).toHaveLength(1);
  expect(report().mechanical_check.status).toBe("not-run");
  expect(report().mechanical_check.page_loads.edit_loads).toBe(0);
  expect(report().mechanical_check.incomplete).toHaveLength(4);
  expect(report().mechanical_check.counts.uncovered).toBe(4);
}, 30000);

test("a passing measurement cannot hide another assertion on an unrequested evidence route", bounded(async () => {
  const contract = join(dir, "wrong-verifier.dvl");
  const out = join(dir, "wrong-verifier");
  const ledger = join(dir, "only-height.json");
  const original = JSON.parse(readFileSync("calibration/inputs/obligations.json", "utf8"));
  writeFileSync(ledger, JSON.stringify({ ...original, obligations: original.obligations.filter(
    (o: {source_obligation_id: string}) => o.source_obligation_id === "DSB-9200:C11") }));
  const input = readFileSync("calibration/inputs/controls.dvl", "utf8").replace(/@state default[\s\S]*?@binding/, `
    @cite C11 { @state default { @mobile {
      control { height: >= 44px; }
      @browser { control { text: "This impossible copy must not disappear."; } }
    } } }
    @binding`);
  writeFileSync(contract, input);
  const args = ["run", "--contract", contract, "--profile", "calibration/profile/frozen-profile-v1.json",
    "--obligations", ledger, "--fixture", "faithful", "--state", "default",
    "--viewport", "375x812", "--out", out, "--mechanical", "auto"];
  const before = cliBrowserLaunches();
  const run = await cli(args);
  expect(run.code, run.stderr + run.stdout).toBe(2);
  expect(run.stderr).toContain("does not request browser");
  expect(run.stderr).toContain("measure");
  expect(cliBrowserLaunches()).toBe(before);
  expect(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")).rows).toEqual([]);
}));
