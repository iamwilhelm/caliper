import { compileFixture } from "../test-binding";
import { expect, test } from "bun:test";
import { readInputs, specialize } from "../dvl/program";
import { controlsBinding, controlsObligations, SAMPLE_REV, moduleScriptBinding, moduleScriptObligations, moduleHealthyRules, profileV1, programFor, workerOutcomesBinding, workerOutcomesObligations, WORKER_OUTCOMES_STATES } from "../test-support";
import { batchFor, fieldsFor } from "./batch";

const mobile = { w: 375, h: 812 };
const transition = { from: "default", action_id: "advance", to: "advanced" };
const compile = (rules: string, dimensions = "") => {
  const source = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
  ${dimensions}
}
${rules}`;
  const result = compileFixture(source, { binding: controlsBinding(), obligations: controlsObligations(), profile: profileV1() });
  if (!result.ok) throw Error(result.error);
  expect(result.value.refusals).toEqual([]);
  expect(result.value.problems).toEqual([]);
  return result.value;
};

test("two measurements share a rect at each observed size and respect the cited clause's narrower layout", () => {
  const program = compile(`@state default {
  @rule height C5 { control { height: >= 44px; } }
}
@state default {
  width: by-width;
  text-size: by-size;
  @rule width C5 { control { width: >= 44px; } }
}`, `widths: 375 767 768 1280; text-sizes: 16 20;`);
  const [height, width] = program.claims;
  expect(height!.instruction).not.toBe(width!.instruction);
  expect(readInputs(program, height!.instruction)).toEqual(readInputs(program, width!.instruction));
  const extra = batchFor(program, "default", { w: 767, h: 812 }, 20);
  expect(extra.text_size_px).toBe(20);
  expect(extra.instructions).toContain(readInputs(program, height!.instruction)[0]!.instruction);
  expect(extra.fields).toEqual({ control: ["rect", "resolved_count"] });
  expect(fieldsFor(program, "default", { w: 768, h: 812 }, 20)).toEqual({ control: ["resolved_count"] });
  expect(fieldsFor(program, "advanced", mobile, 16)).toEqual({ body: ["attribute:class"] });
});

test("transition snapshots retain state scopes and read post-action styles only on the destination", () => {
  const program = compile(`@state default {
  within: body 1;
  @rule height C5 { control { height: >= 44px; } }
}
@from default after advance {
  @rule color C5 [measure] { answer { color: #123456; } }
}`);
  const ordinary = fieldsFor(program, "default", mobile, 16);
  expect(ordinary).toEqual({ control: ["rect", "resolved_count"], body: ["scope"] });
  const before = fieldsFor(program, "default", mobile, 16, { transition, side: "before" });
  const after = fieldsFor(program, "advanced", mobile, 16, { transition, side: "after" });
  expect(before).toEqual({ ...ordinary, answer: ["resolved_count"] });
  expect(after).toEqual({ body: ["attribute:class"], answer: ["color"] });
  expect(fieldsFor(program, "default", mobile, 16, { transition: { ...transition, action_id: "other" }, side: "before" })).toEqual(ordinary);
});

test("paired state reads and transition reads retain separate identities at matching dimensions", () => {
  const program = compile(`@state default {
  @rule mirror C5 { @same-as answer { state: advanced; } }
}
@from default after advance {
  fixture: faithful;
  @rule still C5 [measure] { answer { height: unchanged; } }
}`);
  const reads = program.claims.flatMap(claim => readInputs(program, claim.instruction)).filter(r => r.field === "rect");
  expect(new Set(reads.map(r => r.instruction))).toHaveLength(4);
  const ids = (batch: ReturnType<typeof batchFor>) => reads.filter(r => batch.instructions.includes(r.instruction)).map(r => r.side).sort();
  expect(ids(batchFor(program, "default", mobile, 16))).toEqual(["single"]);
  expect(ids(batchFor(program, "advanced", mobile, 16))).toEqual(["other"]);
  expect(ids(batchFor(program, "default", mobile, 16, { transition, side: "before" }))).toEqual(["before", "single"]);
  expect(ids(batchFor(program, "advanced", mobile, 16, { transition, side: "after" }))).toEqual(["after", "other"]);
});

test("outcome classification keeps mandatory reads independently of the focused assertions", () => {
  const module = programFor(moduleHealthyRules(), { binding: moduleScriptBinding(), obligations: moduleScriptObligations() });
  const focused = fieldsFor(specialize(module, () => false), "healthy", mobile, 16);
  expect(focused["rendered-face"]).toEqual(["drawn_marks", "show"]);
  expect(focused["error-face"]).toEqual(["resolved_count"]);
  expect(focused["error-p"]).toEqual(["rendered_text"]);
  const worker = programFor([], { binding: workerOutcomesBinding(), obligations: workerOutcomesObligations() });
  expect(fieldsFor(worker, WORKER_OUTCOMES_STATES.healthy, mobile, 16)["rendered-face"]).toEqual(["show"]);
  expect(fieldsFor(worker, WORKER_OUTCOMES_STATES.rejection, mobile, 16)["error-face"]).toEqual(["show"]);
  expect(fieldsFor(worker, WORKER_OUTCOMES_STATES.invalid, mobile, 16)["error-face"]).toEqual(["resolved_count"]);
});
