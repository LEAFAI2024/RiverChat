import {
  logger,
  isValidObjectIdString,
  RoleConflictError,
  tenantStorage,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import {
  PrincipalType,
  SystemRoles,
  PermissionTypes,
  leafFeaturePermissionTypes,
  leafFeaturePermissionPatchSchema,
} from 'librechat-data-provider';
import type {
  IRole,
  IUser,
  IConfig,
  AdminMember,
  ISystemGrant,
  AuditSeverity,
} from '@librechat/data-schemas';
import type { ClientSession, FilterQuery, Types } from 'mongoose';
import type { Response } from 'express';
import type { BrowserAccessMutationHandler } from '../browser/access';
import type { ServerRequest } from '~/types/http';
import type { RecordAuditEntry } from './audit';
import { createAdminAuditEmitter, diffRolePermissions } from './audit';
import { getSafeErrorMetadata } from '~/utils/errors';
import { parsePagination } from './pagination';
import { buildAuditContext } from './context';

/** Run an ID-selected operation in the scope of the already authorized database role. */
function inRoleScope<T>(role: IRole, fn: () => Promise<T>): Promise<T> {
  return tenantStorage.run(
    { ...tenantStorage.getStore(), tenantId: role.tenantId ?? SYSTEM_TENANT_ID },
    fn,
  );
}

const systemRoleValues = new Set<string>(Object.values(SystemRoles));
const validatedRolePermissionTypes = new Set<string>([
  ...leafFeaturePermissionTypes,
  PermissionTypes.FILEX_FILES,
]);

function validateLeafPermissions(
  permissions: IRole['permissions'],
  existing?: IRole['permissions'],
): string | undefined {
  for (const [type, block] of Object.entries(permissions)) {
    if (!validatedRolePermissionTypes.has(type)) continue;
    const parsed = leafFeaturePermissionPatchSchema.safeParse(block);
    if (!parsed.success) return `Invalid permissions for ${type}`;
    if (
      type === PermissionTypes.LEAF_EMAIL &&
      (['CREATE', 'UPDATE', 'DELETE'] as const).some(
        (bit) => parsed.data[bit] === true && existing?.LEAF_EMAIL?.[bit] !== true,
      )
    ) {
      return `${type} write permissions are not available yet`;
    }
  }
  return undefined;
}

/** Case-insensitive check — the legacy roles route uppercases params. */
function isSystemRoleName(name: string): boolean {
  return systemRoleValues.has(name.toUpperCase());
}

const MAX_NAME_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 2000;
const CONTROL_CHAR_RE = /\p{Cc}/u;
/**
 * Role names that would create semantically ambiguous URLs.
 * e.g. GET /api/admin/roles/members — is that "list roles" or "get role named members"?
 * Express routing resolves this correctly (single vs multi-segment), but the URLs
 * are confusing for API consumers. Keep in sync with sub-path routes in routes/admin/roles.js.
 */
const RESERVED_ROLE_NAMES = new Set(['members', 'permissions']);
const DUPLICATE_ROLE_NAME_IN_SCOPE = 'ROLE_NAME_DUPLICATED_IN_SCOPE';

function validateNameParam(name: string): string | null {
  if (!name || typeof name !== 'string') {
    return 'name parameter is required';
  }
  if (name.length > MAX_NAME_LENGTH) {
    return `name must not exceed ${MAX_NAME_LENGTH} characters`;
  }
  if (CONTROL_CHAR_RE.test(name)) {
    return 'name contains invalid characters';
  }
  return null;
}

function validateRoleName(name: unknown, required: boolean): string | null {
  if (name === undefined) {
    return required ? 'name is required' : null;
  }
  if (typeof name !== 'string' || !name.trim()) {
    return required ? 'name is required' : 'name must be a non-empty string';
  }
  const trimmed = name.trim();
  if (trimmed.length > MAX_NAME_LENGTH) {
    return `name must not exceed ${MAX_NAME_LENGTH} characters`;
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return 'name contains invalid characters';
  }
  if (RESERVED_ROLE_NAMES.has(trimmed)) {
    return 'name is a reserved path segment';
  }
  return null;
}

function validateDescription(description: unknown): string | null {
  if (description === undefined) {
    return null;
  }
  if (typeof description !== 'string') {
    return 'description must be a string';
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return `description must not exceed ${MAX_DESCRIPTION_LENGTH} characters`;
  }
  return null;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  return typeof error.code === 'string' ? error.code : undefined;
}

function getSafeErrorMessage(error: unknown): string {
  const code = getErrorCode(error);
  if (code === 'ROLE_DELETION_TRANSACTION_ABORTED') {
    return 'Role deletion transaction was aborted';
  }
  if (code === 'ROLE_RENAME_STATE_UNCERTAIN') {
    return 'Role rename state could not be confirmed; verify it before retrying';
  }
  if (code === 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED' || code?.startsWith('ROLE_CACHE_')) {
    return 'Role access cache state could not be confirmed';
  }
  if (code?.startsWith('ROLE_SAFETY_')) {
    return 'Role change could not be completed safely';
  }
  return 'Role operation could not be completed safely';
}

function createRoleAccessCacheInvalidationError(cause: unknown): Error & { code: string } {
  return Object.assign(
    new Error('Role deletion committed, but prompt group access cache invalidation failed.', {
      cause,
    }),
    { code: 'ROLE_CACHE_INVALIDATION_FAILED' },
  );
}

function isRoleCoordinationFailure(error: unknown): boolean {
  const code = getErrorCode(error);
  return (
    code?.startsWith('ROLE_CACHE_') === true ||
    code?.startsWith('ROLE_SAFETY_') === true ||
    code === 'ROLE_RENAME_STATE_UNCERTAIN' ||
    code === 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED'
  );
}

interface RoleNameParams {
  name: string;
}

interface RoleMemberParams extends RoleNameParams {
  userId: string;
}

interface RoleIdParams {
  roleId: string;
}

interface RoleIdMemberParams extends RoleIdParams {
  userId: string;
}

export type RoleListItem = {
  _id: Types.ObjectId | string;
  name: string;
  description?: string;
  tenantId?: string | null;
  scope?: 'system' | 'tenant';
};

type AdminRoleDeletionOptions = {
  id?: Types.ObjectId | string;
  prepare?: () => Promise<void>;
  cascade?: (session: ClientSession) => Promise<void>;
};

type AdminRoleDeletionArgument = Types.ObjectId | string | AdminRoleDeletionOptions;

export interface AdminRolesDeps {
  onBrowserAccessMutation?: BrowserAccessMutationHandler;
  listRoles: (options?: { limit?: number; offset?: number }) => Promise<RoleListItem[]>;
  countRoles: () => Promise<number>;
  getRoleByName: (name: string, fields?: string | string[] | null) => Promise<IRole | null>;
  getRoleById: (roleId: Types.ObjectId | string) => Promise<IRole | null>;
  createRoleByName: (roleData: Partial<IRole>) => Promise<IRole>;
  updateRoleByName: (name: string, updates: Partial<IRole>) => Promise<IRole | null>;
  updateRoleById: (
    roleId: Types.ObjectId | string,
    updates: Partial<IRole>,
  ) => Promise<IRole | null>;
  renameRoleById: (
    roleId: Types.ObjectId | string,
    newName: string,
    updates?: Partial<IRole>,
  ) => Promise<IRole | null>;
  renameRoleByName: (
    currentName: string,
    newName: string,
    updates?: Partial<IRole>,
  ) => Promise<IRole | null>;
  updateAccessPermissions: (
    name: string,
    perms: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ) => Promise<void>;
  deleteRoleByName: (
    name: string,
    expectedRoleIdOrOptions?: AdminRoleDeletionArgument,
    options?: Omit<AdminRoleDeletionOptions, 'id'>,
  ) => Promise<IRole | null>;
  findUser: (
    criteria: FilterQuery<IUser>,
    fields?: string | string[] | null,
  ) => Promise<IUser | null>;
  updateUsersRoleByIds: (
    userIds: string[],
    newRole: string,
    options?: {
      expectedCurrentRole?: string | null;
      expectedTenantId?: string | null;
      minimumRemainingInRole?: number;
    },
  ) => Promise<void>;
  findUserIdsByRole: (roleName: string, options?: { session?: ClientSession }) => Promise<string[]>;
  listUsersByRole: (
    roleName: string,
    options?: { limit?: number; offset?: number },
  ) => Promise<IUser[]>;
  countUsersByRole: (roleName: string) => Promise<number>;
  listUsersByRoleId: (
    roleId: Types.ObjectId | string,
    options?: { limit?: number; offset?: number },
  ) => Promise<IUser[]>;
  countUsersByRoleId: (roleId: Types.ObjectId | string) => Promise<number>;
  roleAllowsMemberScope: (
    roleId: Types.ObjectId | string,
    tenantId: string | null,
  ) => Promise<boolean>;
  countRolesByNameInScope: (roleName: string, tenantId: string | null) => Promise<number>;
  countUsersByRoleInScope: (roleName: string, tenantId: string | null) => Promise<number>;
  /** Removes the per-principal config override (keyed by type + name, not ObjectId). */
  deleteConfig: (
    principalType: PrincipalType,
    principalId: string | Types.ObjectId,
    session?: ClientSession,
  ) => Promise<IConfig | null>;
  /** Removes all ACL entries scoped to this principal. */
  deleteAclEntries: (
    filter: {
      principalType: PrincipalType;
      principalId: string | Types.ObjectId;
    },
    options?: { session?: ClientSession },
  ) => Promise<unknown>;
  /** Invalidates cached PROMPTGROUP access IDs after role ACLs are revoked. */
  invalidatePromptGroupAccessContext: () => Promise<void>;
  /** Removes all system capability grants held by this principal and returns
   * the removed grants so each can be audited. */
  deleteGrantsForPrincipal: (
    principalType: PrincipalType,
    principalId: string | Types.ObjectId,
    options?: { tenantId?: string; session?: ClientSession },
  ) => Promise<ISystemGrant[]>;
  /** Ensures audit indexes exist before a role-deletion Mongo transaction starts. */
  prepareAuditLogIndexes: () => Promise<void>;
  recordAuditEntry?: RecordAuditEntry;
  /** When true, a failed audit write surfaces as a 5xx after the mutation has
   * been persisted. Defaults to fail-open. */
  auditFailClosed?: boolean;
}

/** Account ids per entry, so a large role is audited in a few ordered writes. */
const AUDIT_MEMBER_CHUNK = 100;

/** Changing who holds ADMIN is the most sensitive membership change. */
function memberChangeSeverity(...roles: Array<string | undefined>): AuditSeverity {
  return roles.includes(SystemRoles.ADMIN) ? 'critical' : 'warning';
}

function roleTarget(name: string) {
  return { type: 'role', id: name, name };
}

export function createAdminRolesHandlers(deps: AdminRolesDeps): {
  listRoles: (req: ServerRequest, res: Response) => Promise<Response>;
  getRole: (req: ServerRequest, res: Response) => Promise<Response>;
  getRoleById: (req: ServerRequest, res: Response) => Promise<Response>;
  createRole: (req: ServerRequest, res: Response) => Promise<Response>;
  updateRole: (req: ServerRequest, res: Response) => Promise<Response>;
  updateRoleById: (req: ServerRequest, res: Response) => Promise<Response>;
  updateRolePermissionsById: (req: ServerRequest, res: Response) => Promise<Response>;
  deleteRole: (req: ServerRequest, res: Response) => Promise<Response>;
  getRoleMembers: (req: ServerRequest, res: Response) => Promise<Response>;
  addRoleMember: (req: ServerRequest, res: Response) => Promise<Response>;
  removeRoleMember: (req: ServerRequest, res: Response) => Promise<Response>;
  getRoleMembersById: (req: ServerRequest, res: Response) => Promise<Response>;
  addRoleMemberById: (req: ServerRequest, res: Response) => Promise<Response>;
  removeRoleMemberById: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    listRoles,
    countRoles,
    getRoleByName,
    getRoleById,
    createRoleByName,
    updateRoleByName,
    updateRoleById,
    renameRoleById,
    renameRoleByName,
    updateAccessPermissions,
    deleteRoleByName,
    findUser,
    updateUsersRoleByIds,
    findUserIdsByRole,
    listUsersByRole,
    countUsersByRole,
    listUsersByRoleId,
    countUsersByRoleId,
    roleAllowsMemberScope,
    countRolesByNameInScope,
    countUsersByRoleInScope,
    deleteConfig,
    deleteAclEntries,
    deleteGrantsForPrincipal,
    prepareAuditLogIndexes,
    recordAuditEntry,
    auditFailClosed,
    invalidatePromptGroupAccessContext,
  } = deps;

  const emitAudit = createAdminAuditEmitter({
    recordAuditEntry,
    failClosed: auditFailClosed,
    logPrefix: '[adminRoles]',
  });
  /** Role deletion revokes access, so its lifecycle entries are always fail-open. */
  const emitRevocationAudit = createAdminAuditEmitter({
    recordAuditEntry,
    logPrefix: '[adminRoles]',
  });

  async function notifyBrowserAccess(
    req: ServerRequest,
    actorIds: readonly string[],
    roleName: string,
  ) {
    try {
      await deps.onBrowserAccessMutation?.(req, actorIds, { roleName });
      return undefined;
    } catch {
      return new Error('BROWSER_REVOCATION_UNAVAILABLE');
    }
  }

  async function listRolesHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const [roles, total] = await Promise.all([listRoles({ limit, offset }), countRoles()]);
      const scopedRoles = roles.map((role) => ({
        ...role,
        scope: role.tenantId == null ? 'system' : 'tenant',
      }));
      return res.status(200).json({ roles: scopedRoles, total, limit, offset });
    } catch (error) {
      logger.error('[adminRoles] listRoles error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to list roles' });
    }
  }

  async function getRoleHandler(req: ServerRequest, res: Response) {
    try {
      const { name } = req.params as RoleNameParams;
      const paramError = validateNameParam(name);
      if (paramError) {
        return res.status(400).json({ error: paramError });
      }
      const role = await getRoleByName(name);
      if (!role) {
        return res.status(404).json({ error: 'Role not found' });
      }
      return res.status(200).json({ role });
    } catch (error) {
      logger.error('[adminRoles] getRole error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to get role' });
    }
  }

  async function getRoleByIdHandler(req: ServerRequest, res: Response) {
    const { roleId } = req.params as { roleId: string };
    if (!isValidObjectIdString(roleId)) {
      return res.status(400).json({ error: 'Invalid role id' });
    }
    try {
      const role = await getRoleById(roleId);
      if (!role) {
        return res.status(404).json({ error: 'Role not found' });
      }
      return res.status(200).json({ role });
    } catch (error) {
      logger.error('[adminRoles] getRoleById error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to get role' });
    }
  }

  async function createRoleHandler(req: ServerRequest, res: Response) {
    try {
      const { name, description, permissions } = req.body as {
        name?: string;
        description?: string;
        permissions?: IRole['permissions'];
      };
      const nameError = validateRoleName(name, true);
      if (nameError) {
        return res.status(400).json({ error: nameError });
      }
      const descError = validateDescription(description);
      if (descError) {
        return res.status(400).json({ error: descError });
      }
      if (
        permissions !== undefined &&
        (permissions === null || typeof permissions !== 'object' || Array.isArray(permissions))
      ) {
        return res.status(400).json({ error: 'permissions must be an object' });
      }
      const roleData: Partial<IRole> = {
        name: (name as string).trim(),
        permissions: permissions ?? {},
      };
      if (permissions !== undefined) {
        const permissionError = validateLeafPermissions(permissions);
        if (permissionError) return res.status(400).json({ error: permissionError });
      }
      if (description !== undefined) {
        roleData.description = description;
      }
      const role = await createRoleByName(roleData);
      const changes = diffRolePermissions(undefined, role.permissions);
      await emitAudit(req, {
        action: 'role.created',
        target: roleTarget(role.name),
        metadata: { permissions: changes.join(', ') || null },
      });
      return res.status(201).json({ role });
    } catch (error) {
      logger.error('[adminRoles] createRole error:', getSafeErrorMetadata(error));
      if (error instanceof RoleConflictError) {
        return res.status(409).json({ error: error.message });
      }
      return res.status(500).json({ error: 'Failed to create role' });
    }
  }

  async function updateRoleHandler(req: ServerRequest, res: Response) {
    try {
      const { name } = req.params as RoleNameParams;
      const paramError = validateNameParam(name);
      if (paramError) {
        return res.status(400).json({ error: paramError });
      }
      const body = req.body as { name?: string; description?: string };
      const nameError = validateRoleName(body.name, false);
      if (nameError) {
        return res.status(400).json({ error: nameError });
      }
      const descError = validateDescription(body.description);
      if (descError) {
        return res.status(400).json({ error: descError });
      }

      const trimmedName = body.name?.trim() ?? '';
      const isRename = trimmedName !== '' && trimmedName !== name;

      if (isRename && isSystemRoleName(name)) {
        return res.status(403).json({ error: 'Cannot rename system role' });
      }
      if (isRename && isSystemRoleName(trimmedName)) {
        return res.status(403).json({ error: 'Cannot use a reserved system role name' });
      }

      const existing = await getRoleByName(name);
      if (!existing) {
        return res.status(404).json({ error: 'Role not found' });
      }

      if (isRename) {
        const duplicate = await getRoleByName(trimmedName);
        if (duplicate) {
          return res.status(409).json({ error: `Role "${trimmedName}" already exists` });
        }
      }

      const updates: Partial<IRole> = {};
      if (isRename) {
        updates.name = trimmedName;
      }
      /** A description equal to the stored one is not a change: no write and no audit entry. */
      if (body.description !== undefined && body.description !== existing.description) {
        updates.description = body.description;
      }

      if (Object.keys(updates).length === 0) {
        return res.status(200).json({ role: existing });
      }

      if (isRename) {
        const descUpdate =
          updates.description !== undefined ? { description: updates.description } : undefined;
        const role = await renameRoleByName(name, trimmedName, descUpdate);
        if (!role) {
          return res.status(404).json({ error: 'Role not found' });
        }
        await emitAudit(req, {
          action: 'role.updated',
          target: roleTarget(trimmedName),
          metadata: { previousName: name, descriptionChanged: descUpdate !== undefined },
        });
        return res.status(200).json({ role });
      }

      const role = await updateRoleByName(name, updates);
      if (!role) {
        return res.status(404).json({ error: 'Role not found' });
      }
      await emitAudit(req, {
        action: 'role.updated',
        target: roleTarget(name),
        metadata: { descriptionChanged: true },
      });
      return res.status(200).json({ role });
    } catch (error) {
      if (error instanceof RoleConflictError) {
        return res.status(409).json({ error: error.message });
      }
      if (isRoleCoordinationFailure(error)) {
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      }
      logger.error('[adminRoles] updateRole error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to update role' });
    }
  }

  async function updateRoleByIdHandler(req: ServerRequest, res: Response) {
    const { roleId } = req.params as { roleId: string };
    if (!isValidObjectIdString(roleId)) {
      return res.status(400).json({ error: 'Invalid role id' });
    }
    try {
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Role update object is required' });
      }
      const body = req.body as { description?: string; name?: unknown };
      const nameError = validateRoleName(body.name, false);
      if (nameError) return res.status(400).json({ error: nameError });
      const descError = validateDescription(body.description);
      if (descError) {
        return res.status(400).json({ error: descError });
      }
      const existing = await getRoleById(roleId);
      if (!existing) {
        return res.status(404).json({ error: 'Role not found' });
      }
      const nextName = typeof body.name === 'string' ? body.name.trim() : existing.name;
      const isRename = nextName !== existing.name;
      if (isRename && (isSystemRoleName(existing.name) || isSystemRoleName(nextName))) {
        return res.status(403).json({ error: 'System role names cannot be changed' });
      }
      const descriptionChanged =
        body.description !== undefined && body.description !== existing.description;
      if (!isRename && !descriptionChanged) {
        return res.status(200).json({ role: existing });
      }
      const role = await inRoleScope(existing, async () =>
        isRename
          ? await renameRoleById(
              roleId,
              nextName,
              descriptionChanged ? { description: body.description } : undefined,
            )
          : await updateRoleById(roleId, { description: body.description }),
      );
      if (!role) {
        return res.status(404).json({ error: 'Role not found' });
      }
      await emitAudit(req, {
        action: 'role.updated',
        target: roleTarget(role.name),
        metadata: {
          roleId,
          ...(isRename ? { previousName: existing.name } : {}),
          ...(descriptionChanged ? { descriptionChanged: true } : {}),
        },
      });
      return res.status(200).json({ role });
    } catch (error) {
      if (error instanceof RoleConflictError) {
        return res.status(409).json({ error: error.message });
      }
      if (isRoleCoordinationFailure(error)) {
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      }
      logger.error('[adminRoles] updateRoleById error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to update role' });
    }
  }

  async function updateRolePermissionsByIdHandler(req: ServerRequest, res: Response) {
    const { roleId } = req.params as { roleId: string };
    if (!isValidObjectIdString(roleId)) {
      return res.status(400).json({ error: 'Invalid role id' });
    }
    try {
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'permissions object is required' });
      }
      const { permissions } = req.body as { permissions?: Record<string, Record<string, boolean>> };
      if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) {
        return res.status(400).json({ error: 'permissions object is required' });
      }
      const existing = await getRoleById(roleId);
      if (!existing) {
        return res.status(404).json({ error: 'Role not found' });
      }
      const duplicateCount = await inRoleScope(existing, () =>
        countRolesByNameInScope(existing.name, existing.tenantId ?? null),
      );
      if (duplicateCount > 1) {
        return res.status(409).json({
          code: DUPLICATE_ROLE_NAME_IN_SCOPE,
          error:
            'Role name is duplicated in this scope; reconcile duplicates before changing permissions',
        });
      }
      const permissionError = validateLeafPermissions(permissions, existing.permissions);
      if (permissionError) {
        return res.status(400).json({ error: permissionError });
      }
      // Do not replay legacy enabled write bits from a stale role snapshot.
      const emailPermissions = permissions.LEAF_EMAIL;
      const update = emailPermissions
        ? {
            ...permissions,
            LEAF_EMAIL: Object.fromEntries(
              Object.entries(emailPermissions).filter(
                ([key, value]) => !(['CREATE', 'UPDATE', 'DELETE'].includes(key) && value === true),
              ),
            ),
          }
        : permissions;
      const updated = await inRoleScope(existing, async () => {
        await updateAccessPermissions(existing.name, update, existing);
        return await getRoleById(roleId);
      });
      if (!updated) {
        return res.status(404).json({ error: 'Role not found' });
      }
      const changes = diffRolePermissions(existing.permissions, updated.permissions);
      let browserAccessError: Error | undefined;
      if (changes.some((change) => change.startsWith(`${PermissionTypes.BROWSER}.`))) {
        browserAccessError = await notifyBrowserAccess(
          req,
          await inRoleScope(existing, () => findUserIdsByRole(existing.name)),
          updated.name,
        );
      }
      if (changes.length > 0) {
        await emitAudit(req, {
          action: 'role.permissions_updated',
          severity: 'warning',
          target: roleTarget(updated.name),
          metadata: { changes: changes.join(', '), changeCount: changes.length, roleId },
        });
      }
      if (browserAccessError) throw browserAccessError;
      return res.status(200).json({ role: updated });
    } catch (error) {
      logger.error('[adminRoles] updateRolePermissionsById error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to update role permissions' });
    }
  }

  async function deleteRoleHandler(req: ServerRequest, res: Response) {
    /** Set once the deletion attempt is recorded; the outer catch uses it for unexpected failures. */
    let recordOutcome:
      | ((
          outcome: 'success' | 'failure',
          code?: string,
          metadata?: Record<string, string | number>,
        ) => Promise<void>)
      | undefined;
    try {
      const { name } = req.params as RoleNameParams;
      const paramError = validateNameParam(name);
      if (paramError) {
        return res.status(400).json({ error: paramError });
      }
      if (isSystemRoleName(name)) {
        return res.status(403).json({ error: 'Cannot delete system role' });
      }

      const existing = await getRoleByName(name);
      if (!existing) {
        try {
          /**
           * A retry after a committed deletion must still be able to repair the
           * access cache even though the role document is already absent.
           */
          await invalidatePromptGroupAccessContext();
        } catch (error) {
          logger.error(
            '[adminRoles] access cache invalidation failed while recovering a deleted role:',
            getSafeErrorMetadata(error),
          );
          return res.status(503).json({
            code: 'ROLE_CACHE_INVALIDATION_FAILED',
            error: 'The role is absent, but prompt-group access cache state is unconfirmed.',
            success: false,
            role: { name, state: 'absent' },
            accessCache: { state: 'uncertain', retryable: true },
            recovery: { method: 'DELETE', retryable: true },
          });
        }
        return res.status(404).json({
          code: 'ROLE_NOT_FOUND',
          error: 'Role not found',
          role: { name, state: 'absent' },
          accessCache: { state: 'invalidated' },
        });
      }
      const roleId = existing._id;
      if (!roleId) {
        return res.status(500).json({
          code: 'ROLE_IDENTITY_UNAVAILABLE',
          error: 'Role deletion is blocked because its identity could not be confirmed',
        });
      }
      const target = roleTarget(name);
      const attempt = emitRevocationAudit(req, {
        action: 'role.deleted',
        outcome: 'pending',
        severity: 'warning',
        target,
      });
      recordOutcome = async (outcome, code, metadata) => {
        await attempt;
        await emitRevocationAudit(req, {
          action: 'role.deleted',
          outcome,
          severity: 'warning',
          target,
          ...(code || metadata ? { metadata: { ...(code ? { code } : {}), ...metadata } } : {}),
        });
      };

      let memberIds: string[] = [];
      let auditSummary:
        | { state: 'not_required'; attemptedEntries: 0; failedEntries: 0 }
        | { state: 'recorded'; attemptedEntries: number; failedEntries: 0 } = {
        state: 'not_required',
        attemptedEntries: 0,
        failedEntries: 0,
      };
      const tenantId = req.user?.tenantId;
      const deleted = await deleteRoleByName(name, roleId, {
        prepare: prepareAuditLogIndexes,
        cascade: async (session) => {
          memberIds = await findUserIdsByRole(name, { session });
          await deleteConfig(PrincipalType.ROLE, name, session);
          await deleteAclEntries(
            { principalType: PrincipalType.ROLE, principalId: name },
            { session },
          );
          const grants = await deleteGrantsForPrincipal(PrincipalType.ROLE, name, {
            tenantId,
            session,
          });
          if (grants.length === 0) {
            auditSummary = {
              state: 'not_required',
              attemptedEntries: 0,
              failedEntries: 0,
            };
            return;
          }

          const user = req.user;
          const userId = user?._id?.toString() ?? user?.id;
          if (!recordAuditEntry || !user || !userId) {
            throw new Error(
              'Grant-removal audit cannot be written without an audit writer and actor.',
            );
          }
          const actorName = user.name || user.username || user.email || userId;
          const context = buildAuditContext(req);
          for (const grant of grants) {
            const recorded = await recordAuditEntry(
              {
                action: 'grant.removed',
                outcome: 'success',
                severity: 'warning',
                actor: { type: 'user', id: userId, name: actorName },
                target: { type: PrincipalType.ROLE, id: name, name },
                metadata: { capability: grant.capability },
                context,
                tenantId: grant.tenantId,
              },
              { failClosed: true, session },
            );
            if (recorded == null) {
              throw new Error(`Grant-removal audit was not recorded for ${grant.capability}.`);
            }
          }
          auditSummary = {
            state: 'recorded',
            attemptedEntries: grants.length,
            failedEntries: 0,
          };
        },
      });
      if (!deleted) {
        await recordOutcome('failure', 'not_found');
        return res.status(404).json({ error: 'Role not found' });
      }

      const browserAccessError = await notifyBrowserAccess(req, memberIds, SystemRoles.USER);

      try {
        await invalidatePromptGroupAccessContext();
      } catch (error) {
        logger.error(
          '[adminRoles] access cache invalidation failed after role deletion:',
          getSafeErrorMetadata(error),
        );
        throw createRoleAccessCacheInvalidationError(error);
      }

      for (let i = 0; i < memberIds.length; i += AUDIT_MEMBER_CHUNK) {
        const chunk = memberIds.slice(i, i + AUDIT_MEMBER_CHUNK);
        await emitRevocationAudit(req, {
          action: 'role.member_removed',
          severity: memberChangeSeverity(name),
          target,
          metadata: {
            userIds: chunk.join(','),
            count: chunk.length,
            newRole: SystemRoles.USER,
            cause: 'role_deleted',
          },
        });
      }
      if (browserAccessError) throw browserAccessError;
      await recordOutcome('success', undefined, {
        grantsRemoved: auditSummary.attemptedEntries,
        membersReassigned: memberIds.length,
      });

      return res
        .status(200)
        .json(
          auditSummary.state === 'not_required'
            ? { success: true }
            : { success: true, audit: auditSummary },
        );
    } catch (error) {
      await recordOutcome?.('failure', getErrorCode(error) ?? 'ROLE_DELETE_FAILED');
      if (error instanceof RoleConflictError) {
        return res.status(409).json({ error: error.message });
      }
      if (getErrorCode(error) === 'ROLE_DELETION_TRANSACTION_ABORTED') {
        return res.status(500).json({
          code: 'ROLE_DELETION_TRANSACTION_ABORTED',
          error: getSafeErrorMessage(error),
          success: false,
          role: { name: (req.params as RoleNameParams).name, state: 'present' },
        });
      }
      if (getErrorCode(error) === 'ROLE_CACHE_INVALIDATION_FAILED') {
        const name = (req.params as RoleNameParams).name;
        return res.status(503).json({
          code: 'ROLE_CACHE_INVALIDATION_FAILED',
          error: 'The role was deleted, but prompt-group access cache state is unconfirmed.',
          success: false,
          role: { name, state: 'deleted' },
          accessCache: { state: 'uncertain', retryable: true },
          recovery: { method: 'DELETE', retryable: true },
        });
      }
      if (isRoleCoordinationFailure(error)) {
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      }
      logger.error('[adminRoles] deleteRole error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to delete role' });
    }
  }

  async function getRoleMembersHandler(req: ServerRequest, res: Response) {
    try {
      const { name } = req.params as RoleNameParams;
      const paramError = validateNameParam(name);
      if (paramError) {
        return res.status(400).json({ error: paramError });
      }
      const existing = await getRoleByName(name);
      if (!existing) {
        return res.status(404).json({ error: 'Role not found' });
      }

      const { limit, offset } = parsePagination(req.query);

      const [users, total] = await Promise.all([
        listUsersByRole(name, { limit, offset }),
        countUsersByRole(name),
      ]);
      const members: AdminMember[] = users.map((u) => ({
        userId: u._id?.toString() ?? '',
        name: u.name ?? u._id?.toString() ?? '',
        email: u.email ?? '',
        avatarUrl: u.avatar,
      }));
      return res.status(200).json({ members, total, limit, offset });
    } catch (error) {
      logger.error('[adminRoles] getRoleMembers error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to get role members' });
    }
  }

  async function addRoleMemberHandler(req: ServerRequest, res: Response) {
    try {
      const { name } = req.params as RoleNameParams;
      const paramError = validateNameParam(name);
      if (paramError) {
        return res.status(400).json({ error: paramError });
      }
      const { userId } = req.body as { userId: string };

      if (!userId || typeof userId !== 'string') {
        return res.status(400).json({ error: 'userId is required' });
      }
      if (!isValidObjectIdString(userId)) {
        return res.status(400).json({ error: 'Invalid user ID format' });
      }

      if (isSystemRoleName(name) && name !== SystemRoles.ADMIN) {
        return res.status(403).json({ error: 'Cannot directly assign members to a system role' });
      }

      const existing = await getRoleByName(name);
      if (!existing) {
        return res.status(404).json({ error: 'Role not found' });
      }

      const user = await findUser({ _id: userId });
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      if (user.role === name) {
        return res.status(200).json({ success: true });
      }

      if (user.role === SystemRoles.ADMIN && name !== SystemRoles.ADMIN) {
        const adminCount = await countUsersByRole(SystemRoles.ADMIN);
        if (adminCount <= 1) {
          return res.status(400).json({ error: 'Cannot remove the last admin user' });
        }
      }

      await updateUsersRoleByIds([userId], name, {
        expectedCurrentRole: user.role,
        ...(user.role === SystemRoles.ADMIN && name !== SystemRoles.ADMIN
          ? { minimumRemainingInRole: 1 }
          : {}),
      });

      const browserAccessError = await notifyBrowserAccess(req, [userId], name);

      await emitAudit(req, {
        action: 'role.member_added',
        severity: memberChangeSeverity(name, user.role),
        target: roleTarget(name),
        metadata: { userId, previousRole: user.role ?? null },
      });
      /** The single-role write also ends the user's membership of the previous role. */
      if (user.role) {
        await emitAudit(req, {
          action: 'role.member_removed',
          severity: memberChangeSeverity(user.role),
          target: roleTarget(user.role),
          metadata: { userId, newRole: name },
        });
      }
      if (browserAccessError) throw browserAccessError;
      return res.status(200).json({ success: true });
    } catch (error) {
      if (error instanceof RoleConflictError) {
        return res.status(409).json({ error: error.message });
      }
      if (isRoleCoordinationFailure(error)) {
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      }
      logger.error('[adminRoles] addRoleMember error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to add role member' });
    }
  }

  async function removeRoleMemberHandler(req: ServerRequest, res: Response) {
    try {
      const { name, userId } = req.params as RoleMemberParams;
      const paramError = validateNameParam(name);
      if (paramError) {
        return res.status(400).json({ error: paramError });
      }
      if (!isValidObjectIdString(userId)) {
        return res.status(400).json({ error: 'Invalid user ID format' });
      }

      if (isSystemRoleName(name) && name !== SystemRoles.ADMIN) {
        return res.status(403).json({ error: 'Cannot remove members from a system role' });
      }

      const existing = await getRoleByName(name);
      if (!existing) {
        return res.status(404).json({ error: 'Role not found' });
      }

      const user = await findUser({ _id: userId });
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      if (user.role !== name) {
        return res.status(400).json({ error: 'User is not a member of this role' });
      }

      if (name === SystemRoles.ADMIN) {
        const adminCount = await countUsersByRole(SystemRoles.ADMIN);
        if (adminCount <= 1) {
          return res.status(400).json({ error: 'Cannot remove the last admin user' });
        }
      }

      await updateUsersRoleByIds([userId], SystemRoles.USER, {
        expectedCurrentRole: name,
        ...(name === SystemRoles.ADMIN ? { minimumRemainingInRole: 1 } : {}),
      });

      const browserAccessError = await notifyBrowserAccess(req, [userId], SystemRoles.USER);

      await emitAudit(req, {
        action: 'role.member_removed',
        severity: memberChangeSeverity(name),
        target: roleTarget(name),
        metadata: { userId, newRole: SystemRoles.USER },
      });
      if (browserAccessError) throw browserAccessError;
      return res.status(200).json({ success: true });
    } catch (error) {
      if (error instanceof RoleConflictError) {
        return res.status(409).json({ error: error.message });
      }
      if (isRoleCoordinationFailure(error)) {
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      }
      logger.error('[adminRoles] removeRoleMember error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to remove role member' });
    }
  }

  async function getRoleMembersByIdHandler(req: ServerRequest, res: Response) {
    const { roleId } = req.params as RoleIdParams;
    if (!isValidObjectIdString(roleId)) return res.status(400).json({ error: 'Invalid role id' });
    try {
      const role = await getRoleById(roleId);
      if (!role) return res.status(404).json({ error: 'Role not found' });
      if ((await countRolesByNameInScope(role.name, role.tenantId ?? null)) > 1) {
        return res.status(409).json({
          error:
            'Role name is duplicated in this scope; reconcile duplicates before managing members',
        });
      }
      const { limit, offset } = parsePagination(req.query);
      const users = await listUsersByRoleId(roleId, { limit, offset });
      const total = await countUsersByRoleId(roleId);
      const members: AdminMember[] = users.map((u) => ({
        userId: u._id?.toString() ?? '',
        name: u.name ?? u._id?.toString() ?? '',
        email: u.email ?? '',
        avatarUrl: u.avatar,
      }));
      return res.status(200).json({ members, total, limit, offset });
    } catch (error) {
      logger.error('[adminRoles] getRoleMembersById error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to get role members' });
    }
  }

  async function addRoleMemberByIdHandler(req: ServerRequest, res: Response) {
    const { roleId } = req.params as RoleIdParams;
    if (!isValidObjectIdString(roleId)) return res.status(400).json({ error: 'Invalid role id' });
    const { userId } = req.body as { userId?: unknown };
    if (typeof userId !== 'string' || !userId)
      return res.status(400).json({ error: 'userId is required' });
    if (!isValidObjectIdString(userId))
      return res.status(400).json({ error: 'Invalid user ID format' });
    try {
      const role = await getRoleById(roleId);
      if (!role) return res.status(404).json({ error: 'Role not found' });
      const tenantId = role.tenantId ?? null;
      if ((await countRolesByNameInScope(role.name, tenantId)) > 1) {
        return res.status(409).json({
          error:
            'Role name is duplicated in this scope; reconcile duplicates before managing members',
        });
      }
      if (isSystemRoleName(role.name) && role.name !== SystemRoles.ADMIN) {
        return res.status(403).json({ error: 'Cannot directly assign members to a system role' });
      }
      const user = await findUser({ _id: userId });
      if (!user || !(await roleAllowsMemberScope(roleId, user.tenantId ?? null)))
        return res.status(404).json({ error: 'User not found' });
      const memberTenant = user.tenantId ?? null;
      if (user.role === role.name) return res.status(200).json({ success: true });

      const movesLastAdmin = user.role === SystemRoles.ADMIN && role.name !== SystemRoles.ADMIN;
      if (movesLastAdmin && (await countUsersByRoleInScope(SystemRoles.ADMIN, memberTenant)) <= 1) {
        return res.status(400).json({ error: 'Cannot remove the last admin user' });
      }
      await tenantStorage.run(
        { ...tenantStorage.getStore(), tenantId: memberTenant ?? SYSTEM_TENANT_ID },
        async () =>
          updateUsersRoleByIds([userId], role.name, {
            expectedCurrentRole: user.role ?? null,
            expectedTenantId: memberTenant,
            ...(movesLastAdmin ? { minimumRemainingInRole: 1 } : {}),
          }),
      );
      const browserAccessError = await notifyBrowserAccess(req, [userId], role.name);
      await emitAudit(req, {
        action: 'role.member_added',
        severity: memberChangeSeverity(role.name, user.role),
        target: roleTarget(role.name),
        metadata: { roleId, userId, previousRole: user.role ?? null },
      });
      if (user.role) {
        await emitAudit(req, {
          action: 'role.member_removed',
          severity: memberChangeSeverity(user.role),
          target: roleTarget(user.role),
          metadata: { roleId, userId, newRole: role.name },
        });
      }
      if (browserAccessError) throw browserAccessError;
      return res.status(200).json({ success: true });
    } catch (error) {
      if (error instanceof RoleConflictError) return res.status(409).json({ error: error.message });
      if (isRoleCoordinationFailure(error))
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      logger.error('[adminRoles] addRoleMemberById error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to add role member' });
    }
  }

  async function removeRoleMemberByIdHandler(req: ServerRequest, res: Response) {
    const { roleId, userId } = req.params as RoleIdMemberParams;
    if (!isValidObjectIdString(roleId)) return res.status(400).json({ error: 'Invalid role id' });
    if (!isValidObjectIdString(userId))
      return res.status(400).json({ error: 'Invalid user ID format' });
    try {
      const role = await getRoleById(roleId);
      if (!role) return res.status(404).json({ error: 'Role not found' });
      const tenantId = role.tenantId ?? null;
      if ((await countRolesByNameInScope(role.name, tenantId)) > 1) {
        return res.status(409).json({
          error:
            'Role name is duplicated in this scope; reconcile duplicates before managing members',
        });
      }
      if (isSystemRoleName(role.name) && role.name !== SystemRoles.ADMIN) {
        return res.status(403).json({ error: 'Cannot remove members from a system role' });
      }
      const user = await findUser({ _id: userId });
      if (!user || !(await roleAllowsMemberScope(roleId, user.tenantId ?? null)))
        return res.status(404).json({ error: 'User not found' });
      const memberTenant = user.tenantId ?? null;
      if (user.role !== role.name)
        return res.status(400).json({ error: 'User is not a member of this role' });

      const protectsLastAdmin = role.name === SystemRoles.ADMIN;
      if (protectsLastAdmin && (await countUsersByRoleInScope(role.name, memberTenant)) <= 1) {
        return res.status(400).json({ error: 'Cannot remove the last admin user' });
      }
      // User.role stores a role name, so removing a tenant member requires a
      // USER role in that same trusted tenant scope. getRoleByName creates a
      // missing system role within the active tenant ALS; never fall back to a
      // global USER role for a tenant user.
      const userRole = await tenantStorage.run(
        { ...tenantStorage.getStore(), tenantId: memberTenant ?? SYSTEM_TENANT_ID },
        async () => await getRoleByName(SystemRoles.USER),
      );
      if (!userRole || !(await roleAllowsMemberScope(userRole._id, memberTenant))) {
        return res.status(409).json({ error: 'A USER role is unavailable in this scope' });
      }
      await tenantStorage.run(
        { ...tenantStorage.getStore(), tenantId: memberTenant ?? SYSTEM_TENANT_ID },
        async () =>
          updateUsersRoleByIds([userId], SystemRoles.USER, {
            expectedCurrentRole: role.name,
            expectedTenantId: memberTenant,
            ...(protectsLastAdmin ? { minimumRemainingInRole: 1 } : {}),
          }),
      );
      const browserAccessError = await notifyBrowserAccess(req, [userId], SystemRoles.USER);
      await emitAudit(req, {
        action: 'role.member_removed',
        severity: memberChangeSeverity(role.name),
        target: roleTarget(role.name),
        metadata: { roleId, userId, newRole: SystemRoles.USER },
      });
      if (browserAccessError) throw browserAccessError;
      return res.status(200).json({ success: true });
    } catch (error) {
      if (error instanceof RoleConflictError) return res.status(409).json({ error: error.message });
      if (isRoleCoordinationFailure(error))
        return res.status(503).json({ error: getSafeErrorMessage(error) });
      logger.error('[adminRoles] removeRoleMemberById error:', getSafeErrorMetadata(error));
      return res.status(500).json({ error: 'Failed to remove role member' });
    }
  }

  return {
    listRoles: listRolesHandler,
    getRole: getRoleHandler,
    getRoleById: getRoleByIdHandler,
    createRole: createRoleHandler,
    updateRole: updateRoleHandler,
    updateRoleById: updateRoleByIdHandler,
    updateRolePermissionsById: updateRolePermissionsByIdHandler,
    deleteRole: deleteRoleHandler,
    getRoleMembers: getRoleMembersHandler,
    addRoleMember: addRoleMemberHandler,
    removeRoleMember: removeRoleMemberHandler,
    getRoleMembersById: getRoleMembersByIdHandler,
    addRoleMemberById: addRoleMemberByIdHandler,
    removeRoleMemberById: removeRoleMemberByIdHandler,
  };
}

export interface RolePermissionsUpdateDeps {
  onBrowserAccessMutation?: BrowserAccessMutationHandler;
  findUserIdsByRole?: (roleName: string) => Promise<string[]>;
  getRoleByName: (name: string, fields?: string | string[] | null) => Promise<IRole | null>;
  updateRoleByName: (name: string, updates: Partial<IRole>) => Promise<IRole | null>;
  recordAuditEntry?: RecordAuditEntry;
  /** When true, a failed audit write surfaces as a 5xx after the update has
   * been persisted. Defaults to fail-open. */
  auditFailClosed?: boolean;
}

export interface RolePermissionsUpdateConfig {
  /** Zod object schema for one permission type; parsed as a partial update. */
  schema: { partial: () => { parse: (value: unknown) => Record<string, boolean | undefined> } };
  permissionType: string;
  errorMessage: string;
}

/**
 * Builds the `PUT /api/roles/:roleName/<type>` handler for one permission type:
 * merges the validated partial update into the role's permissions and records
 * a `role.permissions_updated` audit entry when a flag actually changed.
 */
export function createRolePermissionsUpdateHandler(
  deps: RolePermissionsUpdateDeps,
  config: RolePermissionsUpdateConfig,
): (req: ServerRequest, res: Response) => Promise<Response> {
  const { getRoleByName, updateRoleByName, recordAuditEntry, auditFailClosed } = deps;
  const emitAudit = createAdminAuditEmitter({
    recordAuditEntry,
    failClosed: auditFailClosed,
    logPrefix: '[roles]',
  });

  return async function updateRolePermissions(req, res) {
    const { roleName } = req.params as { roleName: string };
    let parsedUpdates: Record<string, boolean | undefined>;
    try {
      parsedUpdates = config.schema.partial().parse(req.body);
    } catch (error) {
      return res
        .status(400)
        .send({ message: config.errorMessage, error: (error as { errors?: unknown }).errors });
    }

    try {
      const role = await getRoleByName(roleName);
      if (!role) {
        return res.status(404).send({ message: 'Role not found' });
      }

      const permissions = (role.permissions ?? {}) as Record<
        string,
        Record<string, boolean | undefined> | undefined
      >;
      const legacyPermissions = (role as unknown as Record<string, unknown>)[
        config.permissionType
      ] as Record<string, boolean | undefined> | undefined;
      const currentPermissions = permissions[config.permissionType] || legacyPermissions || {};

      const mergedPermissions = {
        ...permissions,
        [config.permissionType]: { ...currentPermissions, ...parsedUpdates },
      };
      const updatedRole = await updateRoleByName(roleName, {
        permissions: mergedPermissions as IRole['permissions'],
      });

      const changes = diffRolePermissions(
        { [config.permissionType]: currentPermissions },
        { [config.permissionType]: mergedPermissions[config.permissionType] },
      );
      if (updatedRole && changes.length > 0) {
        let browserAccessError: Error | undefined;
        if (config.permissionType === PermissionTypes.BROWSER && deps.onBrowserAccessMutation) {
          try {
            if (!deps.findUserIdsByRole) throw new Error('BROWSER_REVOCATION_UNAVAILABLE');
            await deps.onBrowserAccessMutation(req, await deps.findUserIdsByRole(roleName), {
              roleName,
            });
          } catch {
            browserAccessError = new Error('BROWSER_REVOCATION_UNAVAILABLE');
          }
        }
        await emitAudit(req, {
          action: 'role.permissions_updated',
          severity: 'warning',
          target: roleTarget(roleName),
          metadata: { changes: changes.join(', '), changeCount: changes.length },
        });
        if (browserAccessError) throw browserAccessError;
      }
      return res.status(200).send(updatedRole);
    } catch (error) {
      logger.error(
        `[roles] ${config.permissionType} permission update failed:`,
        getSafeErrorMetadata(error),
      );
      return res.status(500).send({ message: 'Failed to update role permissions' });
    }
  };
}
