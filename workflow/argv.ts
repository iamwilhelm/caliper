// NOTE The two pack scripts take a handful of `--name value` flags and nothing else. `node:util`'s
// strict parser rejects an unknown flag and a flag with no value, so a typo cannot silently fall
// through to a default output directory (the pack would then land in the wrong CRPS dir).
import { parseArgs } from "node:util";

export function scriptFlags<const K extends string>(names: readonly K[]): Partial<Record<K, string>> {
  const options = Object.fromEntries(names.map((n) => [n, { type: "string" as const }]));
  const { values } = parseArgs({ args: process.argv.slice(2), options, strict: true, allowPositionals: false });
  return values as Partial<Record<K, string>>;
}
