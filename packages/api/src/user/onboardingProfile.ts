import { z } from 'zod';
import type { IUser } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';

const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/[\x00-\x1f\x7f]/u.test(value));
const payload = z.object({ name: text(200), phone: text(64) }).strict();
export function createOnboardingProfileHandler(deps: {
  save(userId: string, profile: { name: string; contactPhone: string }): Promise<IUser | null>;
  reportFailure(): void;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = z.string().regex(/^[a-f\d]{24}$/).safeParse((req as ServerRequest).user?.id);
    if (!actor.success) { res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' }); return; }
    const data = payload.safeParse(req.body);
    if (!data.success || !z.object({}).strict().safeParse(req.query).success) { res.status(400).json({ code: 'PROFILE_INVALID' }); return; }
    try {
      const updated = await deps.save(actor.data, { name: data.data.name, contactPhone: data.data.phone });
      if (!updated) { res.status(404).json({ code: 'USER_NOT_FOUND' }); return; }
      if (updated.name !== data.data.name || updated.contactPhone !== data.data.phone) throw new Error('PROFILE_NOT_PERSISTED');
      res.status(200).json({ name: updated.name, phone: updated.contactPhone });
    } catch { deps.reportFailure(); res.status(503).json({ code: 'PROFILE_UNAVAILABLE' }); }
  };
}
