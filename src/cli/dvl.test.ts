import * as inventory from "./fixture-inventory";
import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UNBOUND_CONTROL_PREFIX } from "../core/evaluate/reconcile";
import { Layout } from "../core/enums";
import { canonicalJson, sha256Hex } from "../core/identity";
import { readInlineBinding } from "../core/dvl/source";
import { readInputs, type Program } from "../core/dvl/program";
import { decodeRunSummary } from "../core/schema/run-summary-schema";
import { bounded } from "../browser/test-deadlines";
import { cli, cliBrowserLaunches, closeCliBrowser } from "./test-cli";

afterAll(bounded(closeCliBrowser));

// Intentionally incomplete, so a focused preview can pass while a full run has missing obligations.
const controls = readFileSync("calibration/inputs/controls.dvl", "utf8");
const bindingStart = "@binding calibration-controls-binding";
const mapping = "\n" + controls.slice(controls.indexOf(bindingStart));
const header = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 sample-v1;
  profile: sample 1;
}
`;
const demo = `${header}
@style button { font-size: 12px; }

@state default {
  where: mobile;
  @rule control-type C5 { control { matches: button; } }
  @rule control-height-min C11 [measure] { control { height: >= $touch-target-min-mobile; } }
}
`;
const demoDir = mkdtempSync("/tmp/dvl-demo-");
const demoPath = join(demoDir, "demo.dvl");
writeFileSync(demoPath, demo + mapping);
afterAll(() => {
  rmSync(demoDir, { recursive: true, force: true });
});
const inputs = ["--contract", demoPath,
  "--profile", "calibration/profile/frozen-profile-v1.json", "--obligations", "calibration/inputs/obligations.json"];
const cell = ["--state", "default", "--viewport", "375x812"];

test("citation lint stays strict offline, while a stale pin preserves the measured controls and prevents exit zero", async () => {
  const path = join(demoDir, "stale.dvl");
  const out = join(demoDir, "stale-run");
  const args = ["--contract", path, ...inputs.slice(2)];
  for (const [refs, reason] of [["C18,C18", /cites|citation/], ["C18,C404", /C404/], ["C18@older", /stale revision/]] as const) {
    writeFileSync(path, controls.replace("@rule answer-region-text C18", "@rule answer-region-text " + refs));
    for (const command of ["check", "compile", "explain"]) {
      const lint = await cli([command, ...args]);
      expect(lint.code).toBe(2);
      expect(lint.stderr).toMatch(reason);
    }
  }
  const run = await cli(["run", ...args, ...cell, "--fixture", "faithful", "--out", out]);
  expect(run.code, run.stderr).toBe(1);
  expect(run.stdout).toContain("stale-citation");
  const summary = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!summary.ok) throw Error(summary.error.message);
  expect(summary.value.rows.map(r => r.status)).toEqual(Array(5).fill("pass"));
  expect(summary.value.run_diagnostics).toContainEqual(expect.objectContaining({ code: "stale-citation" }));
  const answer = summary.value.rows.find(r => r.contract.source_obligation_id === "DSB-9200:C18")!;
  expect(answer.evidence.counts).toMatchObject([{ rule_id: "answer-region-text", source_revision: "older" }]);
}, 30000);

test("compile and check use the real schema and planner without opening a browser", async () => {
  const before = cliBrowserLaunches();
  const compiled = await cli(["compile", ...inputs]);
  expect(compiled.stderr).toBe("");
  const program = JSON.parse(compiled.stdout) as Program;
  expect(program).not.toHaveProperty("rules");
  expect(program.claims.map((claim) => claim.rule_id)).toEqual(["control-type", "control-height-min"]);
  expect(program.claims.map((claim) => claim.applicability.where)).toEqual([Layout.Mobile, Layout.Mobile]);
  const reads = program.claims.flatMap((claim) => readInputs(program, claim.instruction));
  expect(reads.map((r) => [r.subject, r.field])).toEqual([["control", "font_size"], ["control", "rect"]]);
  expect(program.instructions).toContainEqual(expect.objectContaining({ op: "measure", measurement: "rect.height" }));
  const checked = await cli(["check", ...inputs, ...cell]);
  expect(checked.stderr).toBe("");
  expect(JSON.parse(checked.stdout)).toMatchObject({ mode: "plan", rules: 2, captures: 1, subjects: ["control"] });
  expect((await cli(["check", ...inputs])).code).toBe(0);
  expect((await cli(["check", ...inputs, "--state", "typo"])).code).toBe(2);
  expect((await cli(["run", ...inputs, ...cell, "--rule", "control-height-min"])).code).toBe(5);
  expect((await cli(["run", ...inputs, ...cell, "--edit-workers", "0"])).code).toBe(5);
  expect(cliBrowserLaunches()).toBe(before);
});

test("explain links the definition in an imported group to the local use", async () => {
  const path = join(demoDir, "groups.dvl");
  writeFileSync(join(demoDir, "common.dvl"), "@dvl 2;\n@checks size {\n  @rule height C11 { self { height: >= 44px; } }\n}");
  writeFileSync(path, header + '@import "./common.dvl";\n@state default {\n  @use size for control as primary;\n}' + mapping);
  const result = await cli(["explain", "--contract", path, ...inputs.slice(2), ...cell]);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("primary-height DSB-9200:C11@sample-v1 common.dvl:L3-3 via L8");
});

test("check flags copied rows, while shared source and distinct evidence stay quiet", async () => {
  const path = join(demoDir, "duplicates.dvl");
  const write = (rules: string) => writeFileSync(path, header.replace("profile:", "fixture: faithful; profile:") + rules + mapping);
  const check = async () => {
    const result = await cli(["check", "--contract", path, ...inputs.slice(2)]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    return JSON.parse(result.stdout);
  };
  const row = "control { height: >= 44px; }";
  write(`@state default { @rule first C11 { ${row} } }
@state advanced {
  @rule second C11 { ${row} }
  @rule third C11 { control { width: >= 45px; } }
}`);
  expect(await check()).toMatchObject({ rules: 3, authoring_hints: [
    { kind: "repeated-check", rules: ["first", "second"], suggestion: expect.stringContaining("each") },
  ] });
  write(`@each default, advanced { @rule shared C11 { ${row} } }`);
  expect(await check()).toMatchObject({ rules: 2, authoring_hints: [] });
  write(`@state default { @rule first C11 { ${row} } }
@setup first { click: control; }
@setup second { click: control; }
@prepare default { use: first; }
@prepare advanced { use: second; mode: isolated; }`);
  expect(await check()).toMatchObject({ authoring_hints: [
    { kind: "repeated-setup", setups: ["first", "second"] },
  ] });
});

test("explain shares a height read and calculation while retaining both bounds, every citation and edit attribution", async () => {
  const source = `@dvl 2;
@contract calibration-controls 1 {
  source: TARGET r1;
  profile: sample 1;
}
@state default {
  where: mobile;
  @rule minimum MIN,TOUCH { control { height: >= $touch-target-min-mobile; } }
  @rule maximum MAX { control { height: <= 64px; } }
  @rule label TYPE { control { font-size: 12px; } }
}
`;
  const path = join(demoDir, "bounds.dvl");
  const obligations = join(demoDir, "targets.json");
  const edits = join(demoDir, "edits.json");
  writeFileSync(path, source + mapping);
  const meanings = { MIN: "Height is at least 44px", TOUCH: "The control meets the touch target", MAX: "Height is at most 64px", TYPE: "Labels are 12px" };
  writeFileSync(obligations, JSON.stringify({
    schema_version: "1", ledger_ref: "targets",
    obligations: Object.entries(meanings).map(([id, complete_meaning]) => ({
      source_obligation_id: "TARGET:" + id, source_revision: "r1", complete_meaning,
      applicability: { consumer: "calibration", surface: "controls", state: "default", where: "mobile" },
      verifier_kinds: ["measure"],
    })),
  }));
  writeFileSync(edits, JSON.stringify({
    schema_version: "1",
    edits: [{ edit_id: "short", cites: { id: "TARGET:TOUCH", revision: "r1" }, builds: "The target is too short", state: "default", css: "button{height:24px}" }],
  }));
  const args = ["--contract", path, ...inputs.slice(2, -2), "--obligations", obligations, ...cell, "--edits", edits];
  const before = cliBrowserLaunches();
  const result = await cli(["explain", ...args]);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  const lines = result.stdout.split("\n");
  const rect = lines.filter((line) => line.includes(" = read.rect "));
  const height = lines.filter((line) => line.includes(" = rect.height "));
  expect(rect).toHaveLength(1);
  expect(height).toHaveLength(1);
  const value = height[0]!.split(" ")[0]!;
  const lower = lines.find((line) => line.includes(`assert.range ${value} >=44`));
  expect(lower).toContain("minimum TARGET:MIN@r1 L8-8");
  expect(lower).toContain("minimum TARGET:TOUCH@r1 L8-8");
  expect(lower).toContain("$touch-target-min-mobile@1");
  expect(lines.find((line) => line.includes(`assert.range ${value} <=64`))).toContain("maximum TARGET:MAX@r1 L9-9");
  expect(lines.find((line) => line.startsWith("clean default 375x812"))).toContain("control[font_size,rect,resolved_count]");
  expect(lines.find((line) => line.startsWith("short default 375x812"))).toContain("control[rect,resolved_count]");
  const checked = await cli(["check", ...args]);
  expect(JSON.parse(checked.stdout)).toMatchObject({ rules: 3, expanded_rules: 4, captures: 1, edit_captures: 1 });
  expect(cliBrowserLaunches()).toBe(before);
});

test("the full calibration source compiles all six controls, including the transition", async () => {
  const result = await cli(["compile", "--contract", "calibration/inputs/controls.dvl", ...inputs.slice(2)]);
  expect(result.code).toBe(0);
  const ids = JSON.parse(result.stdout).claims.map((c: { rule_id: string }) => c.rule_id);
  expect(ids.sort()).toEqual(["answer-region-text", "control-height-min", "control-type-role", "control-width-min", "page-no-horizontal-overflow", "rows-stable-across-advance"]);
});

// These names exist in the binding. Only the browser can establish whether the
// answer is present or the advance action reaches its promised state.
for (const [fixture, affected, reason] of [
  ["absent-answer", "C18", "subject-missing"],
  ["state-unreachable", "C19", "state-unreachable"],
] as const) {
  test(`valid binding with ${fixture} keeps four independent passes`, async () => {
    const out = join(demoDir, fixture);
    const result = await cli(["run", "--contract", "calibration/inputs/controls.dvl", ...inputs.slice(2),
      ...cell, "--fixture", fixture, "--timeout-ms", "4000", "--out", out]);
    expect(result.code).toBe(1);
    const summary = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
    if (!summary.ok) throw Error(summary.error.message);
    const { rows, reconciliation } = summary.value;
    expect(reconciliation).toMatchObject({ missing: [], unlisted: [] });
    const expected = ["C5", "C11", "C18", "C19", "C25"].map(id =>
      ["DSB-9200:" + id, id === affected ? "unverified" : "pass", id === affected ? reason : undefined]);
    expect(rows).toHaveLength(expected.length);
    expect(rows.map(row => [row.contract.source_obligation_id, row.status, row.unverified_reason])).toEqual(expect.arrayContaining(expected));
  }, 30000);
}

test("JSON contracts are refused even with a dvl extension", async () => {
  const dir = mkdtempSync("/tmp/dvl-input-");
  try {
    const legacy = '{"schema_version":"1","contract_id":"calibration-controls","rules":[]}';
    for (const path of [join(dir, "old.json"), join(dir, "old.dvl")]) {
      writeFileSync(path, legacy);
      const result = await cli(["compile", "--contract", path, ...inputs.slice(2)]);
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(/dvl/i);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a blocked preview reports the source line without a browser or an output directory", async () => {
  const dir = mkdtempSync("/tmp/dvl-fault-");
  try {
    const path = join(dir, "broken.dvl");
    const out = join(dir, "report");
    writeFileSync(path, demo.replace("12px", "bad-unit") + mapping);
    const before = cliBrowserLaunches();
    const result = await cli(["inspect", "--contract", path, ...inputs.slice(2), ...cell, "--out", out, "--fixture", "faithful"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("line 7");
    expect(existsSync(out)).toBe(false);
    expect(cliBrowserLaunches()).toBe(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspect compares the resolved count even when the subject is present", async () => {
  const dir = mkdtempSync("/tmp/dvl-count-");
  try {
    const path = join(dir, "count.dvl");
    for (const count of [1, 0]) {
      writeFileSync(path, demo.replace("height: >= $touch-target-min-mobile", "count: " + count) + mapping);
      const result = await cli(["inspect", "--contract", path, ...inputs.slice(2), ...cell, "--fixture", "faithful", "--rule", "control-height-min"]);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatchObject({ mode: "preview", measurements: [{ observed: { resolved_count: 1 } }] });
      expect(result.code).toBe(count === 1 ? 0 : 1);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("inspect measures the rendered rectangle and cannot replace a full run's evidence", async () => {
  const dir = mkdtempSync("/tmp/dvl-preview-");
  try {
    const out = join(dir, "run");
    const args = [...inputs, ...cell, "--out", out];
    for (const [fixture, expected] of [["faithful", 44], ["transformed", 22]] as const) {
      const result = await cli(["inspect", ...args, "--fixture", fixture, "--rule", "control-height-min"]);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatchObject({ mode: "preview", authoritative: false,
        observed_inventory: [{ state: "default", subjects: expect.arrayContaining([expect.objectContaining({name: "control", count: 1})]) }],
        measurements: [{ observed: { "rect.height": expected } }] });
      expect(result.code).toBe(expected === 44 ? 0 : 1);
      expect(existsSync(out)).toBe(false);
    }
    const result = await cli(["run", ...args, "--fixture", "faithful"]);
    // The demo pins only two clauses from the larger calibration ledger.
    expect(result.code).toBe(1);
    const report = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
    expect(report.captures).toHaveLength(1);
    expect(report.rows.some((row: { status: string }) => row.status === "pass")).toBe(true);
    expect(existsSync(join(out, report.captures[0].screenshot))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

const inlinePath = join(demoDir, "controls.dvl");
const inlineArgs = ["--contract", inlinePath, ...inputs.slice(2)];
const inlineBinding = `@binding calibration-controls-binding {
  inventory: main;
  readiness: fonts-raf2-stable:v1 5000ms;
}
@bind {
  control: button[data-subject="control"];
  answer: [data-subject="answer"];
  body: body;
  page: html;
  sequence-row-0: [data-subject="sequence-row-0"];
  sequence-row-1: [data-subject="sequence-row-1"];
  sequence-row-2: [data-subject="sequence-row-2"];
  sequence-row-3: [data-subject="sequence-row-3"];
}
@scene default { navigate: faithful; confirm: control count 1; }
@scene advanced { confirm: body attribute class "advanced"; }
@action advance { click: control; to: advanced; }
`;
const inlineControls = controls.slice(0, controls.indexOf(bindingStart)) + inlineBinding;
const defects = `
@defect too-small for C11 in default {
  builds: "A button too short to tap";
  css: """button { height: 10px !important; min-height: 0 !important; }""";
}
@defect wrong-answer for C18 in default {
  builds: "The answer changed";
  script: """
    // Preserve comments, blank lines and indentation inside the literal.
    const answer = document.querySelector('[data-subject="answer"]');

    if (answer) {
      answer.textContent = 'Incorrect.';
    }
  """;
}
`;
writeFileSync(inlinePath, inlineControls + defects);

test("inline controls compile identically, plan edits offline, and require an explicit execution choice", async () => {
  const before = cliBrowserLaunches();
  const external = await cli(["compile", "--contract", "calibration/inputs/controls.dvl", ...inputs.slice(2)]);
  const compiled = await cli(["compile", ...inlineArgs]);
  expect(compiled.stderr).toBe("");
  expect(compiled.stdout).toBe(external.stdout);
  const plan = await cli(["check", ...inlineArgs, ...cell]);
  expect(JSON.parse(plan.stdout)).toMatchObject({ rules: 6, edits: [{ edit_id: "too-small" }, { edit_id: "wrong-answer" }] });
  const explain = await cli(["explain", ...inlineArgs, ...cell, "--edits", "@inline"]);
  expect(explain.stdout).toContain("wrong-answer default 375x812");
  const run = ["run", ...inlineArgs, ...cell, "--fixture", "faithful", "--out", join(demoDir, "blocked")];
  expect((await cli([...run, "--edits", "other.json"])).stderr).toContain("--edits @inline");
  expect((await cli(["check", ...inlineArgs, "--binding", "binding.json"])).stderr).toContain("--binding");
  expect((await cli(["check", ...inputs, "--edits", "@inline"])).stderr).toContain("no inline defects");
  expect(cliBrowserLaunches()).toBe(before);
});

test("inline defects are actually caught by Chromium and attributed to the DVL file", async () => {
  const out = join(demoDir, "inline");
  const result = await cli(["run", ...inlineArgs, ...cell, "--fixture", "faithful", "--out", out, "--edits", "@inline"]);
  // The two defects cover a subset of the claims, so this cannot be a full success.
  expect(result.code).toBe(1);
  const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!decoded.ok) throw Error(decoded.error.message);
  const summary = decoded.value;
  expect(summary.rows.every(row => row.status === "pass")).toBe(true);
  expect(summary.edit_check).toMatchObject({ counts: { caught: 2, missed: 0, broken: 0 } });
  expect(summary.edit_check?.path).toBe(inlinePath);
  expect(summary.edit_check?.sha256).toBe(sha256Hex(inlineControls + defects));
  const mapping = readInlineBinding(inlineControls);
  if (!mapping.ok) throw Error(mapping.error);
  expect(summary.inputs.binding_version).toBe(sha256Hex(canonicalJson(mapping.value)));
}, 30000);

test("scoped controls catch lost separators, hidden text, disabled controls and shifted siblings in Chromium", async () => {
  const out = join(demoDir, "scoped");
  const path = join(demoDir, "scoped.dvl");
  const source = controls.replace(/@state default[\s\S]*?@from default after advance/, `@state default {
  @css {
    @mobile {
      @measure {
        main {
          button {
            @cite C5 { matches: $control-mono; }
            @cite C11 {
              height: >= $touch-target-min-mobile;
              width: >= $touch-target-min-mobile;
              visible: true;
              actionable: true;
            }
          }
          [data-subject="answer"] {
            @cite C18 {
              contents: sequence("The", "browser", "holds the token", ".");
              below: button 4px;
              align-left: button;
            }
          }
          .duplicate { @cite C18 { absent: true; } }
        }
      }
    }
  }
}

@from default after advance`);
  writeFileSync(path, source + `
@defect separator for C18 in default {
  builds: "The period is missing";
  script: """document.querySelector("p").textContent = 'The browser holds the token'""";
}
@defect hidden for C18 in default {
  builds: "One word is present only in the DOM";
  script: """document.querySelector("p").innerHTML = 'The <span style="opacity:0">browser</span> holds the token.'""";
}
@defect disabled for C11 in default {
  builds: "Disabled control";
  script: """document.querySelector("button").disabled = true""";
}
@defect shift for C18 in default {
  builds: "Horizontally offset answer";
  css: """p { margin-left: 8px !important }""";
}
@defect extra for C18 in default {
  builds: "Unexpected duplicate";
  script: """document.querySelector("footer").classList.add("duplicate")""";
}
`);
  const result = await cli(["run", "--contract", path, ...inputs.slice(2), ...cell, "--fixture", "faithful", "--out", out, "--edits", "@inline"]);
  const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!decoded.ok) throw Error(decoded.error.message);
  const summary = decoded.value;
  expect(summary.rows.map(row => row.status), result.stderr + result.stdout).toEqual(Array(5).fill("pass"));
  expect(summary.edit_check).toMatchObject({ counts: { caught: 5, missed: 0, broken: 0 } });
}, 30000);

test("help points an author to scoped expectations and safe plan inspection", async () => {
  const before = cliBrowserLaunches();
  const help = await cli(["--help"]);
  expect(help.code).toBe(0);
  expect(help.stdout).toContain("@state");
  expect(help.stdout).toContain("documentation/dvl.md");
  expect(help.stdout).toContain("explain");
  expect(cliBrowserLaunches()).toBe(before);
});

test("one misplaced label in a repeated scope cannot borrow its neighbor's alignment", async () => {
  const path = join(demoDir, "rows.dvl");
  writeFileSync(path, header + mapping + `
@state default {
  @css {
    @within 2 .row {
      @cite C18 {
        .copy {
          align-left: .name;
          below: .name;
          contents: sequence("no longer readable", "·", "6 MB copy", "·", "Clear");
        }
      }
    }
  }
}
`);
  const row = '<div class="row"><div class="name">Repository</div><div class="copy">no longer <span>readable</span>·6 MB copy · <span>Clear</span></div></div>';
  let shift = 5;
  const page = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(
    `<!doctype html><meta charset="utf-8"><style>.row:last-child .copy { margin-left: ${shift}px }</style>
     <main><button data-subject="control">Go</button>${row}${row}</main>`, { headers: { "content-type": "text/html" } }) });
  try {
    const inspect = () => cli(["inspect", "--contract", path, ...inputs.slice(2), ...cell, "--url", String(page.url)]);
    const moved = await inspect();
    expect(moved.code, moved.stderr + moved.stdout).toBe(1);
    expect(JSON.parse(moved.stdout).verdicts).toMatchObject([{ disposition: "fail" }, { disposition: "pass" }, { disposition: "pass" }]);
    shift = 0;
    const clean = await inspect();
    expect(clean.code, clean.stderr + clean.stdout).toBe(0);
  } finally {
    page.stop(true);
  }
}, 30000);

test("row-local button checks keep unrelated controls in the browser inventory", async () => {
  const path = join(demoDir, "inventory.dvl");
  writeFileSync(path, controls + `
@state default {
  @css {
    @measure {
      @within 4 .sequence-row {
        button { @cite C11 { absent: true; } }
      }
    }
  }
}
`);
  for (const fixture of ["unannotated", "faithful"]) {
    const out = join(demoDir, "inventory-" + fixture);
    const result = await cli(["run", "--contract", path, ...inputs.slice(2), ...cell, "--fixture", fixture, "--out", out]);
    expect(result.code, result.stderr).toBe(fixture === "unannotated" ? 1 : 0);
    const report = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
    if (!report.ok) throw Error(report.error.message);
    const unbound = report.value.rows.filter(row => row.contract.source_obligation_id.startsWith(UNBOUND_CONTROL_PREFIX));
    expect(unbound).toHaveLength(fixture === "unannotated" ? 1 : 0);
    if (unbound.length) expect(JSON.stringify(unbound)).toContain("Extra");
  }
}, 30000);

test("repeat without --edits only verifies clean pages, even when the DVL declares defects", async () => {
  const out = join(demoDir, "clean-repeat");
  const result = await cli(["repeat", "--times", "2", ...inlineArgs, ...cell, "--fixture", "faithful", "--out", out]);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("2 inline defects skipped");
  for (const run of ["run-1", "run-2"]) {
    const summary = decodeRunSummary(JSON.parse(readFileSync(join(out, run, "design-verify.json"), "utf8")));
    if (!summary.ok) throw Error(summary.error.message);
    expect(summary.value.rows.length).toBeGreaterThan(0);
    expect(summary.value.rows.every(row => row.status === "pass")).toBe(true);
    expect(summary.value.edit_check).toBeUndefined();
    expect(summary.value.run_diagnostics).toContainEqual(expect.objectContaining({
      code: "inline-defects-skipped", message: expect.stringContaining("--edits @inline"),
    }));
  }
}, 30000);

test("one malformed inline defect preserves clean evidence and independent defect catches", async () => {
  const path = join(demoDir, "bad-defect.dvl");
  const out = join(demoDir, "bad-defect");
  writeFileSync(path, inlineControls + defects.replace("builds:", "build:"));
  const args = ["--contract", path, ...inlineArgs.slice(2), ...cell];
  expect((await cli(["check", ...args])).code).toBe(2);
  const result = await cli(["run", ...args, "--fixture", "faithful", "--out", out, "--edits", "@inline"]);
  expect(result.code).toBe(1);
  const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!decoded.ok) throw Error(decoded.error.message);
  expect(decoded.value.rows.length).toBeGreaterThan(0);
  expect(decoded.value.rows.every(row => row.status === "pass")).toBe(true);
  expect(decoded.value.edit_check?.counts).toMatchObject({ caught: 1, missed: 0, broken: 1 });
  expect(decoded.value.edit_check?.entries[0]?.error).toMatch(/line .*builds/);
}, 30000);

test("a second --edits cannot override explicit file selection with inline execution", async () => {
  const result = await cli(["check", ...inlineArgs, "--edits", "external.json", "--edits", "@inline"]);
  expect(result.code).toBe(5);
  expect(result.stderr).toContain("duplicate flag --edits");
  const replaced = await cli(["check", ...inlineArgs, "--contract", demoPath, "--edits", "@inline"]);
  expect(replaced.stderr).toContain("duplicate flag --contract");
});

test("shared preparation in Chromium continues a live prefix and still confirms each capture", async () => {
  const source = demo.replace("profile:", "consumer: calibration; profile:") + inlineBinding + `
@setup open {
  @below 600px { focus: control; }
  @from 600px { wait: control detached; }
  wait: control visible;
}
@setup advance { use: open; click: control; wait: answer attached; }
@prepare default { use: open; mode: shared; }
@prepare advanced { use: advance; mode: shared; }
`;
  const path = join(demoDir, "prepare.dvl");
  const out = join(demoDir, "prepare-out");
  writeFileSync(path, source);
  const args = ["--contract", path, ...inputs.slice(2), "--state", "default,advanced", "--viewport", "375x812"];
  const preview = await cli(["explain", ...args]);
  expect(preview.stderr).toBe("");
  expect(preview.stdout).toContain("advanced prepare advance shared 2/4 steps from default");
  const result = await cli(["run", ...args, "--fixture", "faithful", "--out", out]);
  expect(result.code, result.stderr).toBeLessThan(2);
  const report = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
  expect(report.page_load_timings).toHaveLength(1);
  expect(report.collection_failures).toEqual([]);
  expect(report.captures.map((c: { state_id: string }) => c.state_id)).toEqual(["default", "advanced"]);
}, 30000);

test("a prepared scroll endpoint survives the screenshot origin reset and a resize", async () => {
  const page = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(`
    <!doctype html><main><button data-subject="control">Go</button>
    <div id="list" style="height:10vh;overflow:auto"><div style="height:120px;background:red"></div>
    <div style="height:120px;background:blue"></div></div></main>
  `, { headers: { "content-type": "text/html" } }) });
  try {
    const path = join(demoDir, "scroll.dvl");
    const capture = async (name: string, steps: string) => {
      const out = join(demoDir, name);
      writeFileSync(path, demo + mapping + `\n@targets { list: #list; }\n@setup read { ${steps} }\n@prepare default { use: read; }\n`);
      const result = await cli(["run", "--contract", path, ...inputs.slice(2), "--url", String(page.url),
        "--state", "default", "--viewport", "375x812,400x720", "--out", out]);
      expect(result.code, result.stderr).toBeLessThan(2);
      const summary = JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
      expect(summary.collection_failures).toEqual([]);
      expect(summary.captures).toHaveLength(2);
      return summary.captures.map((c: { screenshot_sha256: string }) => c.screenshot_sha256);
    };
    const top = await capture("list-top", "wait: list visible;");
    const end = await capture("list-end", "scroll: list end;");
    for (const [i, hash] of top.entries()) expect(end[i]).not.toBe(hash);
  } finally {
    page.stop(true);
  }
}, 30000);

const preparedPage = async (name: string, html: string, setup: string, states = "default", viewport = "375x812") => {
  const page = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(
    '<!doctype html><main><button data-subject="control">Go</button>' + html + '</main>', { headers: { "content-type": "text/html" } }) });
  try {
    const path = join(demoDir, name + ".dvl");
    const out = join(demoDir, name);
    const binding = inlineBinding.slice(0, inlineBinding.indexOf("@scene advanced"));
    writeFileSync(path, demo.replace("profile:", "consumer: calibration; profile:") + binding + `
@scene advanced { navigate: faithful; confirm: control count 1; }
@targets { list: #list; }
${setup}`);
    const result = await cli(["run", "--contract", path, ...inputs.slice(2), "--url", String(page.url),
      "--state", states, "--viewport", viewport, "--timeout-ms", "2000", "--out", out]);
    expect(result.code, result.stderr).toBeLessThan(2);
    return JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8"));
  } finally {
    page.stop(true);
  }
};

test("attribute guards test the present page, including an absent node", async () => {
  const report = await preparedPage("absent", "", `
@setup guarded {
  @if-attribute list open "yes" { wait: list visible; }
  @unless-attribute list open "yes" { focus: control; }
  @if-attribute control data-subject "control" { wait: control visible; }
}
@prepare default { use: guarded; }`);
  expect(report.collection_failures).toEqual([]);
  expect(report.captures).toHaveLength(1);
}, 30000);

const scroller = '<div id="list" style="height:80px;overflow:auto"><div style="height:260px"></div></div>';
test("an automatic scroll reset during capture invalidates the prefix", async () => {
  const report = await preparedPage("auto-scroll", scroller + '<script>document.querySelector("#list").scrollTop = 90</script>', `
@setup read { wait: list visible; }
@prepare default, advanced { use: read; mode: shared; }`, "default,advanced");
  expect(report.collection_failures).toEqual([]);
  expect(report.captures).toHaveLength(2);
  expect(report.page_load_timings).toHaveLength(2);
}, 30000);

test("a held endpoint respects its width guard and a resized list with no overflow", async () => {
  const report = await preparedPage("resize-end", scroller + `<style>
    @media(max-width:390px){#list{height:300px!important}}
    @media(max-width:370px){#list{display:none}}
  </style>`, `
@setup read { @from 375px { scroll: list end; } }
@prepare default { use: read; }`, "default", "400x720,375x812,360x800");
  expect(report.collection_failures).toEqual([]);
  expect(report.captures).toHaveLength(3);
}, 30000);

test("a guarded scroll measures and shows the origin when a narrower list still overflows", async () => {
  // Both rows exactly fill the scrollport. Their edges witness the live offset before the screenshot.
  const html = `<!doctype html><main id="list" style="height:80px;overflow:auto">
    <div id="first" style="height:80px;background:red"></div>
    <div id="last" style="height:80px;background:blue"></div>
  </main>`;
  const page = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
  try {
    const path = join(demoDir, "scroll-guard.dvl");
    const obligations = join(demoDir, "scroll-guard.json");
    const out = join(demoDir, "scroll-guard");
    writeFileSync(path, `@dvl 2;
@contract scroll-guard 1 {
  source: LIST r1;
  profile: sample 1;
  consumer: calibration;
}
@binding scroll-guard { inventory: main; readiness: fonts-raf2-stable:v1 2000ms; }
@bind { list: #list; first: #first; last: #last; }
@scene origin { navigate: faithful; confirm: list count 1; }
@scene end { navigate: faithful; confirm: list count 1; }
@scene guarded { navigate: faithful; confirm: list count 1; }
@setup always { scroll: list end; }
@setup wide { @from 768px { scroll: list end; } }
@prepare end { use: always; }
@prepare guarded { use: wide; }

@state guarded {
  @rule end-visible WIDE [desktop] { last { align-top: list; } }
  @rule origin-visible NARROW [mobile] { first { align-top: list; } }
}
`);
    writeFileSync(obligations, JSON.stringify({
      schema_version: "1", ledger_ref: "scroll-guard",
      obligations: [["WIDE", "desktop", "Last row at top"], ["NARROW", "mobile", "First row at top"]].map(([id, where, complete_meaning]) => ({
        source_obligation_id: "LIST:" + id, source_revision: "r1", complete_meaning,
        applicability: { consumer: "calibration", surface: "list", state: "guarded", where }, verifier_kinds: ["measure"],
      })),
    }));
    const result = await cli(["run", "--contract", path, "--profile", "calibration/profile/frozen-profile-v1.json",
      "--obligations", obligations, "--url", String(page.url), "--state", "origin,end,guarded", "--viewport", "768x720,375x812", "--out", out]);
    expect(result.code, result.stderr).toBeLessThan(2);
    const summary = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
    if (!summary.ok) throw Error(summary.error.message);
    const { rows, captures, collection_failures } = summary.value;
    expect(collection_failures).toEqual([]);
    expect(captures).toHaveLength(6);
    for (const width of [768, 375]) {
      const shot = (state: string) => captures.find(c => c.state_id === state && c.viewport.w === width)!.screenshot_sha256;
      expect(shot("origin")).not.toBe(shot("end"));
      expect(shot("guarded")).toBe(shot(width === 768 ? "end" : "origin"));
    }
    expect(rows.map(r => [r.contract.source_obligation_id, r.status]).sort()).toEqual([["LIST:NARROW", "pass"], ["LIST:WIDE", "pass"]]);
  } finally {
    page.stop(true);
  }
}, 30000);

test("check resolves nested imports once relative to each file and refuses missing or cyclic imports before launch", async () => {
  const before = cliBrowserLaunches();
  const entry = join(demoDir, "import-case.dvl");
  const shared = join(demoDir, "shared.dvl");
  const dir = mkdtempSync(join(demoDir, "lib-"));
  const child = dir.slice(demoDir.length);
  writeFileSync(entry, demo + '\n@import ".' + child + '/setup.dvl";\n@import "./shared.dvl";\n');
  writeFileSync(join(dir, "setup.dvl"), `@dvl 2;
@import "../shared.dvl";
@targets within app { first submit: button; }
@setup start { click: submit; }
@prepare default { use: start; }`);
  const args = ["--contract", entry, ...inputs.slice(2)];
  const missing = await cli(["check", ...args]);
  expect(missing.code).toBe(2);
  expect(missing.stderr).toContain("setup.dvl");
  writeFileSync(shared, '@dvl 2;\n@import "./import-case.dvl";\n');
  expect((await cli(["check", ...args])).stderr).toContain("cycle");
  writeFileSync(shared, "@dvl 2;\n@selectors { app: main; }\n" + mapping);
  const compiled = await cli(["compile", ...args]);
  expect(compiled.stderr).toBe("");
  expect(JSON.parse(compiled.stdout).setup[0].steps[0].target).toEqual({ locator: "main button", first: true });
  writeFileSync(shared, "@dvl 2;\n@selectors { app: form; }\n" + mapping);
  expect(JSON.parse((await cli(["compile", ...args])).stdout).setup[0].steps[0].target.locator).toBe("form button");
  expect(cliBrowserLaunches()).toBe(before);
});

test("compiled matrices govern preflight and reject unreachable evidence before launching Chromium", async () => {
  const before = cliBrowserLaunches();
  const path = join(demoDir, "matrix.dvl");
  const args = ["--contract", path, ...inputs.slice(2)];
  writeFileSync(path, controls + "\n@matrix { transition-only: advanced; viewports: 375x812; }");
  const plan = await cli(["check", ...args]);
  expect(plan.code, plan.stderr).toBe(0);
  expect(JSON.parse(plan.stdout)).toMatchObject({ captures: 1, transitions: 1 });
  const override = await cli(["check", ...args, "--viewport", "375x812,390x820"]);
  expect(JSON.parse(override.stdout)).toMatchObject({ captures: 2, transitions: 2 });
  writeFileSync(path, controls + "\n@matrix { enter: advanced; }");
  expect((await cli(["compile", ...args])).stderr).toContain("omits required entry default");
  writeFileSync(path, controls + "\n@matrix { transition-only: advanced; viewports: 1280x720; }");
  expect((await cli(["check", ...args])).stderr).toContain("no planned transition");
  expect(cliBrowserLaunches()).toBe(before);
});

for (const [dimension, scope, omission] of [
  ["state", { state: "default,extra" }, "entry extra"],
  ["layout", { viewport: "both" }, "layout desktop"],
] as const) {
  test("a declared matrix cannot hide a missing rule for a required " + dimension, async () => {
    const before = cliBrowserLaunches();
    const path = join(demoDir, dimension + ".dvl");
    const ledger = join(demoDir, dimension + ".json");
    // The touch target obligation grew, but the author has only written the original checks.
    const obligations = JSON.parse(readFileSync("calibration/inputs/obligations.json", "utf8"));
    const target = obligations.obligations.find((o: { source_obligation_id: string }) => o.source_obligation_id === "DSB-9200:C11");
    Object.assign(target.applicability, scope);
    writeFileSync(ledger, JSON.stringify(obligations));
    const args = ["--contract", path, "--profile", inputs[3]!, "--obligations", ledger];
    const source = controls + "\n@scene extra { navigate: faithful; confirm: control count 1; }\n";
    writeFileSync(path, source + "@matrix { enter: default; viewports: 375x812; }");
    const invalid = await cli(["check", ...args]);
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain("matrix omits required " + omission);
    writeFileSync(path, source + "@matrix { enter: default extra; viewports: 375x812 1280x720; }");
    const full = await cli(["check", ...args]);
    expect(full.code, full.stderr).toBe(0);
    expect(JSON.parse(full.stdout).captures).toBe(4);
    const focus = await cli(["check", ...args, ...cell]);
    expect(focus.code, focus.stderr).toBe(0);
    expect(JSON.parse(focus.stdout).captures).toBe(1);
    if (dimension === "layout") {
      // A desktop capture derived from the rules also opens the desktop row.
      const derived = source.replace("profile:", "widths: 375 767 768 1280; profile:").replace("where: mobile", "where: all");
      writeFileSync(path, derived + "@matrix { enter: default; viewports: 375x812; }");
      const result = await cli(["check", ...args]);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).plan.states[0].captures.map((c: { viewport: { w: number } }) => c.viewport.w)).toEqual([375, 1280]);
    }
    expect(cliBrowserLaunches()).toBe(before);
  });
}

test("a compound review needs its bound states unless the ledger routes its screenshots explicitly", async () => {
  const path = join(demoDir, "review.dvl");
  const ledger = join(demoDir, "review.json");
  const args = ["--contract", path, "--profile", inputs[3]!, "--obligations", ledger];
  const obligations = JSON.parse(readFileSync("calibration/inputs/obligations.json", "utf8"));
  obligations.obligations.push({
    ...obligations.obligations[0], source_obligation_id: "review", verifier_kinds: ["rendered"],
    applicability: { ...obligations.obligations[0].applicability, state: "default,extra" },
  });
  writeFileSync(path, controls + `
@defaults { state-entry: per-layout; }
@scene extra { navigate: faithful; confirm: control count 1; }
@matrix { enter: default; }`);
  writeFileSync(ledger, JSON.stringify(obligations));
  const missing = await cli(["check", ...args]);
  expect(missing.stderr).toContain("matrix omits required entry extra for review");
  const route = { obligation_id: "review", fixture_id: "faithful", binding_states: ["default"] };
  writeFileSync(ledger, JSON.stringify({ ...obligations, review_evidence_routes: [route] }));
  const routed = await cli(["check", ...args]);
  expect(routed.code, routed.stderr).toBe(0);
});

test("a direct run uses DVL dimensions without authorizing embedded scripts", async () => {
  const path = join(demoDir, "entry.dvl");
  writeFileSync(path, inlineControls + defects + "\n@matrix { transition-only: advanced; viewports: 375x812; defects: inline; }");
  const out = join(demoDir, "entry-run");
  const run = await cli(["run", "--contract", path, ...inputs.slice(2), "--fixture", "faithful", "--out", out]);
  expect(run.stderr).toContain("2 inline defects skipped");
  const summary = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!summary.ok) throw Error(summary.error.message);
  expect(summary.value.captures).toMatchObject([{ state_id: "default", viewport: { w: 375, h: 812 } }]);
  expect(summary.value.rows.map(r => r.status)).toEqual(Array(5).fill("pass"));
  expect(summary.value.edit_check).toBeUndefined();
}, 30000);

test("typed changes drive real defect checks, including the inactive side of a media condition", async () => {
  const out = join(demoDir, "typed");
  const path = join(demoDir, "typed.dvl");
  writeFileSync(path, inlineControls + `
@defect too-small for C11 in default {
  builds: "Short button on mobile";
  @media (max-width: 767px) { control { height: 10px; min-height: 0; } }
}
@defect inactive for C11 in default {
  builds: "Outside the measured width";
  @media (max-width: 320px) { control { height: 10px; min-height: 0; } }
}
@defect wrong-answer for C18 in default {
  builds: "The answer changed";
  answer { text: "Incorrect."; }
}
`);
  const result = await cli(["run", "--contract", path, ...inlineArgs.slice(2), ...cell,
    "--fixture", "faithful", "--out", out, "--edits", "@inline"]);
  expect(result.code).toBe(1);
  const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!decoded.ok) throw Error(decoded.error.message);
  expect(decoded.value.rows.every(r => r.status === "pass")).toBeTrue();
  expect(decoded.value.edit_check?.entries.map(entry => [entry.edit_id, entry.outcome]))
    .toEqual([["too-small", "caught"], ["inactive", "broken"], ["wrong-answer", "caught"]]);
  expect(decoded.value.edit_check?.entries[1]?.error).toContain("changed nothing");
}, 30000);

test("hover at a second width cannot count removing a surviving sibling as a caught defect", async () => {
  const path = join(demoDir, "hover.dvl");
  const obligations = join(demoDir, "hover.json");
  const out = join(demoDir, "hover");
  // The fixture has four 44px rows. One removal still satisfies the bound. Only a second removal can fail it.
  writeFileSync(path, `@dvl 2;
@contract calibration-controls 1 {
  source: TARGET r1;
  profile: sample 1;
  evidence: fixture-based;
  consumer: calibration;
}
@state hovered {
  @rule sequence-has-three HEIGHT [mobile] { sequence { height: >= 132px; } }
}

@binding calibration-controls-binding for calibration {
  inventory: main;
  readiness: fonts-raf2-stable:v1 5000ms;
}
@bind {
  control: button[data-subject="control"];
  here: [data-subject="sequence"]:hover;
  pointed: .sequence-row:hover;
  grouped: :is(.sequence-row:hover, .other-row);
  first: .sequence-row:first-child;
  anchored: [data-subject="sequence-row-0"];
  sequence: [data-subject="sequence"];
}
@scene default { navigate: faithful; confirm: control count 1; }
@scene hovered { navigate: faithful; confirm: here count 1; }
@action point { hover: sequence; to: hovered; }

@defect positional for HEIGHT in hovered {
  builds: "Only the first row is removed";
  first { remove: true; }
}
@defect stable for HEIGHT in hovered {
  builds: "Only the first row is removed";
  anchored { remove: true; }
}
@defect pointer for HEIGHT in hovered {
  builds: "Remove just the row beneath the pointer";
  pointed { remove: true; }
}
@defect grouped-remove for HEIGHT in hovered {
  builds: "Remove the hovered row by a grouped selector";
  grouped { remove: true; }
}
@defect grouped-text for HEIGHT in hovered {
  builds: "Replace the text of the hovered row";
  grouped { text: "wrong"; }
}
@defect grouped-attributes for HEIGHT in hovered {
  builds: "Remove the hovered row styling";
  grouped { class: "plain"; }
}
@defect hover-style for HEIGHT in hovered {
  builds: "Change the color on hover without changing the row height";
  sequence:hover { color: #112233; }
}
`);
  writeFileSync(obligations, JSON.stringify({
    schema_version: "1", ledger_ref: "hover",
    obligations: [{
      source_obligation_id: "TARGET:HEIGHT", source_revision: "r1", complete_meaning: "At least three rows remain",
      applicability: { consumer: "calibration", surface: "sequence", state: "hovered", where: "mobile" },
      verifier_kinds: ["measure"],
    }],
  }));
  const result = await cli(["run", "--contract", path, ...inputs.slice(2, -2), "--obligations", obligations,
    "--state", "hovered", "--viewport", "375x812,320x812", "--fixture", "faithful", "--out", out, "--edits", "@inline"]);
  expect(result.code, result.stderr).toBe(1);
  const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!decoded.ok) throw Error(decoded.error.message);
  expect(decoded.value.rows).toMatchObject([{ status: "pass" }]);
  expect(decoded.value.captures.map(c => [c.state_id, c.viewport.w, c.confirmed])).toEqual([
    ["hovered", 375, true], ["hovered", 320, true],
  ]);
  const check = decoded.value.edit_check;
  // Hover can move to a surviving row only after layout, even when an immediate selector read finds nothing.
  expect(check?.entries.map(entry => [entry.edit_id, entry.outcome])).toEqual([
    ["positional", "broken"], ["stable", "missed"], ["pointer", "broken"],
    ["grouped-remove", "broken"], ["grouped-text", "broken"], ["grouped-attributes", "broken"],
    ["hover-style", "missed"],
  ]);
  for (const [edit, subject] of [
    ["positional", "first"], ["pointer", "pointed"], ["grouped-remove", "grouped"],
    ["grouped-text", "grouped"], ["grouped-attributes", "grouped"],
  ] as const) {
    const entry = check?.entries.find(entry => entry.edit_id === edit);
    expect(entry?.error).toContain(subject);
    expect(entry?.failing).toBeUndefined();
  }
  expect(check?.counts).toEqual({ caught: 0, broken: 5, missed: 2, uncovered: 1 });
  expect(check?.uncovered).toEqual([{ rule_id: "sequence-has-three", claim: "rule" }]);
}, 30000);

test("check warns about overlapping action witnesses while keeping the destination strict", async () => {
  const path = join(demoDir, "action-proof.dvl");
  writeFileSync(path, controls.replace("@state default {", "@state advanced { fixture: faithful;")
    .replace('answer: [data-subject=', 'answer: body.advanced [data-subject=')
    .replace('confirm: body attribute class "advanced"', 'confirm: answer text "The browser holds the token."'));
  const result = await cli(["check", "--contract", path, ...inputs.slice(2)]);
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).authoring_hints).toContainEqual({
    kind: "action-text-confirmation",
    suggestion: expect.stringMatching(/answer-region-text.*advanced.*confirm answer text.*independent/),
  });
  const obligations = join(demoDir, "action-proof.json");
  const matrix = JSON.parse(readFileSync("calibration/inputs/obligations.json", "utf8"));
  for (const clause of matrix.obligations) {
    if (!["DSB-9200:C19", "DSB-9200:C25"].includes(clause.source_obligation_id)) clause.applicability.state = "advanced";
  }
  writeFileSync(obligations, JSON.stringify(matrix));
  const out = join(demoDir, "action-proof");
  const run = await cli(["run", "--contract", path, ...inputs.slice(2, -2), "--obligations", obligations,
    "--state", "default,advanced", "--viewport", "375x812", "--fixture", "faithful", "--out", out]);
  const summary = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
  if (!summary.ok) throw Error(summary.error.message);
  expect(summary.value.run_diagnostics).toContainEqual(expect.objectContaining({ code: "action-text-confirmation", severity: "warning" }));
  expect(run.code, run.stdout + run.stderr).toBe(0);
  expect(summary.value.collection_failures).toEqual([]);

  // The same answer is already visible before the click if we omit its state selector.
  writeFileSync(path, readFileSync(path, "utf8").replace("body.advanced ", ""));
  const stale = join(demoDir, "stale-action-proof");
  const blocked = await cli(["run", "--contract", path, ...inputs.slice(2, -2), "--obligations", obligations,
    "--state", "default,advanced", "--viewport", "375x812", "--fixture", "faithful", "--out", stale]);
  const failed = decodeRunSummary(JSON.parse(readFileSync(join(stale, "design-verify.json"), "utf8")));
  if (!failed.ok) throw Error(failed.error.message);
  expect(blocked.code, blocked.stdout + blocked.stderr).toBe(1);
  for (const state_id of ["advanced", "default|advance"]) {
    expect(failed.value.collection_failures).toContainEqual(expect.objectContaining({
      state_id, reason: "state-unreachable", detail: expect.stringContaining("before action"),
    }));
  }
}, 30000);

test("check lists approved references and still shows replacements for stale edits", async () => {
  const ledger = JSON.parse(readFileSync("calibration/inputs/obligations.json", "utf8"));
  const row = ledger.obligations.find((item: { source_obligation_id: string }) => item.source_obligation_id === "DSB-9200:C5");
  row.wrong_builds = ["The button shrinks."];
  const path = join(demoDir, "examples.json");
  writeFileSync(path, JSON.stringify(ledger));
  const contract = join(demoDir, "examples.dvl");
  const check = () => cli(["check", "--contract", contract, ...inputs.slice(2, -1), path, ...cell]);
  writeFileSync(contract, demo + mapping);
  const plan = await check();
  expect(plan.code, plan.stderr).toBe(0);
  const [example] = JSON.parse(plan.stdout).failure_examples;
  expect(example.builds).toBe("The button shrinks.");
  expect(example.reference).toMatch(/^example\([0-9a-f]{12}\)$/);
  writeFileSync(contract, demo + mapping + "\n@defect small for C5 in default { builds: example(ffffffffffff); control { height: 20px; } }");
  const stale = await check();
  expect(stale.code).toBe(2);
  expect(stale.stderr).toContain(example.reference);
  row.reading = "  - Wrong builds:\n    - Another example.";
  writeFileSync(path, JSON.stringify(ledger));
  writeFileSync(contract, demo + mapping);
  const conflict = await check();
  expect(conflict.code).toBe(0);
  expect(JSON.parse(conflict.stdout).example_diagnostics).toEqual(["DSB-9200:C5: conflicting Wrong builds lists"]);
});

test("check shows pinned defect references and all broken changes in one pass", async () => {
  const edits = join(demoDir, "errors.dvl");
  const good = await cli(["check", ...inputs, ...cell]);
  expect(JSON.parse(good.stdout).probe_claims["control-height-min"]).toMatchObject({ line: 12, claims: ["rule"] });
  expect(JSON.parse(good.stdout).defect_targets).toContainEqual(expect.objectContaining({ cite: "C5@sample-v1", states: ["default"] }));
  writeFileSync(edits, `@dvl 2;
@defects for calibration-controls;
@defect first for C5 in default { builds: "Wrong color"; control { color: #fff; } }
@defect other for C11@r1 in default { builds: "Wrong height"; control { heigth: 30px; pointer: none; } }
@defect third for C11 in default { builds: "Wrong width"; control { wdith: 10px; } }`);
  const bad = await cli(["check", ...inputs, ...cell, "--edits", edits]);
  expect(bad.code).toBe(2);
  expect(bad.stderr).not.toContain("first:");
  expect(bad.stderr).toContain("third:");
  expect(bad.stderr).toContain("heigth");
  expect(bad.stderr).toContain("pointer: none");
});

test("a partial focus ID points to the full names without choosing or launching", async () => {
  const before = cliBrowserLaunches();
  const result = await cli(["focus", ...inputs, ...cell, "--fixture", "faithful", "--rule", "control"]);
  expect(result.code).toBe(5);
  expect(result.stderr).toContain("control-height-min");
  expect(result.stderr).toContain("control-type");
  expect(cliBrowserLaunches()).toBe(before);
});

test("an invalid edit list preserves the clean failure and its DVL line", bounded(async () => {
  const edits = join(demoDir, "empty.dvl");
  writeFileSync(edits, "@dvl 2; @defects for calibration-controls;");
  const run = await cli(["run", ...inputs, ...cell, "--fixture", "transformed", "--edits", edits,
    "--out", join(demoDir, "bad-list")]);
  expect(run.code).toBe(2);
  expect(run.stdout).toContain("edit check invalid");
  expect(run.stdout).toMatch(/:12 control-height-min .*outside the range/);
}));

test("check reports singular uses of plural bindings and their fixture context without launching a browser", async () => {
  const path = join(demoDir, "inventory.dvl");
  writeFileSync(path, demo + mapping.replace("  control:", "  every control:"));
  const before = cliBrowserLaunches();
  const result = await cli(["check", "--contract", path, ...inputs.slice(2), ...cell]);
  expect(result.code, result.stderr).toBe(0);
  const plan = JSON.parse(result.stdout);
  expect(plan.authoring_hints).toContainEqual(expect.objectContaining({ kind: "singular-use", subject: "control", suggestion: expect.stringContaining("@within") }));
  expect(plan.fixture_inventory.subjects).toContainEqual(expect.objectContaining({ name: "control", matches: "at-least-one" }));
  expect(cliBrowserLaunches()).toBe(before);
});

test("vocabulary works before design rules exist and distinguishes existing names from unbound hooks", async () => {
  const path = join(demoDir, "prior.dvl");
  writeFileSync(path, header + mapping);
  const result = await cli(["vocabulary", "--contract", path, "--subjects", "control,unbound"]);
  expect(result.code, result.stderr).toBe(0);
  const values = JSON.parse(result.stdout);
  expect(values).toMatchObject({
    authoritative: false, bound: [{ name: "control", matches: "one" }], missing: ["unbound"],
  });
  expect(values.actions).toContainEqual({ name: "advance", destination: "advanced" });
  expect((await cli(["vocabulary", "--contract", path, "--subjects", "control,bad!"])).code).toBe(5);
});

test("opt-in fixture tree is advisory, omits text and never replaces measurements", async () => {
  const saved = process.env["DVL_TREE"];
  try {
    process.env["DVL_TREE"] = "control";
    const r = await cli(["inspect", ...inputs, ...cell, "--fixture", "faithful", "--rule", "control-height-min"]);
    expect(r.code, r.stderr).toBe(0);
    const preview = JSON.parse(r.stdout);
    expect(preview.authoritative).toBe(false);
    expect(preview.trees).toMatchObject([{ state: "default", matches: 1, truncated: false, subject: "control" }]);
    expect(preview.trees[0].nodes[0]).toEqual({ tag: "button", parent: null });
    expect(preview.measurements[0].observed["rect.height"]).toBe(44);
    process.env["DVL_TREE"] = "unbound";
    expect((await cli(["inspect", ...inputs, ...cell, "--fixture", "faithful"])).code).toBe(5);
  } finally {
    if (saved === undefined) delete process.env["DVL_TREE"];
    else process.env["DVL_TREE"] = saved;
  }
});

test("authoring context separates aliases and hooks from bound subjects and keeps selector values private", async () => {
  const path = join(demoDir, "context.dvl");
  const brief = join(demoDir, "brief.md");
  writeFileSync(path, header + mapping +
    "\n@selectors { conversation: #private; }\n@attributes { hook: data-design-subject; }");
  writeFileSync(brief, "Both surfaces must fit.");
  const args = ["vocabulary", "--contract", path, "--subjects", "control,surfaces"];
  const index = await cli(args);
  expect(JSON.parse(index.stdout)).toMatchObject({ selectors: ["conversation"], attributes: ["hook"] });
  const packet = await cli([...args, "--brief", brief]);
  expect(packet.code, packet.stderr).toBe(0);
  for (const part of ["Both surfaces must fit.", ":ref(conversation)", "@hook(NAME)", "control (one)", "Missing bindings: surfaces", "@rows", "content-order", "movement: unchanged"])
    expect(packet.stdout).toContain(part);
  expect(packet.stdout).not.toContain("#private");
  writeFileSync(brief, " ");
  expect((await cli([...args, "--brief", brief])).code).not.toBe(0);
});

test("a rejected advisory locator leaves the measured preview intact", bounded(async () => {
  const saved = process.env["DVL_TREE"];
  const diagnostic = spyOn(inventory, "inspectTree").mockRejectedValue(new Error("fixture tree transport closed"));
  try {
    process.env["DVL_TREE"] = "control";
    const r = await cli(["inspect", ...inputs, ...cell, "--fixture", "faithful", "--rule", "control-height-min"]);
    expect(diagnostic).toHaveBeenCalledTimes(1);
    expect(r.code, r.stderr + r.stdout).toBe(0);
    const preview = JSON.parse(r.stdout);
    expect(preview.tree_unavailable).toBe(true);
    expect(preview.measurements[0].observed["rect.height"]).toBe(44);
    expect(preview.collection_failures).toEqual([]);
  } finally {
    diagnostic.mockRestore();
    if (saved === undefined) delete process.env["DVL_TREE"];
    else process.env["DVL_TREE"] = saved;
  }
}));

test("a drafting packet states the evidence kinds from its independent obligation list", async () => {
  const path = join(demoDir, "routes.md");
  writeFileSync(path, "Check the button.");
  const r = await cli(["vocabulary", "--contract", demoPath, "--brief", path, "--obligations", "calibration/inputs/obligations.json"]);
  expect(r.code, r.stderr).toBe(0);
  expect(r.stdout).toContain("DSB-9200:C11 (measure)");
  expect((await cli(["vocabulary", "--contract", demoPath, "--obligations", path])).code).toBe(2);
});
