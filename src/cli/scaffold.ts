import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { decodeObligationList } from "../core/schema/obligations-schema";
import { scaffoldNames } from "../core/dvl/source";
import { fileResolver } from "../../workflow/dvl-source";
import type { lintDesign } from "../core/dvl/design";

// Emit a fragment, never overwrite an entry. Missing navigation, readiness and
// action targets deliberately prevent compilation until the implementer fills them.
export function scaffold(design: ReturnType<typeof lintDesign>, path: string, entry?: string) {
  const imported = new Set<string>();
  const binding = entry ? scaffoldNames(readFileSync(entry, "utf8"), fileResolver(realpathSync(entry), id => imported.add(id))) : undefined;
  const subjects = [...new Set([...design.subjects, ...binding?.required ?? []])].filter(id => !binding?.subjects.has(id));
  const states = [...new Set([...design.states, ...binding?.destinations ?? []])].filter(id => !binding?.states.has(id));
  const actions = design.actions.filter(id => !binding?.actions.has(id));
  if ([...subjects, ...states, ...actions].some(id => !/^[\w.-]+$/.test(id))) throw Error("Expected simple names for generated bindings.");
  const lines = [`// Missing bindings: ${subjects.length} subjects, ${states.length} states, ${actions.length} actions.`];
  for (const id of design.subjects) {
    if (binding?.subjects.get(id) === "at-least-one" && !design.every?.includes(id))
      lines.push(`// Fixture binds every ${id}. For a check on each match use every ${id} { ... } in the design too.`);
  }
  if (subjects.length) lines.push("// Generated hooks are placeholders. Check each selector against the fixture in its intended states.");
  const spec = entry ? relative(dirname(entry), path) : basename(path);
  if (entry && realpathSync(entry) === realpathSync(path)) throw Error("Use a separate contract entry for the design module.");
  if (!imported.has(realpathSync(path))) {
    if (!/^[\w./ -]+\.dvl$/.test(spec)) throw Error("Use a relative, importable .dvl path");
    lines.push('@import "' + (spec.startsWith("../") ? spec : "./" + spec) + '";');
  }
  if (subjects.length) {
    lines.push("@bind {", ...subjects.map(id => `  ${design.every?.includes(id) ? "every " : ""}${id}: [data-design-subject="${id}"];`), "}");
  }
  for (const state of states) lines.push(`@scene ${state} { navigate: <fixture>; confirm: <independent-anchor> count 1; }`);
  for (const action of actions) lines.push(`@action ${action} { click: <trigger>; to: <destination>; }`);
  return lines.join("\n") + "\n";
}

// For a new module the author can use a fixture-only entry before linting
// any assertion. Imports still have to resolve, including an empty @dvl 2 stub.
export function vocabulary(entry: string, names?: string[], ledger?: string) {
  const list = ledger === undefined ? undefined : decodeObligationList(JSON.parse(readFileSync(ledger, "utf8")));
  if (list && !list.ok) throw Error(list.error.path + ": " + list.error.message);
  const evidence = list?.value.obligations.map(o => ({ id: o.source_obligation_id, kinds: o.verifier_kinds }));
  const binding = scaffoldNames(readFileSync(entry, "utf8"), fileResolver(realpathSync(entry)));
  const wanted = names && new Set(names);
  const bound = binding.declared.flatMap(({ subject }) => {
    const name = subject.semantic_id!;
    if (wanted && !wanted.has(name)) return [];
    const { expected_cardinality: card, key } = subject;
    return [{ name, matches: "n" in card ? Number(card.n) : card.kind,
      ...(key && { record_key: [key.table, ...key.field].join(".") }) }];
  });
  return {
    authoritative: false, evidence, selectors: binding.selectors, attributes: binding.attributes, states: [...binding.states],
    actions: [...binding.actions].map(([name, destination]) => ({ name, destination })),
    bound, missing: [...new Set([...(names ?? []), ...binding.required])].filter(id => !binding.subjects.has(id)),
  };
}

// Assemble once, locally. This never sends a brief, renders a page, infers
// expected values from a build, or executes the generated response.
export function authoringContext(index: ReturnType<typeof vocabulary>, brief: string) {
  if (!brief.trim()) throw Error("Expected a nonempty scoped brief.");
  return [
    "Write a single DVL fragment. Start with @bind for missing subjects, then @cite blocks. Preserve every scoped requirement.",
    "The host will verify the fragment. Fixture names are advisory. Check each binding against the intended subject, including each branch of a union.",
    brief.trim(), "",
    ...(index.evidence ? ["Required evidence: " + index.evidence.map(e => e.id + " (" + e.kinds.join(", ") + ")").join(", ")] : []),
    "States: " + index.states.join(", "),
    "Actions: " + index.actions.map(a => a.name + " -> " + a.destination).join(", "),
    "Bound subjects: " + index.bound.map(b => b.name + " (" + b.matches + (b.record_key ? ", key " + b.record_key : "") + ")").join(", "),
    "Missing bindings: " + index.missing.join(", "),
    "Selector aliases: " + index.selectors.map(s => ":ref(" + s + ")").join(", "),
    "Attribute aliases: " + index.attributes.map(s => "@" + s + "(NAME)").join(", "),
    "", readFileSync(new URL("../../documentation/authoring.md", import.meta.url), "utf8"),
  ].join("\n");
}
