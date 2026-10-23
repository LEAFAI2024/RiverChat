import { Types } from 'mongoose';
import type { ICompanyMailboxDocument, IGroup } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { getSafeErrorMetadata } from '~/utils/errors';

export interface AssignedCompanyMailboxDeps {
  listCompanyMailboxesForUser: (
    tenantId: string,
    userId: Types.ObjectId,
  ) => Promise<ICompanyMailboxDocument[]>;
  findGroupById: (id: Types.ObjectId) => Promise<IGroup | null>;
  logError: (message: string, metadata: ReturnType<typeof getSafeErrorMetadata>) => void;
}

export function createAssignedCompanyMailboxHandler(
  deps: AssignedCompanyMailboxDeps,
): (req: ServerRequest, res: Response) => Promise<unknown> {
  return async function listAssignedMailboxes(
    req: ServerRequest,
    res: Response,
  ): Promise<unknown> {
    const tenantId = req.user?.tenantId;
    const actorId = req.user?._id;
    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    }
    if (!(actorId instanceof Types.ObjectId)) {
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    }

    try {
      const mailboxes = await deps.listCompanyMailboxesForUser(tenantId, actorId);
      const sourceIds = new Set([actorId.toString(), req.user?.idOnTheSource].filter(Boolean));
      const visible = await Promise.all(
        mailboxes.filter((mailbox) => mailbox.active).map(async (mailbox) => {
          const currentMembership = await Promise.all(
            mailbox.grants
              .filter((grant) => grant.userIds.some((id) => id.equals(actorId)))
              .map(async (grant) => {
                const group = await deps.findGroupById(grant.groupId);
                return (
                  group?.tenantId === tenantId &&
                  (group.memberIds ?? []).some((id) => sourceIds.has(String(id)))
                );
              }),
          );
          return currentMembership.some(Boolean)
            ? {
                id: mailbox._id.toString(),
                displayName: mailbox.displayName,
                emailAddress: mailbox.emailAddress,
              }
            : null;
        }),
      );
      return res.status(200).json({ mailboxes: visible.filter((item) => item !== null) });
    } catch (error) {
      deps.logError('[companyEmail] Failed to list assigned mailboxes', getSafeErrorMetadata(error));
      return res.status(500).json({ success: false, error_code: 'COMPANY_MAILBOX_LIST_FAILED' });
    }
  };
}
