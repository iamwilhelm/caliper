// NOTE R33 / I10 / AC31 / AC32 — the blinding validator. A packet may carry NOTHING
// from the five excluded classes at ANY depth (a nested `note: "this one is the
// defect"` is as contaminating as a top-level `expected_verdict`), and its
// rejected-substitute rubric may describe the forbidden representation but may
// not identify which blinded artifact is the substitute (no artifact path, no
// manifest id, no fixture id). The faithful packet is the negative control: a
// reader question that says "which representation" must still validate, so the
// scan is keyed on field NAMES and identifiers, not on ordinary prose.
import { err, ok, type Result } from "../result";
import { EXCLUDED_FIELD_CLASSES, PACKET_VERSION, type Packet } from "./packet-build";

export type PacketProblem = { readonly path: string; readonly message: string };

const ALLOWED_TOP_LEVEL = new Set([
  "packet_id",
  "packet_version",
  "source_claim",
  "approved_reference",
  "rendered_evidence",
  "fixture",
  "state",
  "viewport",
  "reader_question",
  "intended_relationship",
  "rejected_substitute_rubric",
  "blinding_attestation",
]);

const ALLOWED_NESTED: Record<string, ReadonlySet<string>> = {
  source_claim: new Set(["obligation_id", "revision", "complete_meaning"]),
  approved_reference: new Set(["path_or_doc", "content_hash"]),
  "rendered_evidence[]": new Set(["artifact_path", "manifest_ref"]),
  fixture: new Set(["id", "hash"]),
  viewport: new Set(["w", "h", "class"]),
  intended_relationship: new Set(["carrying_structure", "binding_invariants"]),
  blinding_attestation: new Set(["excluded_field_classes"]),
};

/** Key names that belong to an excluded class wherever they appear. */
const CONTAMINATING_KEYS = /^(defect|defects|defect_label|label|labels|expected|expected_verdict|expected_verdicts|verdict|verdicts|complaint|complaints|prior_complaints|implementation|implementation_notes|implementation_conclusion|mechanical|mechanical_verdict|mechanical_verdicts|rows|row|disposition|status|outcome|result|results|note|notes|annotation|hint)$/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkKeys(value: unknown, path: string, allowed: ReadonlySet<string> | undefined): PacketProblem | undefined {
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const p = checkKeys(v, `${path}[${i}]`, ALLOWED_NESTED[`${path}[]`]);
      if (p !== undefined) return p;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const [k, v] of Object.entries(value)) {
    const childPath = path === "" ? k : `${path}.${k}`;
    if (CONTAMINATING_KEYS.test(k)) return { path: childPath, message: `field "${k}" belongs to an excluded class (blinding, R33)` };
    if (allowed !== undefined && !allowed.has(k)) return { path: childPath, message: `field "${k}" is not part of a packet` };
    const p = checkKeys(v, childPath, ALLOWED_NESTED[childPath]);
    if (p !== undefined) return p;
  }
  return undefined;
}

export function validatePacket(input: unknown): Result<Packet, PacketProblem> {
  if (!isRecord(input)) return err({ path: "", message: "a packet is an object" });
  const problem = checkKeys(input, "", ALLOWED_TOP_LEVEL);
  if (problem !== undefined) return err(problem);
  if (input["packet_version"] !== PACKET_VERSION) return err({ path: "packet_version", message: `unknown packet version ${String(input["packet_version"])}` });
  const ref = input["approved_reference"];
  if (!isRecord(ref) || typeof ref["path_or_doc"] !== "string" || ref["path_or_doc"] === "") return err({ path: "approved_reference", message: "approved reference is required" });
  const attestation = input["blinding_attestation"];
  const classes = isRecord(attestation) && Array.isArray(attestation["excluded_field_classes"]) ? (attestation["excluded_field_classes"] as unknown[]) : [];
  for (const c of EXCLUDED_FIELD_CLASSES) if (!classes.includes(c)) return err({ path: "blinding_attestation.excluded_field_classes", message: `attestation must exclude ${c}` });
  const evidence = Array.isArray(input["rendered_evidence"]) ? (input["rendered_evidence"] as unknown[]) : [];
  if (evidence.length === 0) return err({ path: "rendered_evidence", message: "a packet needs rendered evidence" });

  const rubric = input["rejected_substitute_rubric"];
  if (rubric !== undefined) {
    if (typeof rubric !== "string") return err({ path: "rejected_substitute_rubric", message: "rubric must be text" });
    const identifiers: string[] = [];
    for (const e of evidence) {
      if (!isRecord(e)) continue;
      for (const k of ["artifact_path", "manifest_ref"]) if (typeof e[k] === "string" && e[k] !== "") identifiers.push(e[k] as string);
    }
    const fixture = input["fixture"];
    if (isRecord(fixture)) for (const k of ["id", "hash"]) if (typeof fixture[k] === "string" && fixture[k] !== "") identifiers.push(fixture[k] as string);
    const leaked = identifiers.find((id) => rubric.includes(id));
    if (leaked !== undefined) return err({ path: "rejected_substitute_rubric", message: `rubric identifies a blinded artifact ("${leaked}") — it may describe the forbidden representation, not name which artifact is the substitute (AC32)` });
    // Any artifact-path-like token (runs/<case>/<file>.<ext>) or manifest-id-like token identifies an
    // artifact even when it is not one of THIS packet's paths (the judge may see several packets).
    const pathLike = /[\w.-]+\/[\w./-]+\.(png|jpe?g|webp|gif|svg|html|json)\b/i.exec(rubric);
    if (pathLike !== null) return err({ path: "rejected_substitute_rubric", message: `rubric names an artifact path ("${pathLike[0]}") (AC32)` });
    const manifestLike = /\bm-[0-9a-f]{16,}\b|\bmanifest[_ -]?id\b|\b[0-9a-f]{64}\b/i.exec(rubric);
    if (manifestLike !== null) return err({ path: "rejected_substitute_rubric", message: `rubric names a manifest or content identifier ("${manifestLike[0]}") (AC32)` });
  }
  return ok(input as unknown as Packet);
}
