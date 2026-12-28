import { exampleList } from "./examples";
import type { ObligationList } from "../schema/obligations-schema";
import type { EditInput } from "../edits/edits-schema";
import { err, ok, type Result } from "../result";
import type { Binding } from "../schema/binding-schema";
import { parseChange } from "./change";
import { bindingDeclaration, bindingNames, declaredSubjects, inlineBinding } from "./binding";
import { executionMatrix, type ExecutionMatrix } from "./matrix";
import { lexicalScopes } from "./scoped";
import { selectors } from "./selectors";
import type { Citation } from "./operands";
import { blocks } from "./sheet";
import { fail, type Line } from "./style";

export type Block = { head: Line; body: Line[] };
export type Source = {
  readonly text: string;
  readonly designErrors: readonly string[];
  readonly entries: readonly Block[];
  readonly expandSelector: ReturnType<typeof selectors>;
  readonly defects: readonly Block[];
  readonly binding?: Binding;
  readonly matrix?: ExecutionMatrix;
  readonly matrixLine?: Line;
};

/** A trusted standalone edit list cannot import another file or redefine
 * the contract it mutates. Require that contract's exact ID. */
export function defectBlocks(text: string, contractId: string): Result<Block[], string> {
  try {
    const errors: string[] = [];
    const [version, header, ...edits] = blocks(text, undefined, errors, true);
    if (errors.length) return err(errors.join("\n"));
    if (version?.head.text !== "@dvl 2" || version.body.length || header?.head.text !== "defects for " + contractId || header.body.length)
      return err("expected @dvl 2; and @defects for " + contractId);
    if (!edits.length || edits.some(block => !/^defect(?:\s|$)/.test(block.head.text)))
      return err("expected a non-empty list of defects without imports");
    return ok(edits);
  } catch (error) {
    return err(String(error));
  }
}

export type ResolveImport = (specifier: string, from?: string) => { id: string; text: string };

// Resolve each module once per compilation. Nothing survives a subsequent
// compilation, and the core has no file or browser access.
function modules(root: string, errors: string[], resolve?: ResolveImport): Block[] {
  const active = new Set<string>();
  const loaded = new Set<string>();
  const result: Block[] = [];
  function visit(text: string, path?: string) {
    const entries = blocks(text, path, errors);
    const [first, ...rest] = entries;
    if (first?.head.text !== "@dvl 2" || first.body.length) throw Error((path ? path + ": " : "") + "expected @dvl 2 on the first non-comment line");
    if (!path) result.push(first);
    for (const block of rest) {
      const { head, body } = block;
      if (!/^import(?:\s|$)/.test(head.text)) {
        if (path && /^defect(?:\s|$)/.test(head.text)) fail(head, "declare executable defects in the entry file");
        result.push(block);
        continue;
      }
      const spec = /^import "(\.{1,2}\/[^"\\:?#\0]+\.dvl)"$/.exec(head.text)?.[1];
      if (!spec || body.length) fail(head, 'expected import "./file.dvl"');
      if (!resolve) fail(head, "import requires a module resolver");
      let module;
      try {
        module = resolve(spec, path);
      } catch (error) {
        fail(head, String(error));
      }
      if (active.has(module.id)) fail(head, "import cycle at " + module.id);
      if (loaded.has(module.id)) continue;
      active.add(module.id);
      visit(module.text, module.id);
      active.delete(module.id);
      loaded.add(module.id);
    }
  }
  visit(root);
  return result;
}

// Scaffolding precedes linkage. Never expose a partially checked Binding to
// execution or to the metadata readers.
export function scaffoldNames(text: string, resolve: ResolveImport) {
  const errors: string[] = [];
  const entries = modules(text, errors, resolve);
  if (errors.length) throw Error(errors.join("\n"));
  return bindingNames(entries);
}

// Only the compiler can continue from a recovered parse. Metadata readers
// (including the corpus walk) must never return success for malformed input.
export function readSource(text: string, resolve?: ResolveImport): Result<Source, string> {
  const source = readForCompilation(text, resolve);
  return source.ok && source.value.designErrors.length ? err(source.value.designErrors.join("\n")) : source;
}

export function readForCompilation(text: string, resolve?: ResolveImport): Result<Source, string> {
  const designErrors: string[] = [];
  try {
    // Keep recoverable designer diagnostics through linking. No caller can
    // run a partial program, but good siblings still get type and binding checks.
    const modulesInOrder = modules(text, designErrors, resolve);
    if (!modulesInOrder.some(block => block.head.text.startsWith("contract "))) fail(modulesInOrder[0]!.head, "missing contract header");
    const expand = selectors(modulesInOrder);
    const declared = declaredSubjects(modulesInOrder, expand);
    const { blocks: all, generated } = lexicalScopes(modulesInOrder, expand, declared);
    const entries: Block[] = [];
    const defects: Block[] = [];
    let inline = false;
    let matrix: Block | undefined;
    for (const block of all) {
      const { head } = block;
      if (/^(selector|attribute)(?:\s|$)/.test(head.text)) continue;
      if (bindingDeclaration.test(head.text)) inline = true;
      else if (/^defect(?:\s|$)/.test(head.text)) defects.push(block);
      else if (/^matrix(?:\s|$)/.test(head.text)) {
        if (matrix) fail(head, "duplicate matrix");
        matrix = block;
      } else entries.push(block);
    }
    const binding = inline ? inlineBinding(all, expand, [...declared, ...generated]) : undefined;
    return ok({ text, designErrors, entries, expandSelector: expand, defects, ...(binding && { binding }),
      ...(matrix && { matrixLine: matrix.head, matrix: executionMatrix(matrix, binding ?? fail(matrix.head, "matrix requires a binding"), defects.length > 0) }),
    });
  } catch (e) {
    return err([...designErrors, e instanceof Error ? e.message : String(e)].join("\n"));
  }
}

export function readInlineBinding(dvl: string, resolve?: ResolveImport): Result<Binding, string> {
  const source = readSource(dvl, resolve);
  if (!source.ok) return source;
  return source.value.binding ? ok(source.value.binding) : err("no inline binding in DVL source");
}

// Unlike a malformed assertion, a malformed defect never discards the clean
// program. Recover its identity even when the rest of its header is incomplete.
export function defectOf({ head, body }: Block, cite: (ref: string) => Citation | undefined, binding: Binding, obligations: ObligationList): EditInput & { line: number } {
  const match = /^defect (\S+) for (\S+) in (\S+)$/.exec(head.text);
  const edit_id = match?.[1] ?? /^defect\s+(?!for\s)(\S+)/.exec(head.text)?.[1];
  const ref = match?.[2] ?? /\sfor\s+(\S+)/.exec(head.text)?.[1];
  const cites = ref && cite(ref);
  const state = match?.[3] ?? /\sin\s+(\S+)$/.exec(head.text)?.[1];
  const identity = { edit_id, cites, state };
  const broken = (line: Line, error: string) => ({ raw: identity, line: line.number, error });
  if (head.defectError) return broken(head, head.defectError);
  if (!match) return broken(head, "expected @defect ID for CLAUSE in STATE { ... }");
  if (!cites) return broken(head, "expected clause or clause@revision");
  const [description, payload, extra] = body;
  let builds = description && /^builds (.+)$/.exec(description.text)?.[1];
  if (description?.text.startsWith("example ")) {
    const ref = description.text.slice("example ".length);
    const lists = obligations.obligations.filter(o => o.source_obligation_id === cites.id).map(exampleList);
    const problem = lists.find(list => list.problem)?.problem;
    if (problem) return broken(description, problem);
    const choices = lists.flatMap(list => list.examples);
    const matches = choices.filter(e => e.source_revision === cites.revision && e.reference === ref);
    if (matches.length !== 1) {
      const available = choices.map(e => `${e.source_revision} ${e.reference} ${e.builds}`).join("\n");
      return broken(description, `Expected one approved ${ref} for ${cites.id}@${cites.revision}.\n${available || "No examples in the approved reading."}`);
    }
    builds = matches[0]!.builds;
  }
  if (!builds) return broken(description ?? head, "expected builds DESCRIPTION");
  const literal = payload && /^(css|script) ([\s\S]+)$/.exec(payload.text);
  if (!payload) return broken(head, "expected a typed change or non-empty css or script body");
  if (extra) return broken(extra, "a defect takes one builds line and one css or script body");
  const raw = { ...identity, builds };
  if (literal) return { raw: { ...raw, [literal[1]!]: literal[2] }, line: head.number };
  const change = parseChange(payload.text, binding);
  if (!change.ok) return broken(payload, change.error + ". Use a bound subject with a supported change such as submit { height: 12px; }.");
  return { raw, change: change.value, line: head.number };
}
