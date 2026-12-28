// NOTE SIS-1820 U3 / ADR-0094:D110 — the claims of a rule as the contract writes it, before ADR-0094:D37's expansion:
// the unit the edit check counts coverage in. A rule citing three clauses has the claims it has citing one, and scope
// elements, states, widths and text sizes never multiply them, so they are read from the AUTHORED rule's shape alone.
// The names here are the same strings the operators put in a violation's `failed_claims` (ADR-0094:D111), so the
// check can match a failed claim to an enumerated one without reading any diagnostic text.
import { OperatorId, OperatorVersion } from "../enums";
import { citedClaims, isLineRule, parseLine } from "../operators/line-shape";
import type { ClaimSpec } from "../dvl/operands";
import { AriaOutlineNodeKind, OutlinePartKind, nodeName, parseAriaOutline, parseOutline, type AriaOutlineNode, type OutlinePart } from "../text/text-shape";

/** A closed outline's claim on the region's text outside every listed part (ADR-0094:D84). */
export const NOTHING_ELSE = "nothing-else";
/** The one claim of every rule that is not a line or an outline (ADR-0094:D110: "the rule itself"). */
export const RULE_CLAIM = "rule";

/** A closed-outline part's claim: an element part by its subject id, a text piece by its 1-based position. */
export const outlinePartClaim = (part: OutlinePart, index: number): string => (part.kind === OutlinePartKind.Element ? part.subject : `text piece #${index + 1}`);

/**
 * An accessibility-outline node's claim: its 1-based path through the listed nodes, then its role and name, so two
 * nodes with the same role and name at different positions are different claims.
 */
export const ariaNodeClaim = (path: readonly number[], node: AriaOutlineNode): string => `node ${path.map((i) => i + 1).join(".")} ${nodeName(node)}`;

export const ariaCountClaim = (path: readonly number[]): string =>
  path.length ? "child count at " + path.map(i => i + 1).join(".") : "group count";

/** Every listed node with its path, parents before their children. Iterative over the authored outline. */
function ariaNodeClaims(nodes: readonly AriaOutlineNode[], exact = false): readonly string[] {
  const out: string[] = exact ? [ariaCountClaim([])] : [];
  const work: { readonly path: readonly number[]; readonly node: AriaOutlineNode }[] = nodes.map((node, i) => ({ path: [i], node })).reverse();
  while (work.length > 0) {
    const { path, node } = work.pop()!;
    out.push(ariaNodeClaim(path, node));
    if (node.kind === AriaOutlineNodeKind.Role && node.children !== null) {
      if (exact && node.children.length) out.push(ariaCountClaim(path));
      for (let i = node.children.length - 1; i >= 0; i -= 1) work.push({ path: [...path, i], node: node.children[i]! });
    }
  }
  return out;
}

const isForm = (rule: ClaimSpec, id: OperatorId): boolean => rule.operator.id === id && rule.operator.version === OperatorVersion.V1;

/**
 * A line rule: each claim member that is not `unclaimed`, by its member name. A closed outline: each element part
 * by its subject id, each text piece by its position, and `nothing-else`. An accessibility outline: each listed node,
 * nested nodes included, by its path. Any other rule: exactly one claim.
 */
export function claimsOf(rule: ClaimSpec): readonly string[] {
  // A form whose expectation does not parse was refused at load and judges nothing claim by claim; it keeps the one
  // claim of the rule, so it still appears in the check rather than vanishing from it.
  if (isLineRule(rule)) {
    const line = parseLine(rule.expected.line);
    return line.ok ? citedClaims(line.value).map((c) => c.claim) : [RULE_CLAIM];
  }
  if (isForm(rule, OperatorId.ClosedOutline)) {
    const outline = parseOutline(rule.expected.outline);
    if (!outline.ok) return [RULE_CLAIM];
    const parts = outline.value.body.parts;
    // NOTE SIS-1807 — an outline whose one part is a text piece has no text outside its parts: the piece takes the
    // region's whole text, and a failed split always blames it (`splitBlame` retries with the piece matching anything,
    // which always splits). No page can fail `nothing-else` there, so it is not a claim; counted, it read `uncovered`
    // on every record-checked text (a file name, a reason, a commit), which no edit can close.
    const onlyPiece = parts.length === 1 && parts[0]!.kind === OutlinePartKind.Piece;
    return onlyPiece ? parts.map(outlinePartClaim) : [...parts.map(outlinePartClaim), NOTHING_ELSE];
  }
  if (isForm(rule, OperatorId.AccessibilityOutline)) {
    const aria = parseAriaOutline(rule.expected.aria_outline);
    return aria.ok ? ariaNodeClaims(aria.value.body.nodes, aria.value.body.exact) : [RULE_CLAIM];
  }
  return [RULE_CLAIM];
}

/** A line rule's claims with the clauses each cites (ADR-0094:D77); `undefined` for a rule that is not a line. */
export function lineCitesOf(rule: ClaimSpec): ReadonlyMap<string, readonly string[]> | undefined {
  if (!isLineRule(rule)) return undefined;
  const line = parseLine(rule.expected.line);
  if (!line.ok) return undefined;
  return new Map(citedClaims(line.value).map((c) => [c.claim as string, c.cites]));
}
