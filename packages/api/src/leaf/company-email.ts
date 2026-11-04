import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { AssignedCompanyMailbox } from '@librechat/data-schemas';
import type { NextFunction, Request, Response } from 'express';
import { getSafeErrorMetadata } from '~/utils/errors';

type CompanyEmailRequest = Request & {
  user?: {
    _id?: { toString(): string };
    tenantId?: string;
    idOnTheSource?: string;
    role?: string;
  };
};

type CompanyEmailRole = {
  permissions?: Partial<Record<PermissionTypes, Partial<Record<Permissions, boolean>>>>;
} | null;

export interface CompanyEmailHandlerDeps {
  withTenantContext: (tenantId: string, next: NextFunction) => unknown;
  getRoleByName: (roleName: string) => Promise<CompanyEmailRole>;
  listCompanyMailboxesForUser: (
    tenantId: string,
    userId: string,
  ) => Promise<AssignedCompanyMailbox[]>;
  findGroupById: (id: string) => Promise<{ tenantId?: string; memberIds?: string[] } | null>;
  logError: (message: string, metadata?: ReturnType<typeof getSafeErrorMetadata>) => void;
}

export function createCompanyEmailHandlers(deps: CompanyEmailHandlerDeps): {
  noStore: (req: Request, res: Response, next: NextFunction) => void;
  tenantContext: (
    req: CompanyEmailRequest,
    res: Response,
    next: NextFunction,
  ) => Response | unknown;
  checkReadAccess: (
    req: CompanyEmailRequest,
    res: Response,
    next: NextFunction,
  ) => Promise<unknown>;
  listMailboxes: (req: CompanyEmailRequest, res: Response) => Promise<unknown>;
} {
  function noStore(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }

  function tenantContext(
    req: CompanyEmailRequest,
    res: Response,
    next: NextFunction,
  ): Response | unknown {
    const tenantId = req.user?.tenantId;
    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    }
    return deps.withTenantContext(tenantId, next);
  }

  async function checkReadAccess(
    req: CompanyEmailRequest,
    res: Response,
    next: NextFunction,
  ): Promise<unknown> {
    const roleName = req.user?.role;
    if (typeof roleName !== 'string' || !roleName.trim()) {
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    }
    try {
      const role = await deps.getRoleByName(roleName);
      const permission = role?.permissions?.[PermissionTypes.LEAF_EMAIL];
      if (permission?.[Permissions.USE] === true && permission[Permissions.READ] === true) {
        return next();
      }
      return res.status(403).json({ success: false, error_code: 'EMAIL_ACCESS_DENIED' });
    } catch (error) {
      deps.logError('[companyEmail] Role lookup failed', getSafeErrorMetadata(error));
      return res.status(500).json({ success: false, error_code: 'EMAIL_ROLE_LOOKUP_FAILED' });
    }
  }

  async function listMailboxes(req: CompanyEmailRequest, res: Response): Promise<unknown> {
    const tenantId = req.user?.tenantId;
    const actorId = req.user?._id?.toString();
    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    }
    if (!actorId) {
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    }
    try {
      const mailboxes = await deps.listCompanyMailboxesForUser(tenantId, actorId);
      const sourceIds = new Set([actorId, req.user?.idOnTheSource].filter(Boolean));
      const visible = await Promise.all(
        mailboxes.map(async (mailbox) => {
          const currentMembership = await Promise.all(
            mailbox.grants
              .filter((grant) => grant.userIds.includes(actorId))
              .map(async (grant) => {
                const group = await deps.findGroupById(grant.groupId);
                return (
                  group?.tenantId === tenantId &&
                  (group.memberIds ?? []).some((id) => sourceIds.has(String(id)))
                );
              }),
          );
          return mailbox.active && currentMembership.some(Boolean)
            ? {
                id: mailbox.id,
                displayName: mailbox.displayName,
                emailAddress: mailbox.emailAddress,
              }
            : null;
        }),
      );
      return res.status(200).json({ mailboxes: visible.filter((item) => item !== null) });
    } catch (error) {
      deps.logError(
        '[companyEmail] Failed to list assigned mailboxes',
        getSafeErrorMetadata(error),
      );
      return res.status(500).json({ success: false, error_code: 'COMPANY_MAILBOX_LIST_FAILED' });
    }
  }

  return { noStore, tenantContext, checkReadAccess, listMailboxes };
}
