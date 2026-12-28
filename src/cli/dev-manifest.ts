// NOTE KTD7 — the DEVELOPMENT manifest used when no SIS-1344 manifest is supplied. It
// is a real `manifest_ref` (a pass may cite it) but its producer name marks it as
// dev, which is what keeps `integration` at `unverified` until SIS-1344 lands.
// build_sha comes from `git rev-parse HEAD` of the worktree; a dirty tree is
// recorded in `document_revision`, never hidden. Outside a git checkout the
// manifest cannot be built and the caller gets a diagnostic — no "unknown".
import { fixtureHash } from "../../fixtures/hash";
import { DEV_PRODUCER } from "../core/evaluate/run-result";
import { sha256Hex } from "../core/identity";
import { err, ok, type Result } from "../core/result";
import type { ManifestRef } from "../core/schema/manifest-schema";

/** The checkout's top-level directory, so repo-relative paths in inputs (e.g. an approved reference) resolve from any cwd. */
export function repoRoot(cwd: string): Result<string, string> {
  const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd, stdout: "pipe", stderr: "pipe" });
  if (top.exitCode !== 0) return err(`git rev-parse --show-toplevel failed in ${cwd}: ${top.stderr.toString().trim()}`);
  return ok(top.stdout.toString().trim());
}

export function gitHead(cwd: string): Result<{ sha: string; dirty: boolean }, string> {
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd, stdout: "pipe", stderr: "pipe" });
  if (head.exitCode !== 0) return err(`git rev-parse HEAD failed in ${cwd}: ${head.stderr.toString().trim()}`);
  const sha = head.stdout.toString().trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) return err(`unexpected HEAD "${sha}"`);
  const status = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=no"], { cwd, stdout: "pipe", stderr: "pipe" });
  return ok({ sha, dirty: status.exitCode === 0 && status.stdout.toString().trim().length > 0 });
}

export function devManifest(input: {
  readonly build: { sha: string; dirty: boolean };
  readonly document_id: string;
  readonly fixture_id: string;
  readonly content: string;
  readonly viewport: { w: number; h: number };
  readonly state: string;
  readonly capture_time: string;
  readonly engine_version: string;
}): ManifestRef {
  const fixture_hash = fixtureHash(input.content);
  const document_revision = `${input.build.dirty ? "worktree-dirty:" : ""}content:${fixture_hash.slice(0, 16)}`;
  const manifest_id = "dev:" + sha256Hex([input.build.sha, input.document_id, fixture_hash, input.viewport.w, input.viewport.h, input.state].join("|")).slice(0, 32);
  return {
    manifest_id,
    build_sha: input.build.sha,
    document_id: input.document_id,
    document_revision,
    fixture_id: input.fixture_id,
    fixture_hash,
    viewport: input.viewport,
    state: input.state,
    capture_time: input.capture_time,
    producer: { name: DEV_PRODUCER, version: input.engine_version },
  };
}
