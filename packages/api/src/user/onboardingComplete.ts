import { z } from 'zod';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';

const actorId = z.string().regex(/^[a-f\d]{24}$/);
const choice = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('personal') }).strict(),
  z.object({ mode: z.literal('company'), companyId: z.string().uuid(), operationId: z.string().uuid().optional() }).strict(),
]);

/** A company choice is a request or a proven founder grant, never an automatic membership. */
export function createOnboardingCompleteHandler(deps: {
  readProfile(userId: string): Promise<{ name?: string; contactPhone?: string } | null>;
  hasJoinRequest(userId: string, companyId: string): Promise<boolean>;
  hasFounderReceipt(userId: string, companyId: string, operationId: string): Promise<boolean>;
  complete(userId: string, mode: 'personal' | 'company'): Promise<boolean>;
  reportFailure(): void;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userId = actorId.safeParse((req as ServerRequest).user?.id);
    if (!userId.success) { res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' }); return; }
    const data = choice.safeParse(req.body);
    if (!data.success || !z.object({}).strict().safeParse(req.query).success) { res.status(400).json({ code: 'ONBOARDING_INVALID' }); return; }
    try {
      const profile = await deps.readProfile(userId.data);
      if (!profile?.name?.trim() || !profile.contactPhone?.trim()) { res.status(409).json({ code: 'PROFILE_REQUIRED' }); return; }
      if (data.data.mode === 'company') {
        const companyId = data.data.companyId.toLowerCase();
        const permitted = await deps.hasJoinRequest(userId.data, companyId) ||
          (data.data.operationId !== undefined && await deps.hasFounderReceipt(userId.data, companyId, data.data.operationId));
        if (!permitted) { res.status(409).json({ code: 'COMPANY_REQUEST_REQUIRED' }); return; }
      }
      if (!(await deps.complete(userId.data, data.data.mode))) { res.status(409).json({ code: 'ONBOARDING_NOT_COMPLETED' }); return; }
      res.status(200).json({ status: 'complete', mode: data.data.mode });
    } catch { deps.reportFailure(); res.status(503).json({ code: 'ONBOARDING_UNAVAILABLE' }); }
  };
}
