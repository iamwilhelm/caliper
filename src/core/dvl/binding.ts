import { APPLICATION_POLICY_ID, READINESS_POLICY_ID, type Binding } from "../schema/binding-schema";
import { SCHEMA_VERSION } from "../schema/decode";
import { validateBinding } from "../validate/binding-validate";
import { selectors } from "./selectors";
import type { Block } from "./source";
import { fail, type Line } from "./style";

export const bindingDeclaration = /^(binding|readiness|inventory|subject|state|action|state-entry|scenario-ready|asset|trigger|assets|triggers)(?:\s|$)/;

// Selectors are opaque CSS. Everything else is a word or a JSON string so a
// fixture, key segment or state can contain whitespace without changing arity.
function* tokens(line: Line) {
  const token = /("(?:[^"\\]|\\.)*"|[^\s"]+)(?:\s+|$)/y;
  while (token.lastIndex < line.text.length) {
    const raw = token.exec(line.text)?.[1] ?? fail(line, "malformed quoted string");
    const quoted = raw.startsWith('"');
    const end = token.lastIndex;
    let value: string;
    try {
      value = quoted ? JSON.parse(raw) : raw;
    } catch {
      fail(line, "invalid quoted string");
    }
    yield { value, quoted, end };
  }
}

export function words(line: Line) {
  return Array.from(tokens(line), token => token.value);
}

function timeout(line: Line, value?: string) {
  const ms = Number(/^([1-9]\d*)ms$/.exec(value ?? "")?.[1]);
  if (!Number.isSafeInteger(ms)) fail(line, "expected a positive timeout in ms for " + (line.text.startsWith("readiness ") ? "readiness" : "completion"));
  return ms;
}

function readiness(line: Line) {
  const [, policy_id, duration, extra] = words(line);
  if (extra !== undefined || (policy_id !== APPLICATION_POLICY_ID && policy_id !== READINESS_POLICY_ID))
    fail(line, "expected readiness: " + APPLICATION_POLICY_ID + " or " + READINESS_POLICY_ID + " followed by a positive timeout in ms");
  return { policy_id, timeout_ms: timeout(line, duration) };
}

function confirmation(line: Line) {
  const [, subject, kind, value, equals, extra] = words(line);
  if (extra === undefined && value !== undefined) {
    if (kind === "count" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && equals === undefined)
      return { subject, count: Number(value) };
    if (line.text.endsWith('"')) {
      if (kind === "text" && equals === undefined) return { subject, text: value };
      if (kind === "attribute" && equals !== undefined) return { subject, attribute: value, equals };
    }
  }
  fail(line, 'expected confirm: SUBJECT count N, text "value" or attribute NAME "value"');
}

function setupStep(line: Line) {
  const [kind, a, b, c, extra] = words(line);
  if (a && b === undefined) {
    if (kind === "navigate") return { kind, fixture_id: a };
    if (kind === "harness") return { kind, harness_id: a };
    if (kind === "fault") return { kind, trigger_id: a };
    if (kind === "data-change") return { kind, change_id: a };
  }
  if (kind === "viewport" && a && b && c === undefined && /^\d+$/.test(a) && /^\d+$/.test(b))
    return { kind, w: Number(a), h: Number(b) };
  if (kind === "scroll" && a && b && extra === undefined && c !== "")
    return { kind, subject: a, dy: Number(b), ...(c !== undefined && { dx: Number(c) }) };
  fail(line, "expected navigate, viewport, harness, fault, data-change, scroll, capture, readiness or confirm");
}

function state({ head, body }: Block, policy: ReturnType<typeof readiness>) {
  const [, state_id, extra] = words(head);
  if (!state_id || extra !== undefined) fail(head, "use @scene NAME { navigate: FIXTURE; confirm: SUBJECT count 1; }");
  const setup: unknown[] = [];
  let capture_subject, confirm, override;
  for (const line of body) {
    if (line.text.startsWith("confirm ")) {
      if (confirm) fail(line, "expected one confirm line per state");
      confirm = confirmation(line);
    } else if (line.text.startsWith("capture ")) {
      const parts = words(line);
      if (capture_subject || parts.length !== 2 || !parts[1]) fail(line, "expected a single capture: SUBJECT;");
      capture_subject = parts[1];
    } else if (line.text.startsWith("readiness ")) {
      if (override) fail(line, "duplicate readiness");
      override = readiness(line);
    } else setup.push(setupStep(line));
  }
  if (!confirm) fail(head, "expected one confirm line per state");
  return { state_id, setup, readiness: override ?? policy, confirmation: confirm, ...(capture_subject && { capture_subject }) };
}

function visible(line: Line, phase: string) {
  const [name, subject, kind, ...args] = words(line);
  const property = kind === "style" ? args.shift() : undefined;
  const equals = args.shift();
  const duration = phase === "complete" && args[0] === "within" && args.length === 2 ? timeout(line, args[1]) : undefined;
  if (name !== phase || !subject || (kind !== "style" && kind !== "text") || equals === undefined ||
    (phase === "complete" ? duration === undefined : args.length > 0))
    fail(line, "expected " + phase + ": SUBJECT text VALUE or style PROPERTY VALUE" + (phase === "complete" ? " within TIME" : ""));
  return { predicate: { subject, observation: { kind, ...(property && { property }), equals } }, duration };
}

function response(body: Line[]) {
  const [first, second, extra] = body;
  if (!first) return undefined;
  if (extra) fail(extra, "unexpected response declaration");
  if (second) {
    const pending = visible(first, "pending");
    const complete = visible(second, "complete");
    return { kind: "async", pending: pending.predicate, complete: complete.predicate, completion_timeout_ms: complete.duration };
  }
  const [kind, unchanged_state, rest] = words(first);
  if (kind === "native-suppressed" && unchanged_state && rest === undefined) return { kind, unchanged_state };
  return { kind: "immediate", visible: visible(first, "immediate").predicate };
}

function clickOffset(line: Line, token: string | undefined) {
  const offset = Number(/^(\d+)px$/.exec(token ?? "")?.[1]);
  if (!Number.isSafeInteger(offset)) fail(line, "expected click: SUBJECT at Xpx Ypx with non-negative integer offsets");
  return offset;
}

function action({ head, body }: Block) {
  const [, action_id, kind, value, ...args] = words(head);
  const on = kind === "keys" && args[0] === "on" ? args.splice(0, 2)[1] : undefined;
  let position;
  if (kind === "click" && args[0] === "at") {
    const [, x, y] = args.splice(0, 3);
    position = { x: clickOffset(head, x), y: clickOffset(head, y) };
  }
  if (!action_id || !value || !["click", "hover", "native-disabled-activate", "keys"].includes(kind!) ||
    args.length !== 2 || args[0] !== "->" || !args[1] || on === "")
    fail(head, "use @action ID { click: SUBJECT; to: STATE; } or choose hover, native-disabled-activate or keys");
  const action = kind === "keys" ? { kind, keys: value, ...(on && { subject: on }) } : { kind, subject: value, ...(position && { position }) };
  return { action_id, action, expected_after_state: args[1], ...(body.length && { response: response(body) }) };
}

type Expand = ReturnType<typeof selectors>;

function subject({ head }: Block, expand: Expand) {
  const fields = [];
  let css;
  for (const token of tokens(head)) {
    if (token.value === "=" && !token.quoted) {
      css = head.text.slice(token.end);
      break;
    }
    fields.push(token);
  }
  if (!css || fields.length < 3) fail(head, "use @bind { NAME: SELECTOR; }");
  const [, semantic_id, kind, ...args] = fields.map(token => token.value);
  const n = kind === "exactly" ? args.shift() : undefined;
  if (kind === "exactly" && (!n || !/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n)))) fail(head, "expected exactly N");
  const within = args.at(-2) === "within" && !fields.at(-2)?.quoted ? args.splice(-2)[1] : undefined;
  if (within === "" || (args.length && (args[0] !== "key" || args.length < 3))) fail(head, "use @bind within SCOPE { NAME key TABLE FIELD: SELECTOR; }");
  const locator = expand(head, css, within);
  return { semantic_id, locator, expected_cardinality: n ? { kind, n: Number(n) } : { kind },
    ...(args.length && { key: { table: args[1], field: args.slice(2) } }) };
}

export function declaredSubjects(entries: readonly Block[], expand: Expand) {
  const subjects = entries.filter(({ head }) => /^subject(?:\s|$)/.test(head.text));
  return subjects.map(block => ({ ...block, subject: subject(block, expand) }));
}

export function bindingNames(entries: readonly Block[]) {
  const expand = selectors(entries);
  const declared = declaredSubjects(entries, expand);
  const subjects = new Map(declared.map(({ subject }) =>
    [subject.semantic_id, subject.expected_cardinality.kind]));
  const states = new Set<string>();
  const actions = new Map<string, string>();
  const required = new Set<string>();
  const destinations = new Set<string>();
  for (const block of entries) {
    const kind = block.head.text.split(" ", 1)[0];
    if (kind === "state") states.add(words(block.head)[1]!);
    if (kind === "action") {
      const a = action(block);
      actions.set(a.action_id, a.expected_after_state);
      destinations.add(a.expected_after_state);
      if (a.action.subject) required.add(a.action.subject);
    }
    if (kind === "state" || kind === "scenario-ready" || kind === "action") {
      for (const line of block.body) {
        const [step, target] = words(line);
        if (target && ["confirm", "capture", "scroll", "pending", "complete", "immediate"].includes(step!)) required.add(target);
      }
    }
  }
  return { subjects, declared, states, actions, required, destinations, selectors: expand.selectors, attributes: expand.attributes };
}

export function inlineBinding(entries: readonly Block[], expand: Expand, subjects: ReturnType<typeof declaredSubjects>): Binding {
  const declarations = (name: string) => entries.filter(({ head }) => head.text.split(/\s/, 1)[0] === name);
  const single = (name: string) => {
    const [one, duplicate] = declarations(name);
    if (duplicate) fail(duplicate.head, "duplicate " + name);
    if (one?.body.length && name !== "scenario-ready") fail(one.body[0]!, "unexpected body for " + name);
    return one;
  };
  const required = (name: string) => single(name)?.head ?? fail(entries[0]!.head, "expected " + name + " header for inline binding");
  const id = required("binding");
  const [, binding_id, prep, consumer, extra] = words(id);
  if (!binding_id || extra !== undefined || (prep !== undefined && (prep !== "for" || !consumer))) fail(id, "expected @binding ID [for CONSUMER]");
  const policy = readiness(required("readiness"));
  const inventory = required("inventory");
  const scope = /^inventory (.+)$/.exec(inventory.text)?.[1] ?? fail(inventory, "expected inventory: SELECTOR;");
  const states = declarations("state");
  const actions = declarations("action");
  const observed_assets = declarations("asset");
  const fault_triggers = declarations("trigger");
  if (!subjects.length || !states.length) fail(id, "inline binding requires subject and state declarations");
  const entry = single("state-entry");
  if (entry && entry.head.text !== "state-entry per-layout") fail(entry.head, "expected state-entry: per-layout;");
  const scenario = single("scenario-ready");
  if (scenario && (words(scenario.head).length !== 2 || scenario.body.length !== 1 || !scenario.body[0]!.text.startsWith("confirm ")))
    fail(scenario.head, "use @scenario-ready { timeout: 500ms; confirm: SUBJECT count 1; }");
  function declared(name: string, items: Block[]) {
    const empty = single(name);
    if (empty && (items.length || empty.head.text !== name + " none")) fail(empty.head, "expected " + name + ": none; without individual declarations");
    return empty || items.length;
  }

  const binding = validateBinding({
    schema_version: SCHEMA_VERSION, binding_id,
    contract_id: words(required("contract"))[1],
    consumer_id: consumer ?? required("consumer").text.slice("consumer ".length),
    native_control_inventory: { scope_locator: expand(inventory, scope) },
    ...(entry && { state_entry: "per-layout" }),
    ...(scenario && { scenario_readiness: { confirmation: confirmation(scenario.body[0]!), timeout_ms: timeout(scenario.head, words(scenario.head)[1]) } }),
    ...(declared("assets", observed_assets) && { observed_assets: observed_assets.map(({ head, body }) => {
      const [, asset_id, url_pattern, boundary, rest] = words(head);
      if (!url_pattern || rest !== undefined || body.length) fail(head, "use @asset ID { url: PATTERN; }");
      return { asset_id, url_pattern, ...(boundary !== undefined && { boundary }) };
    }) }),
    ...(declared("triggers", fault_triggers) && { fault_triggers: fault_triggers.map(({ head, body }) => {
      const [, trigger_id, fault_kind, mechanism, url_pattern, message, rest] = words(head);
      if (!url_pattern || rest !== undefined || body.length) fail(head, "use @trigger ID { fault: KIND; mechanism: METHOD; url: PATTERN; }");
      return { trigger_id, fault_kind, mechanism, url_pattern, ...(message !== undefined && { message }) };
    }) }),
    subjects: subjects.map(block => block.subject),
    states: states.map(block => state(block, policy)),
    actions: actions.map(action),
  });
  if (!binding.ok) {
    const [kind, index, field] = binding.error.path.split(".");
    const groups: Record<string, Block[]> = { subjects, states, actions, observed_assets, fault_triggers };
    const block = groups[kind!]?.[Number(index)];
    const line = field === "confirmation" ? block?.body.find(l => l.text.startsWith("confirm ")) : undefined;
    fail(line ?? block?.head ?? scenario?.head ?? id, binding.error.path + ": " + binding.error.message);
  }
  return binding.value;
}
