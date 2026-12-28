// Tests construct typed variants of a case. Exercise the real DVL
// boundary for each variant, including ones deliberately invalid at preflight.
import { SetupStepKind, type Binding, type Confirmation, type SetupStep, type VisiblePredicate } from "./schema/binding-schema";
import { compileDvl } from "./dvl/compile";
import { prepareRun } from "./evaluate/prepare-run";

const quote = (s: string) => /[\s"{}:;()]/.test(s) || !s || s === "within" || s === "=" ? JSON.stringify(s) : s;

function confirm(c: Confirmation) {
  return "confirm: " + quote(c.subject) + " " + ("count" in c ? "count " + c.count
    : "text" in c ? "text " + JSON.stringify(c.text) : "attribute " + quote(c.attribute) + " " + JSON.stringify(c.equals));
}

function predicate({ subject, observation }: VisiblePredicate) {
  return quote(subject) + " " + ("property" in observation ? "style " + observation.property : "text") + " " + JSON.stringify(observation.equals);
}

function step(s: SetupStep) {
  switch (s.kind) {
    case SetupStepKind.Scroll: return "scroll: " + quote(s.subject) + " " + s.dy + (s.dx === undefined ? "" : " " + s.dx);
    case SetupStepKind.Viewport: return "viewport: " + s.w + " " + s.h;
    case SetupStepKind.Navigate: return "navigate: " + quote(s.fixture_id);
    case SetupStepKind.Harness: return "harness: " + quote(s.harness_id);
    case SetupStepKind.Fault: return "fault: " + quote(s.trigger_id);
    case SetupStepKind.DataChange: return "data-change: " + quote(s.change_id);
  }
}

export function withBinding(source: string, input: unknown): string {
  const b = input as Binding;
  const policy = (s: Binding["states"][number]) => "readiness: " + s.readiness.policy_id + " " + s.readiness.timeout_ms + "ms";
  const common = policy(b.states[0]!);
  const lines = [source, "@binding " + quote(b.binding_id) + " for " + quote(b.consumer_id) + " {",
    "  inventory: " + b.native_control_inventory.scope_locator + ";", "  " + common + ";"];
  if (b.state_entry) lines.push("  state-entry: " + b.state_entry + ";");
  if (b.observed_assets?.length === 0) lines.push("  assets: none;");
  if (b.fault_triggers?.length === 0) lines.push("  triggers: none;");
  lines.push("}");
  if (b.scenario_readiness) lines.push("@scenario-ready { timeout: " + b.scenario_readiness.timeout_ms + "ms; " + confirm(b.scenario_readiness.confirmation) + "; }");
  for (const a of b.observed_assets ?? [])
    lines.push("@asset " + quote(a.asset_id) + " { url: " + JSON.stringify(a.url_pattern) + ";" + (a.boundary ? " boundary: " + a.boundary + ";" : "") + " }");
  for (const t of b.fault_triggers ?? [])
    lines.push("@trigger " + quote(t.trigger_id) + " { fault: " + t.fault_kind + "; mechanism: " + t.mechanism +
      "; url: " + JSON.stringify(t.url_pattern) + ";" + (t.message !== undefined ? " message: " + JSON.stringify(t.message) + ";" : "") + " }");
  lines.push("@bind {");
  for (const s of b.subjects) {
    const card = s.expected_cardinality;
    const key = s.key ? " key " + [s.key.table, ...s.key.field].map(quote).join(" ") : "";
    const count = card.kind === "at-least-one" ? "every" : card.kind + ("n" in card ? " " + card.n : "");
    lines.push("  " + count + " " + quote(s.semantic_id) + key + ": " + s.locator + ";");
  }
  lines.push("}");
  for (const s of b.states) {
    lines.push("@scene " + quote(s.state_id) + " {");
    for (const op of s.setup) lines.push("  " + step(op) + ";");
    if (policy(s) !== common) lines.push("  " + policy(s) + ";");
    if (s.capture_subject) lines.push("  capture: " + quote(s.capture_subject) + ";");
    lines.push("  " + confirm(s.confirmation) + ";", "}");
  }
  if (b.actions.length) lines.push("");
  for (const { action_id, action: a, expected_after_state, response: r } of b.actions) {
    const operation = a.kind === "keys" ? quote(a.keys) + (a.subject ? " on " + quote(a.subject) : "") : quote(a.subject);
    const offset = a.kind === "click" && a.position ? " at " + a.position.x + "px " + a.position.y + "px" : "";
    lines.push("@action " + quote(action_id) + " {", "  " + a.kind + ": " + operation + offset + ";", "  to: " + quote(expected_after_state) + ";");
    if (r?.kind === "native-suppressed") lines.push("  native-suppressed: " + quote(r.unchanged_state) + ";");
    if (r?.kind === "immediate") lines.push("  immediate: " + predicate(r.visible) + ";");
    if (r?.kind === "async") lines.push("  pending: " + predicate(r.pending) + ";", "  complete: " + predicate(r.complete) + " within " + r.completion_timeout_ms + "ms;");
    lines.push("}");
  }
  return lines.join("\n") + "\n";
}

// Tests that construct a variant must exercise the same parser as files do.
export function compileFixture(dvl: string, input: Parameters<typeof compileDvl>[1] & { binding?: Binding }) {
  const { binding, ...env } = input;
  return compileDvl(binding ? withBinding(dvl, binding) : dvl, env);
}

export function prepareFixture(input: Parameters<typeof prepareRun>[0] & { binding?: Binding }) {
  const { dvl, binding, ...env } = input;
  return prepareRun({ ...env, dvl: binding ? withBinding(dvl, binding) : dvl });
}
