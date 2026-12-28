// NOTE ADR-0094 D2 / R5 / R44 — the ONE place a `role_ref` becomes a literal. A
// contract that inlines 44 is not a shared rule: it does not move when the
// profile changes. Resolution is pure and records which roles it substituted so
// the ledger row can name the profile version its expectation came from (I8).
import { UnverifiedReason } from "../enums";
import { err, ok, type Result } from "../result";
import type { Expected, ClaimSpec } from "../dvl/operands";
import type { Profile, Role } from "../schema/profile-schema";

export type ResolvedRole = { readonly role: string; readonly value: Role["value"] };

export type ResolvedRule = ClaimSpec & {
  readonly profile_version: string;
  readonly resolved_roles: readonly ResolvedRole[];
};

export type UnresolvedRole = {
  readonly kind: UnverifiedReason.ContractInvalid;
  readonly rule_id: string;
  readonly role: string;
  readonly message: string;
};

function lookup(profile: Profile, roleId: string, rule: ClaimSpec): Result<Role, UnresolvedRole> {
  const role = profile.roles[roleId];
  if (!Object.hasOwn(profile.roles, roleId) || role === undefined) {
    return err({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, role: roleId, message: `role "${roleId}" is not in profile ${profile.profile_id}@${profile.profile_version}` });
  }
  return ok(role);
}

function isRoleRef(v: unknown): v is { role_ref: string } {
  return typeof v === "object" && v !== null && typeof (v as { role_ref?: unknown }).role_ref === "string";
}

/** Replace every `role_ref` in `rule.expected` with the profile literal; never reads an observation. */
export function resolveExpected(rule: ClaimSpec, profile: Profile): Result<ResolvedRule, UnresolvedRole> {
  const resolved: ResolvedRole[] = [];
  const expected: { -readonly [K in keyof Expected]: Expected[K] } = { ...rule.expected };

  for (const bound of ["min", "max"] as const) {
    const v = expected[bound];
    if (!isRoleRef(v)) continue;
    const role = lookup(profile, v.role_ref, rule);
    if (!role.ok) return role;
    if (typeof role.value.value !== "number") {
      return err({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, role: v.role_ref, message: `role "${v.role_ref}" is not numeric; cannot bound ${bound}` });
    }
    if (role.value.unit !== undefined && expected.unit !== undefined && expected.unit !== role.value.unit) {
      return err({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, role: v.role_ref, message: `role "${v.role_ref}" uses ${role.value.unit}, expected ${expected.unit}` });
    }
    expected[bound] = role.value.value;
    if (role.value.unit !== undefined && expected.unit === undefined) expected.unit = role.value.unit;
    resolved.push({ role: v.role_ref, value: role.value.value });
  }

  if (expected.role_ref !== undefined) {
    if (expected.value !== undefined) {
      return err({ kind: UnverifiedReason.ContractInvalid, rule_id: rule.rule_id, role: expected.role_ref, message: "a role reference cannot override an explicit value" });
    }
    const role = lookup(profile, expected.role_ref, rule);
    if (!role.ok) return role;
    expected.value = role.value.value;
    resolved.push({ role: expected.role_ref, value: role.value.value });
    delete expected.role_ref;
  }

  return ok({ ...rule, expected, profile_version: profile.profile_version, resolved_roles: resolved });
}
