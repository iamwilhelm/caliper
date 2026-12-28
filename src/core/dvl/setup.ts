import type { Binding } from "../schema/binding-schema";
import type { Block } from "./source";
import type { selectors } from "./selectors";
import { fail, type Line } from "./style";

export type SetupTarget = { readonly locator: string; readonly first: boolean };
export type SetupGuard =
  | { readonly kind: "below" | "from"; readonly width: number }
  | { readonly kind: "if-visible" | "unless-visible"; readonly target: SetupTarget }
  | { readonly kind: "if-attribute" | "unless-attribute"; readonly target: SetupTarget; readonly attribute: string; readonly value: string };

export type SetupOperation =
  | { readonly kind: "click" | "hover" | "focus"; readonly target: SetupTarget }
  | { readonly kind: "scroll"; readonly target: SetupTarget; readonly position: "end" | "origin" }
  | { readonly kind: "fill"; readonly target: SetupTarget; readonly value: string }
  | { readonly kind: "press"; readonly key: string }
  | { readonly kind: "type"; readonly value: string }
  | { readonly kind: "wait"; readonly target: SetupTarget; readonly state: "visible" | "hidden" | "attached" | "detached" }
  | { readonly kind: "move"; readonly x: number; readonly y: number };

export type SetupInstruction = SetupOperation & { readonly line: number; readonly guards: readonly SetupGuard[]; readonly motion?: "reduce" };
type ExecutionMode = "fresh" | "shared" | "isolated" | "on-load";

export type StateSetup = {
  readonly mode: ExecutionMode;
  readonly state_id: string;
  readonly name: string;
  readonly steps: readonly SetupInstruction[];
};

type Include = { kind: "use"; name: string; guards: readonly SetupGuard[]; line: Line };
type Step = SetupInstruction | Include;

function parseStep(line: Line, targets: ReadonlyMap<string, SetupTarget>): Step {
  // A quoted literal must end at a token boundary. Double quotes in a locator
  // never pass through this scanner, only references to the declared name do.
  const token = /("(?:[^"\\]|\\.)*"|[^\s"]+)(?:\s+|$)/y;
  function next(expected: string) {
    if (token.lastIndex === line.text.length) fail(line, "expected " + expected);
    return token.exec(line.text)?.[1] ?? fail(line, "malformed quoted string");
  }
  function word(expected: string) {
    const value = next(expected);
    if (value.startsWith('"')) fail(line, "expected " + expected);
    return value;
  }
  function literal() {
    const value = next("quoted value");
    if (!value.startsWith('"')) fail(line, "expected a quoted value");
    try {
      return JSON.parse(value) as string;
    } catch {
      fail(line, "malformed quoted value");
    }
  }
  function target() {
    const name = word("target");
    return targets.get(name) ?? fail(line, "unknown target " + name);
  }
  function coordinate() {
    const raw = word("coordinate");
    const value = Number(raw);
    if (!/^-?\d+(?:\.\d+)?$/.test(raw) || Math.abs(value) > Number.MAX_SAFE_INTEGER) fail(line, "expected a finite coordinate");
    return value;
  }

  const guards: SetupGuard[] = [];
  function operation(): SetupOperation | Include {
    while (true) {
      const kind = word("setup operation");
      switch (kind) {
        case "below":
        case "from": {
          const raw = word("width");
          const width = Number(/^([1-9]\d*)px$/.exec(raw)?.[1]);
          if (!Number.isSafeInteger(width)) fail(line, "expected a positive whole width in px");
          guards.push({ kind, width });
          break;
        }
        case "if-visible":
        case "unless-visible":
          guards.push({ kind, target: target() });
          break;
        case "if-attribute":
        case "unless-attribute":
          guards.push({ kind, target: target(), attribute: word("attribute name"), value: literal() });
          break;
        case "use":
          // DOM guards could change between steps of an expanded block.
          if (guards.some(g => !("width" in g))) fail(line, "use only accepts width guards");
          return { kind, name: word("setup name"), guards, line };
        case "click":
        case "hover":
        case "focus":
          return { kind, target: target() };
        case "scroll": {
          const element = target();
          const position = word("scroll position");
          if (position !== "end" && position !== "origin") fail(line, "expected scroll: TARGET end|origin");
          return { kind, target: element, position };
        }
        case "fill":
          return { kind, target: target(), value: literal() };
        case "type":
          return { kind, value: literal() };
        case "press":
          return { kind, key: word("key") };
        case "wait": {
          const element = target();
          const state = word("wait condition");
          if (state !== "visible" && state !== "hidden" && state !== "attached" && state !== "detached")
            fail(line, "expected wait: TARGET visible|hidden|attached|detached");
          return { kind, target: element, state };
        }
        case "move":
          return { kind, x: coordinate(), y: coordinate() };
        default:
          return fail(line, "unknown setup operation " + kind);
      }
    }
  }
  const step = operation();
  if (token.lastIndex !== line.text.length) fail(line, "unexpected text after " + step.kind);
  return step.kind === "use" ? step : { ...step, guards, line: line.number };
}

// Validate the include graph once before emitting any route. A small acyclic
// graph can otherwise produce exponential work by including each child twice.
const MAX_DEPTH = 64;
const MAX_STEPS = 1024;
function validateIncludes(definitions: ReadonlyMap<string, readonly Step[]>) {
  const visiting = new Set<string>();
  const sizes = new Map<string, { depth: number; count: number }>();
  function visit(name: string): { depth: number; count: number } {
    const cached = sizes.get(name);
    if (cached) return cached;
    visiting.add(name);
    let depth = 1;
    let count = 0;
    for (const step of definitions.get(name)!) {
      if (step.kind !== "use") {
        count++;
        if (count > MAX_STEPS) throw Error(`line ${step.line} (setup ${name}): setup exceeds limit of ${MAX_STEPS} steps`);
        continue;
      }
      if (!definitions.has(step.name)) fail(step.line, "unknown setup " + step.name);
      if (visiting.has(step.name)) fail(step.line, "setup include cycle through " + step.name);
      if (visiting.size >= MAX_DEPTH) fail(step.line, "setup depth exceeds limit of " + MAX_DEPTH);
      const child = visit(step.name);
      depth = Math.max(depth, 1 + child.depth);
      count += child.count;
      if (depth > MAX_DEPTH) fail(step.line, "setup depth exceeds limit of " + MAX_DEPTH);
      if (count > MAX_STEPS) fail(step.line, "setup exceeds limit of " + MAX_STEPS + " steps");
    }
    visiting.delete(name);
    sizes.set(name, { depth, count });
    return { depth, count };
  }
  for (const name of definitions.keys()) visit(name);
}

export function compileSetup(blocks: readonly Block[], binding: Binding, expandSelector: ReturnType<typeof selectors>): readonly StateSetup[] {
  const targets = new Map<string, SetupTarget>(binding.subjects.map(s => [s.semantic_id, { locator: s.locator, first: false }]));
  const setups = new Map<string, readonly Line[]>();
  const reduced = new Set<string>();
  const routes = new Map<string, { name: string; mode: ExecutionMode; head: Line }>();
  const states = new Set(binding.states.map(s => s.state_id));
  for (const { head, body } of blocks) {
    const target = /^target ([\w.:-]+)( first)?(?: within ([\w-]+))? = (.+)$/.exec(head.text);
    if (target) {
      const name = target[1]!;
      if (targets.has(name)) fail(head, "duplicate target or binding subject " + name);
      targets.set(name, { locator: expandSelector(head, target[4]!, target[3]), first: !!target[2] });
      continue;
    }
    const setup = /^setup ([\w.:-]+)( reduced-motion)?$/.exec(head.text);
    if (setup) {
      const name = setup[1]!;
      if (setups.has(name)) fail(head, "duplicate setup " + name);
      if (!body.length) fail(head, "empty setup " + name);
      setups.set(name, body);
      if (setup[2]) reduced.add(name);
      continue;
    }
    const prepare = /^prepare (.+) with ([\w.:-]+)(?: (shared|isolated|on-load))?$/.exec(head.text);
    if (!prepare) fail(head, "use @targets { NAME: CSS; }, @setup NAME { ... } or @prepare STATES { use: NAME; mode: shared; }");
    const mode = (prepare[3] ?? "fresh") as ExecutionMode;
    for (const id of prepare[1]!.split(",").map(s => s.trim())) {
      if (!states.has(id)) fail(head, "unknown state " + id);
      if (routes.has(id)) fail(head, "duplicate setup for state " + id);
      routes.set(id, { name: prepare[2]!, mode, head });
    }
  }
  const definitions = new Map<string, readonly Step[]>();
  for (const [name, lines] of setups) definitions.set(name, lines.map(line => parseStep(line, targets)));
  validateIncludes(definitions);

  // Only materialize assigned sequences. Several states can refer to the same
  // frozen code, independently of whether runtime prefix sharing is allowed.
  const compiled = new Map<string, readonly SetupInstruction[]>();
  function expand(name: string): readonly SetupInstruction[] {
    const cached = compiled.get(name);
    if (cached) return cached;
    const steps: SetupInstruction[] = [];
    function emit(id: string, guards: readonly SetupGuard[], inherited = false) {
      const reduce = inherited || reduced.has(id);
      for (const step of definitions.get(id)!) {
        if (step.kind === "use") emit(step.name, [...guards, ...step.guards], reduce);
        else if (!guards.length && !reduce) steps.push(step);
        else steps.push({ ...step, guards: [...guards, ...step.guards], ...(reduce && { motion: "reduce" as const }) });
      }
    }
    emit(name, []);
    compiled.set(name, steps);
    return steps;
  }
  return [...routes].map(([state_id, { name, mode, head }]) => {
    if (!definitions.has(name)) fail(head, "unknown setup " + name);
    return { state_id, name, mode, steps: expand(name) };
  });
}
