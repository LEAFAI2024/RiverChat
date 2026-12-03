import { z } from 'zod';
import { AdministrationError, FounderError, organizationProfileSchema } from '@librechat/data-schemas';
import type { AdministrationAccess, AdministrationMethods, OrganizationFounderStore } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';

const input = z.object({ companyId: z.string().uuid().transform((x) => x.toLowerCase()), operationId: z.string().uuid(), name: z.string().trim().min(1).max(200), profile: organizationProfileSchema }).strict();
export function createOnboardingCompanyHandler(deps: {
  tenantId(): string;
  readAdministrationAccess(userId: string): Promise<AdministrationAccess>;
  founders: Pick<OrganizationFounderStore, 'create' | 'read' | 'complete'>;
  bootstrap: AdministrationMethods['bootstrapCompanyFounder'];
  hasReceipt: AdministrationMethods['hasCompanyFounderReceipt'];
  reportFailure(): void;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = z.string().regex(/^[a-f\d]{24}$/).safeParse((req as ServerRequest).user?.id);
    if (!actor.success) { res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' }); return; }
    const data = input.safeParse(req.body);
    if (!data.success || !z.object({}).strict().safeParse(req.query).success) { res.status(400).json({ code: 'COMPANY_REGISTRATION_INVALID' }); return; }
    try {
      const tenantId = deps.tenantId();
      const authority = await deps.readAdministrationAccess(actor.data);
      if (authority.userId !== actor.data) throw new Error('FOUNDER_AUTHORITY_MISMATCH');
      const key = { tenantId, companyId: data.data.companyId, userId: actor.data, operationId: data.data.operationId };
      const intent = await deps.founders.create({ ...key, name: data.data.name, profile: data.data.profile, policyRevision: authority.policyRevision });
      if (intent.status !== 'complete') {
        await deps.bootstrap(key, async () => {
          const found = await deps.founders.read(key.tenantId, key.companyId, key.userId, key.operationId);
          return found !== null && (found.status === 'pending' || found.status === 'complete');
        });
        await deps.founders.complete(key.tenantId, key.companyId, key.userId, key.operationId, () => deps.hasReceipt(key));
      }
      if (!(await deps.hasReceipt(key))) throw new Error('FOUNDER_RECEIPT_MISSING');
      res.status(200).json({ companyId: key.companyId, operationId: key.operationId, status: 'complete' });
    } catch (error) {
      if (error instanceof FounderError) { res.status(error.code === 'FOUNDER_NOT_FOUND' ? 404 : 409).json({ code: error.code }); return; }
      if (error instanceof AdministrationError) { res.status(error.code === 'ADMINISTRATION_NOT_INITIALIZED' ? 503 : 409).json({ code: error.code }); return; }
      deps.reportFailure(); res.status(503).json({ code: 'COMPANY_REGISTRATION_UNAVAILABLE' });
    }
  };
}
