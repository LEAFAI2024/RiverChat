import { z } from 'zod';
import { AdministrationError, OrganizationJoinRequestError } from '@librechat/data-schemas';
import type { AdministrationAccess, OrganizationJoinRequestStore } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';

export interface OrganizationJoinHandlersDeps {
  requests: Pick<OrganizationJoinRequestStore, 'submit' | 'listPending' | 'listForUser' | 'decide'>;
  tenantId(): string;
  readAdministrationAccess(userId: string): Promise<AdministrationAccess>;
  userExists(userId: string): Promise<boolean>;
  readUsers(userIds: readonly string[]): Promise<Array<{ userId: string; name: string | null; email: string | null }>>;
  reportUnavailable(): void;
}
const userId = z.string().regex(/^[a-f\d]{24}$/);
const uuid = z.string().uuid();
const submission = z.object({ requestId: uuid }).strict();
const decision = z.object({ userId, decision: z.enum(['approved', 'rejected']), expectedPolicyRevision: z.number().int().positive(), operationId: uuid }).strict();

export function createOrganizationJoinHandlers(deps: OrganizationJoinHandlersDeps): {
  submit: RequestHandler; list: RequestHandler; decide: RequestHandler; mine: RequestHandler;
} {
  const mine: RequestHandler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = userId.safeParse((req as ServerRequest).user?.id);
    if (!actor.success) { res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!z.object({}).strict().safeParse(req.query).success) { res.status(400).json({ code: 'JOIN_REQUEST_INVALID' }); return; }
    try { res.status(200).json({ requests: await deps.requests.listForUser(deps.tenantId(), actor.data) }); }
    catch { deps.reportUnavailable(); res.status(503).json({ code: 'JOIN_REQUEST_UNAVAILABLE' }); }
  };
  const boundary = (action: 'submit' | 'list' | 'decide'): RequestHandler => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = userId.safeParse((req as ServerRequest).user?.id);
    if (!actor.success) { res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' }); return; }
    const company = uuid.safeParse(req.params.companyId);
    const request = action === 'decide' ? uuid.safeParse(req.params.requestId) : undefined;
    const input = action === 'submit' ? submission.safeParse(req.body) : action === 'decide' ? decision.safeParse(req.body) : undefined;
    if (!company.success || !z.object({}).strict().safeParse(req.query).success || (action === 'decide' && !request?.success) || (action !== 'list' && !input?.success)) {
      res.status(400).json({ code: 'JOIN_REQUEST_INVALID' }); return;
    }
    try {
      const tenantId = deps.tenantId();
      const companyId = company.data.toLowerCase();
      if (action === 'submit') {
        const data = submission.parse(req.body);
        const result = await deps.requests.submit({ tenantId, companyId, userId: actor.data, requestId: data.requestId });
        res.status(201).json({ request: result }); return;
      }
      const authority = await deps.readAdministrationAccess(actor.data);
      if (authority.userId !== actor.data) throw new Error('JOIN_AUTHORITY_MISMATCH');
      const authorized = authority.isOwner || authority.assignments.some((assignment) => assignment.active && assignment.tenantId === tenantId && assignment.scopeType === 'company' && assignment.scopeId === companyId);
      if (!authorized) { res.status(403).json({ code: 'JOIN_REQUEST_FORBIDDEN' }); return; }
      if (action === 'list') {
        const pending = await deps.requests.listPending(tenantId, companyId);
        const ids = [...new Set(pending.map((entry) => entry.userId))];
        const profiles = ids.length ? await deps.readUsers(ids) : [];
        const allowed = new Set(ids);
        if (profiles.some((profile) => !allowed.has(profile.userId)) || new Set(profiles.map((profile) => profile.userId)).size !== profiles.length) throw new Error('JOIN_PROFILE_SCOPE_MISMATCH');
        const byId = new Map(profiles.map((profile) => [profile.userId, { name: profile.name, email: profile.email }]));
        res.status(200).json({ requests: pending.map((entry) => ({ ...entry, user: byId.get(entry.userId) ?? null })) }); return;
      }
      const data = decision.parse(req.body);
      if (data.expectedPolicyRevision !== authority.policyRevision) { res.status(409).json({ code: 'JOIN_REQUEST_CONFLICT' }); return; }
      if (data.decision === 'approved' && !(await deps.userExists(data.userId))) { res.status(404).json({ code: 'USER_NOT_FOUND' }); return; }
      if (!request?.success) throw new Error('JOIN_REQUEST_INVALID');
      const result = await deps.requests.decide({ tenantId, companyId, userId: data.userId, requestId: request.data, actorUserId: actor.data, policyRevision: authority.policyRevision, decision: data.decision, operationId: data.operationId });
      res.status(200).json({ request: result });
    } catch (error) {
      if (error instanceof AdministrationError) { res.status(error.code === 'ADMINISTRATION_NOT_INITIALIZED' ? 503 : 403).json({ code: error.code }); return; }
      if (error instanceof OrganizationJoinRequestError) { res.status(error.code === 'JOIN_REQUEST_CONFLICT' ? 409 : 404).json({ code: error.code }); return; }
      deps.reportUnavailable(); res.status(503).json({ code: 'JOIN_REQUEST_UNAVAILABLE' });
    }
  };
  return { submit: boundary('submit'), list: boundary('list'), decide: boundary('decide'), mine };
}
