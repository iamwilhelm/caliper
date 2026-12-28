// NOTE SIS-1819 U6 / ADR-0094:D86 / ADR-0094:D89 — DVL defaults to exact lists at each declared level.
// Only match: subset allows extra siblings. Each listed node then takes the EARLIEST unused node after
// the previous match whose role, name, states and listed children all match — the greedy rule D86 states; a
// backtracking matcher could pass outlines the rule fails. An unusable snapshot (not recorded, empty, truncated,
// unparseable) is `unverified` and never reaches the matcher, so it is never a pass and never a fail (ADR-0094:D89).
import { UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import { ok, type Result } from "../result";
import { AriaNodeKind, parseAriaSnapshot, type AriaSnapshotNode } from "../text/aria-snapshot";
import { AriaOutlineNodeKind, nodeName, parseAriaOutline, type AriaOutlineNode, type AriaStates } from "../text/text-shape";
import { judgeMatch, snapshotOf, soleElement } from "../text/text-values";
import { ariaCountClaim, ariaNodeClaim } from "../edits/claims";
import { invalid, satisfied, unavailable, violated, type OperatorOutcome } from "./outcome";
import type { OperatorObservation } from "./registry";

/** ADR-0094:D86 — `true` when the snapshot writes the state, `false` when it does not; "mixed" and `level` by value. */
function statesMatch(want: AriaStates, node: Extract<AriaSnapshotNode, { kind: AriaNodeKind.Role }>): boolean {
  return Object.entries(want).every(([key, value]) => {
    const got = node.states[key];
    if (value === false) return got === undefined;
    if (value === true) return got !== undefined && got.bare;
    return got !== undefined && !got.bare && got.value === String(value);
  });
}

/**
 * Whether `listed` is an ordered subsequence of `nodes`, greedily; Ok(undefined) when it is, else Ok(the first listed
 * node that found no match), or the outcome a value stopped on. NOTE recursive over the AUTHORED outline's depth only.
 */
function subsequence(listed: readonly AriaOutlineNode[], nodes: readonly AriaSnapshotNode[], obs: OperatorObservation): Result<AriaOutlineNode | undefined, OperatorOutcome> {
  let cursor = 0;
  for (const want of listed) {
    let found = false;
    while (cursor < nodes.length) {
      const m = nodeMatches(want, nodes[cursor]!, obs);
      cursor += 1;
      if (!m.ok) return m;
      if (m.value) {
        found = true;
        break;
      }
    }
    if (!found) return ok(want);
  }
  return ok(undefined);
}

function nodeMatches(want: AriaOutlineNode, node: AriaSnapshotNode, obs: OperatorObservation): Result<boolean, OperatorOutcome> {
  if (want.kind === AriaOutlineNodeKind.Text) {
    if (node.kind !== AriaNodeKind.Text) return ok(false);
    const m = judgeMatch(want.text, node.text, obs);
    return m.ok ? ok(m.value.matched) : m;
  }
  if (node.kind !== AriaNodeKind.Role || node.role !== want.role) return ok(false);
  if (want.name !== null) {
    const m = judgeMatch(want.name, node.name, obs);
    if (!m.ok) return m;
    if (!m.value.matched) return ok(false);
  }
  if (!statesMatch(want.states, node)) return ok(false);
  if (want.children === null) return ok(true);
  // `children: []` says the node has none; property lines were never kept as nodes.
  if (want.children.length === 0) return ok(node.children.length === 0);
  const sub = subsequence(want.children, node.children, obs);
  return sub.ok ? ok(sub.value === undefined) : sub;
}

// A cardinality change can shift every subsequent index. Credit only the
// count in that case, never the names that moved past the insertion.
function exactFailures(listed: readonly AriaOutlineNode[], nodes: readonly AriaSnapshotNode[],
  obs: OperatorObservation, path: readonly number[]): Result<string[], OperatorOutcome> {
  if (nodes.length !== listed.length) return ok([ariaCountClaim(path)]);
  const failed: string[] = [];
  for (const [i, want] of listed.entries()) {
    const at = [...path, i];
    const got = nodes[i]!;
    const nested = want.kind === AriaOutlineNodeKind.Role && want.children?.length;
    const match = nodeMatches(nested ? { ...want, children: null } : want, got, obs);
    if (!match.ok) return match;
    if (!match.value) failed.push(ariaNodeClaim(at, want));
    else if (nested && got.kind === AriaNodeKind.Role) {
      const sub = exactFailures(want.children!, got.children, obs, at);
      if (!sub.ok) return sub;
      failed.push(...sub.value);
    }
  }
  return ok(failed);
}

export function evaluateAccessibilityOutline(rule: ResolvedRule, observation: OperatorObservation): OperatorOutcome {
  const parsed = parseAriaOutline(rule.expected.aria_outline);
  if (!parsed.ok) return invalid(`accessibility-outline@1: ${parsed.error.map((p) => `${p.where}: ${p.detail}`).join("; ")}`);
  const { of, nodes } = parsed.value.body;
  const el = soleElement(snapshotOf(observation), of);
  if (!el.ok) return el.error;
  const raw = el.value.aria_snapshot;
  if (raw === undefined) return unavailable(UnverifiedReason.SubjectMissing, `"${of}" has no recorded aria_snapshot (collector "6" records it for the subjects an accessibility outline names)`);
  if (raw === "") return unavailable(UnverifiedReason.CapabilityUnsupported, `"${of}"'s accessibility snapshot is the empty string "" (ADR-0094:D89)`);
  if (el.value.aria_snapshot_truncated === true) return unavailable(UnverifiedReason.CapabilityUnsupported, `"${of}"'s accessibility snapshot was truncated at 65,536 code units (ADR-0094:D89)`);
  const tree = parseAriaSnapshot(raw);
  if (!tree.ok) return unavailable(UnverifiedReason.CapabilityUnsupported, `"${of}"'s accessibility snapshot does not parse: ${tree.error.detail} (ADR-0094:D89)`);
  const expected = { aria_outline: rule.expected.aria_outline };
  if (parsed.value.body.exact) {
    const failures = exactFailures(nodes, tree.value, observation, []);
    if (!failures.ok) return failures.error;
    const observed = { aria_snapshot: raw, count: tree.value.length };
    return failures.value.length
      ? violated(expected, observed, `"${of}": exact accessibility list differs at ${failures.value.join(", ")}`, failures.value)
      : satisfied(expected, observed);
  }
  const sub = subsequence(nodes, tree.value, observation);
  if (!sub.ok) return sub.error;
  if (sub.value === undefined) return satisfied(expected, { aria_snapshot: raw });
  return violated(expected, { aria_snapshot: raw }, `"${of}": listed node ${nodeName(sub.value)} finds no match after the previous one (ADR-0094:D86)`, unmatchedClaims(nodes, tree.value, observation));
}

/**
 * NOTE SIS-1820 KTD8 / ADR-0094:D110 / ADR-0094:D111 — every listed node that finds no match, by its path, nested nodes
 * included. The verdict and its detail are `subsequence`'s, unchanged; this second walk only names claims. After a node
 * finds no match, matching resumes with the next listed node from the position the failed node started at, so one
 * broken node does not consume the snapshot and blame every node after it.
 *
 * A listed node with children that finds no match is looked for by its own role, name and states alone. Every node from
 * the cursor that has them is a HOST: the parent's own claim may hold there, with the failure among its children (review
 * finding i-5dv7: naming only the parent left every nested claim uncoverable). A child claim is named only when it fails
 * under EVERY host, the intersection of the hosts' child walks (review finding i-3sq4, polecat-issue-2, a recorded
 * default: taking the first host credited a child that another host satisfies, so the edit check read a claim as
 * covered that no edit failed — D111 failing open). When no child claim is common to every host, or no host exists, or
 * the parent says it has no children and the node has some, the parent is named. A value that stops a walk ends it; a
 * stop under a host names the parent, since that host's child claims are unknown, and the parent's own claim did fail.
 * Recursive over the AUTHORED outline's depth only, as `subsequence` is.
 */
function unmatchedClaims(listed: readonly AriaOutlineNode[], nodes: readonly AriaSnapshotNode[], obs: OperatorObservation): readonly string[] {
  return walkUnmatched(listed, nodes, [], obs).named.map((n) => ariaNodeClaim(n.path, n.node));
}

/** A listed node a walk names as failed, by its path in the authored outline. */
type Named = { readonly path: readonly number[]; readonly node: AriaOutlineNode };
/** The nodes a walk names, and whether a value stopped it before the end. */
type Walk = { readonly named: readonly Named[]; readonly stopped: boolean };

const pathKey = (path: readonly number[]): string => path.join(".");

/** Document order of two outline paths: index by index, a prefix first. */
function comparePaths(x: readonly number[], y: readonly number[]): number {
  for (let k = 0; k < Math.min(x.length, y.length); k += 1) if (x[k] !== y[k]) return x[k]! - y[k]!;
  return x.length - y.length;
}

/**
 * NOTE SIS-1820 review finding i-h0wn — two hosts can fail the same child at different depths (one names grandchild
 * 1.1.2, another names child 1.1, whose whole subtree it lacks). Their raw claim sets share nothing, yet both fail 1.1.
 * So each host's named nodes are closed upward over their ancestors below the parent before the intersection, and only
 * the DEEPEST common nodes are named: a common node with a common descendant is implied by it. Each ancestor added is a
 * node that genuinely failed under that host (a failed descendant means its subtree did not match), so this never
 * credits a claim no host failed; it only stops falling back to the parent when a deeper claim is common.
 */
function commonDeepest(parent: Extract<AriaOutlineNode, { kind: AriaOutlineNodeKind.Role }>, parentPath: readonly number[], walks: readonly Walk[]): readonly Named[] {
  const closures = walks.map((w) => {
    const byKey = new Map<string, Named>();
    for (const n of w.named) {
      let node: AriaOutlineNode = parent;
      for (let depth = parentPath.length; depth < n.path.length; depth += 1) {
        if (node.kind !== AriaOutlineNodeKind.Role || node.children === null) break;
        const child: AriaOutlineNode | undefined = node.children[n.path[depth]!];
        if (child === undefined) break;
        node = child;
        const path = n.path.slice(0, depth + 1);
        byKey.set(pathKey(path), { path, node });
      }
    }
    return byKey;
  });
  const common = [...closures[0]!.values()].filter((n) => closures.every((c) => c.has(pathKey(n.path))));
  const deepest = common.filter((n) => !common.some((m) => m.path.length > n.path.length && pathKey(m.path).startsWith(`${pathKey(n.path)}.`)));
  return deepest.sort((x, y) => comparePaths(x.path, y.path));
}

function walkUnmatched(listed: readonly AriaOutlineNode[], nodes: readonly AriaSnapshotNode[], prefix: readonly number[], obs: OperatorObservation): Walk {
  const out: Named[] = [];
  let cursor = 0;
  for (const [i, want] of listed.entries()) {
    const path = [...prefix, i];
    let probe = cursor;
    let found = false;
    while (probe < nodes.length) {
      const m = nodeMatches(want, nodes[probe]!, obs);
      probe += 1;
      if (!m.ok) return { named: out, stopped: true };
      if (m.value) {
        found = true;
        break;
      }
    }
    if (found) {
      cursor = probe;
      continue;
    }
    const self: Named = { path, node: want };
    const hosts = ownMatches(want, nodes, cursor, obs);
    if (!hosts.ok) return { named: [...out, self], stopped: true };
    if (hosts.value.length === 0 || want.kind !== AriaOutlineNodeKind.Role || want.children === null || want.children.length === 0) {
      out.push(self);
      continue;
    }
    const children = want.children;
    const walks = hosts.value.map((host) => walkUnmatched(children, host.children, path, obs));
    if (walks.some((w) => w.stopped)) return { named: [...out, self], stopped: true };
    const common = commonDeepest(want, path, walks);
    // A parent whose children all match under some host still failed as a whole; never let it go unnamed.
    if (common.length === 0) out.push(self);
    else out.push(...common);
  }
  return { named: out, stopped: false };
}

/** Every node from `from` whose role, name and states match `want`, its listed children ignored, in document order. */
function ownMatches(want: AriaOutlineNode, nodes: readonly AriaSnapshotNode[], from: number, obs: OperatorObservation): Result<readonly Extract<AriaSnapshotNode, { kind: AriaNodeKind.Role }>[], OperatorOutcome> {
  if (want.kind !== AriaOutlineNodeKind.Role) return ok([]);
  const hosts: Extract<AriaSnapshotNode, { kind: AriaNodeKind.Role }>[] = [];
  for (let k = from; k < nodes.length; k += 1) {
    const node = nodes[k]!;
    if (node.kind !== AriaNodeKind.Role) continue;
    const m = nodeMatches({ ...want, children: null }, node, obs);
    if (!m.ok) return m;
    if (m.value) hosts.push(node);
  }
  return ok(hosts);
}
