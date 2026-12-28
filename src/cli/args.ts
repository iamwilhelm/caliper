// NOTE U10 — a tiny explicit flag parser (no dependency). Every flag is `--name value`;
// unknown flags are an error so a typo cannot silently drop an input (an omitted
// --obligations would otherwise become "nothing to check").
import { viewportSize } from "../core/dvl/matrix";
import { err, ok, type Result } from "../core/result";

export type ParsedArgs = { readonly command: string; readonly flags: ReadonlyMap<string, string> };

export function parseArgs(argv: readonly string[], allowed: readonly string[]): Result<ParsedArgs, string> {
  const [command, ...rest] = argv;
  if (command === undefined) return err("missing command");
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith("--")) return err(`unexpected argument "${token}"`);
    const name = token.slice(2);
    if (!allowed.includes(name)) return err(`unknown flag --${name}`);
    // The contract and edits together select code that can execute in the page.
    if ((command === "capture" || name === "edits" || name === "contract") && flags.has(name)) return err(`duplicate flag --${name}`);
    const value = rest[i + 1];
    if (value === undefined || value.startsWith("--")) return err(`--${name} needs a value`);
    flags.set(name, value);
    i += 1;
  }
  return ok({ command, flags });
}

export function requireFlag(flags: ReadonlyMap<string, string>, name: string): Result<string, string> {
  const v = flags.get(name);
  return v === undefined ? err(`--${name} is required`) : ok(v);
}

export function parseViewport(s: string): Result<{ w: number; h: number }, string> {
  const size = viewportSize(s);
  return size ? ok(size) : err(`--viewport must be WxH, got "${s}"`);
}
