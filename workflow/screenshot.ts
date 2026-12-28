import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { err, ok, type Result } from "./record-core";

export const NO_SCREENSHOT = "0".repeat(64);

export function verifiedScreenshot(file: string, expected: string): Result<Buffer, string> {
  const name = path.basename(file);
  if (expected === NO_SCREENSHOT) return err(`${name} has no recorded screenshot hash`);
  try {
    const bytes = readFileSync(file);
    if (!bytes.length) return err(`${name} is empty`);
    return createHash("sha256").update(bytes).digest("hex") === expected ? ok(bytes) : err(`${name} does not match its recorded screenshot hash`);
  } catch {
    return err(`${name} is missing or unreadable beside the summary`);
  }
}
