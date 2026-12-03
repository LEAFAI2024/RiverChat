import { z } from 'zod';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';
import type { OnboardingPmsSuggestion } from './onboardingPmsSuggestions';

export function createOnboardingPmsSuggestionsHandler(deps: {
  readProfile(userId: string): Promise<{ name?: string | null; email?: string | null; onboardingStatus?: string | null } | null>;
  find(profile: { name: string; email: string }): Promise<OnboardingPmsSuggestion[]>;
  reportFailure(): void;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = z.string().regex(/^[a-f\d]{24}$/).safeParse((req as ServerRequest).user?.id);
    if (!actor.success) { res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' }); return; }
    if (!z.object({}).strict().safeParse(req.query).success) { res.status(400).json({ code: 'SUGGESTIONS_INVALID' }); return; }
    try {
      const profile = await deps.readProfile(actor.data);
      const name = profile?.name?.trim();
      const email = profile?.email?.trim();
      if (!profile || profile.onboardingStatus !== 'required' || !name || !email) {
        res.status(400).json({ code: 'ONBOARDING_PROFILE_REQUIRED' }); return;
      }
      const suggestions = await deps.find({ name, email });
      res.status(200).json({ suggestions });
    } catch { deps.reportFailure(); res.status(503).json({ code: 'SUGGESTIONS_UNAVAILABLE' }); }
  };
}
