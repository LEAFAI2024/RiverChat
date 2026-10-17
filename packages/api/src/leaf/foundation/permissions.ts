import { z } from 'zod';
import type { PermissionRequest } from './types';
import { FoundationError } from './types';

const nonBlank = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const accessCode = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0 && value === value.trim());
const id = z.union([nonBlank, z.number().int().nonnegative()]);
const disabledValue = z.enum(['all', 'submit']);
const actions = z
  .object({ disabled: z.union([z.literal(''), disabledValue, z.array(disabledValue)]) })
  .passthrough();
const feature = z.object({ id, code: accessCode, name: nonBlank, actions }).passthrough();
const category = feature.extend({ features: z.array(feature) }).passthrough();
const submodule = feature
  .extend({ categories: z.array(category), features: z.array(feature) })
  .passthrough();
const moduleSchema = feature.extend({ submodules: z.array(submodule) }).passthrough();
export interface AccessNode {
  id: string | number;
  code: string;
  name: string;
  actions: { disabled: '' | 'all' | 'submit' | Array<'all' | 'submit'> };
}
export interface AccessCategory extends AccessNode {
  features: AccessNode[];
}
export interface AccessSubmodule extends AccessNode {
  categories: AccessCategory[];
  features: AccessNode[];
}
export interface AccessModule extends AccessNode {
  submodules: AccessSubmodule[];
}
export interface AccessPayload {
  user_id: string | number;
  group_id: string | number;
  /** Informational marker; the formal endpoint's approved contract is disabled_only. */
  return_mode?: 'disabled_only';
  packages: Array<{
    package_id: string | number;
    package_code: string;
    package_name: string;
    roles: Array<{ id: string | number; role_code: string; role_name: string }>;
    modules: AccessModule[];
  }>;
}

export const accessSchema: z.ZodType<AccessPayload> = z
  .object({
    user_id: id,
    group_id: id,
    return_mode: z.literal('disabled_only').optional(),
    packages: z.array(
      z
        .object({
          package_id: id,
          package_code: accessCode,
          package_name: nonBlank,
          roles: z.array(
            z.object({ id, role_code: accessCode, role_name: nonBlank }).passthrough(),
          ),
          modules: z.array(moduleSchema),
        })
        .passthrough(),
    ),
  })
  .passthrough();

type Node = AccessNode;

/** Parsing accepts only the hierarchy observed at formal /api/mcp, retaining source fields. */
export function parseAccess(value: unknown, userId: string, groupId: string): AccessPayload {
  const result = accessSchema.safeParse(value);
  if (!result.success) {
    throw new FoundationError('INVALID_ACCESS_RESPONSE');
  }
  const payload = result.data;
  if (String(payload.user_id) !== userId || String(payload.group_id) !== groupId) {
    throw new FoundationError('ACCESS_IDENTITY_MISMATCH');
  }
  if (payload.packages.length === 0) {
    throw new FoundationError('ACCESS_NO_GROUP_ACCESS');
  }
  const seen = new Set<string>();
  for (const pkg of payload.packages) {
    if (pkg.roles.length === 0 || seen.has(pkg.package_code)) {
      throw new FoundationError('AMBIGUOUS_ACCESS_RESPONSE');
    }
    seen.add(pkg.package_code);
    const codes = new Set<string>();
    const ids = new Set<string>();
    const visit = (node: Node): void => {
      if (codes.has(node.code) || ids.has(String(node.id))) {
        throw new FoundationError('AMBIGUOUS_ACCESS_RESPONSE');
      }
      codes.add(node.code);
      ids.add(String(node.id));
    };
    for (const mod of pkg.modules) {
      visit(mod);
      for (const sub of mod.submodules) {
        visit(sub);
        sub.features.forEach(visit);
        for (const cat of sub.categories) {
          visit(cat);
          cat.features.forEach(visit);
        }
      }
    }
  }
  return payload;
}

/** Read/analyze/draft share source read access; this does not grant submit/approve/execute. */
export function hasPermission(payload: AccessPayload, request: PermissionRequest): boolean {
  if (
    !request ||
    typeof request !== 'object' ||
    typeof request.moduleCode !== 'string' ||
    request.moduleCode.trim().length === 0 ||
    request.moduleCode !== request.moduleCode.trim() ||
    (request.featureCode !== undefined &&
      (typeof request.featureCode !== 'string' ||
        request.featureCode.trim().length === 0 ||
        request.featureCode !== request.featureCode.trim())) ||
    !['read', 'analyze', 'draft'].includes(request.capability)
  ) {
    return false;
  }
  if (payload.packages.length === 0) {
    return false;
  }
  const permitted = (node: Node): boolean => {
    const disabled = node.actions.disabled;
    // Confirmed LEAF contract: the exact scalar "all" means all agreed, not denied.
    if (disabled === 'all') return true;
    // Array forms containing "all" are not covered by the scalar confirmation.
    return !Array.isArray(disabled) || !disabled.includes('all');
  };
  const paths: Node[][] = [];
  const matchingModules: AccessModule[] = [];
  for (const pkg of payload.packages) {
    for (const mod of pkg.modules) {
      if (mod.code !== request.moduleCode) {
        continue;
      }
      matchingModules.push(mod);
      if (!request.featureCode) {
        paths.push([mod]);
        continue;
      }
      for (const sub of mod.submodules) {
        for (const item of sub.features) {
          if (item.code === request.featureCode) paths.push([mod, sub, item]);
        }
        for (const cat of sub.categories) {
          for (const item of cat.features) {
            if (item.code === request.featureCode) paths.push([mod, sub, cat, item]);
          }
        }
      }
    }
  }
  // User-confirmed endpoint contract, including responses without the optional marker.
  if (matchingModules.length === 0) return true;
  if (matchingModules.length !== 1 || !matchingModules.every(permitted)) return false;
  if (paths.length > 0) return paths.length === 1 && paths[0].every(permitted);
  return matchingModules.every((mod) =>
    mod.submodules.every((sub) => permitted(sub) && sub.categories.every(permitted)),
  );
}
