import { readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { readSource, type ResolveImport } from "../src/core/dvl/source";

export { DEFAULT_VIEWPORTS } from "../src/core/dvl/matrix";

/** Files are inputs only. Resolve paths against the importing file, never cwd. */
export function fileResolver(sourcePath: string, onImport?: (path: string) => void) {
  const root = resolve(sourcePath);
  const base = dirname(root);
  const cache = new Map<string, string>();
  const resolveImport: ResolveImport = (specifier, from) => {
    const file = realpathSync(resolve(from ? dirname(resolve(base, from)) : base, specifier));
    if (file === root) throw Error("import cycle to " + sourcePath);
    if (!file.endsWith(".dvl")) throw Error("expected a DVL module");
    onImport?.(file);
    const text = cache.get(file) ?? readFileSync(file, "utf8");
    cache.set(file, text);
    return { id: relative(base, file), text };
  };
  return resolveImport;
}

export function readDvlFile(sourcePath: string) {
  const root = realpathSync(sourcePath);
  return { dvl: readFileSync(root, "utf8"), sourcePath, resolveImport: fileResolver(root) };
}

/** Only metadata. A host must explicitly authorize any selected executable defects or harness. */
export function readExecutionFile(contract: string, onImport?: (path: string) => void) {
  const root = realpathSync(contract);
  const source = readSource(readFileSync(root, "utf8"), fileResolver(root, onImport));
  if (!source.ok) throw Error(contract + ": " + source.error);
  const { binding, matrix } = source.value;
  if (!binding) throw Error(contract + ": no inline binding in DVL source");
  return { binding, matrix };
}

export function readBindingFile(contract: string, onImport?: (path: string) => void) {
  return readExecutionFile(contract, onImport).binding;
}
