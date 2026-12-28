import { readBindingFile } from "../../../workflow/dvl-source";
// proves SIS-1341:AC4 (R7 fault-trigger declaration; R8 trigger as a setup step) / SIS-1341:AC3 (observed assets, KTD5)
//        ADR-0094:D5 (a state includes the fault BY DECLARATION or not at all; amended by ADR-0092:D1) / R7 / R8 / KTD1 / KTD2
// A binding still LOCATES and never judges (R8): a fault trigger is data (kind, mechanism, URL pattern,
// message) and the engine generates the stub script from it — no `function`/`=>` token can enter the binding.
// Plausible violators: a decoder that accepts a `script` on the trigger (the predicate leak in a new coat);
// a `fault` step that carries the mechanism inline instead of naming a declared trigger; a fault kind outside
// the closed set (`layout-crash`).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { controlsBinding, faultStep, faultTrigger, stallTrigger, without, workerOutcomesBinding } from "../test-support";
import { decodeBinding, SetupStepKind } from "./binding-schema";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const errorOf = (input: unknown) => {
  const res = decodeBinding(input);
  if (res.ok) throw new Error("expected a decode failure");
  return res.error;
};

describe("binding-schema — fault triggers and observed assets are declared data (R7 / KTD2 / KTD5)", () => {
  test("the worker-outcomes binding decodes with two triggers, one observed asset, and a `fault` step on each fault state", () => {
    const res = decodeBinding(plain(workerOutcomesBinding()));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.fault_triggers?.map((t) => [t.trigger_id, t.fault_kind, t.mechanism])).toEqual([
      ["reject", "layout-rejection", "route-fulfill-stub"],
      ["stall", "layout-timeout", "route-abort"],
    ]);
    expect(res.value.observed_assets).toEqual([{ asset_id: "layout-worker", url_pattern: "**/layout-worker.js" }]);
    const rejection = res.value.states.find((s) => s.state_id === "induced-layout-rejection")!;
    expect(rejection.setup).toContainEqual({ kind: "fault", trigger_id: "reject" });
    expect(res.value.states.find((s) => s.state_id === "healthy")!.setup.some((s) => s.kind === "fault")).toBe(false);
  });

  test("a binding WITHOUT fault_triggers / observed_assets still decodes (the frozen controls binding)", () => {
    expect(decodeBinding(plain(controlsBinding())).ok).toBe(true);
    const frozen = readBindingFile(join(import.meta.dir, "../../../calibration/inputs/controls.dvl"));
    expect(decodeBinding(frozen).ok).toBe(true);
  });

  test("SetupStepKind.Fault is the literal `fault` and the step carries ONLY a trigger_id (the mechanism lives on the declaration)", () => {
    expect(SetupStepKind.Fault as string).toBe("fault");
    expect(faultStep("reject")).toEqual({ kind: SetupStepKind.Fault, trigger_id: "reject" });
    const b = workerOutcomesBinding();
    // NOTE the excess `mechanism` key is rejected AT the step; the step sits at index 0 of its state's setup here.
    const inline = { ...b, states: b.states.map((s) => (s.state_id === "induced-layout-rejection" ? { ...s, setup: [{ kind: "fault", trigger_id: "reject", mechanism: "route-abort" }] } : s)) };
    expect(errorOf(plain(inline)).path).toMatch(/^states\.1\.setup\.0/);
  });

  test("a fault kind outside the closed set (`layout-crash`) fails decode at the kind path", () => {
    const b = workerOutcomesBinding({ fault_triggers: [faultTrigger({ fault_kind: "layout-crash" as never })] });
    expect(errorOf(plain(b)).path).toBe("fault_triggers.0.fault_kind");
  });

  test("a mechanism outside the closed set (`init-script-worker-throw`) fails decode — the historical crash is not declarable (KTD2)", () => {
    const b = workerOutcomesBinding({ fault_triggers: [faultTrigger({ mechanism: "init-script-worker-throw" as never })] });
    expect(errorOf(plain(b)).path).toBe("fault_triggers.0.mechanism");
  });

  test("a trigger carrying a `script` or `callback` is rejected — the engine generates the stub, the binding never authors it (R8 / FM-9)", () => {
    const script = workerOutcomesBinding({ fault_triggers: [{ ...faultTrigger(), script: "self.onmessage = () => {}" } as never] });
    expect(errorOf(plain(script)).path).toMatch(/^fault_triggers\.0/);
    const callback = workerOutcomesBinding({ fault_triggers: [{ ...faultTrigger(), callback: "() => true" } as never] });
    expect(errorOf(plain(callback)).path).toMatch(/^fault_triggers\.0/);
  });

  test("trigger_id and url_pattern are required non-empty strings; message is optional (route-abort carries none)", () => {
    expect(errorOf(plain(workerOutcomesBinding({ fault_triggers: [faultTrigger({ url_pattern: "" })] }))).path).toBe("fault_triggers.0.url_pattern");
    expect(errorOf(plain(workerOutcomesBinding({ fault_triggers: [without(faultTrigger(), "trigger_id") as never] }))).path).toBe("fault_triggers.0.trigger_id");
    expect(decodeBinding(plain(workerOutcomesBinding({ fault_triggers: [stallTrigger(), faultTrigger()] }))).ok).toBe(true);
  });

  test("an observed asset needs asset_id and a non-empty url_pattern", () => {
    expect(errorOf(plain(workerOutcomesBinding({ observed_assets: [{ asset_id: "layout-worker", url_pattern: "" }] }))).path).toBe("observed_assets.0.url_pattern");
    expect(errorOf(plain(workerOutcomesBinding({ observed_assets: [{ url_pattern: "**/x.js" }] as never }))).path).toBe("observed_assets.0.asset_id");
  });
});
