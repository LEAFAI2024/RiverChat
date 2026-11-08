import { createRoundcubePrivateDraftProvider } from './roundcubeProvider';
import { createRoundcubeDraftTransport } from './draftTransport';
import { createPrivateDraftGrantService } from './draftGrant';

type GrantOptions = Parameters<typeof createPrivateDraftGrantService>[0];
type TransportOptions = Parameters<typeof createRoundcubeDraftTransport>[0];
type ProviderOptions = Parameters<typeof createRoundcubePrivateDraftProvider>[0];

/** Compose draft dispatch around the same grant service used by the redemption endpoint. */
export function createPrivateEmailDraftHost(deps: {
  grant: GrantOptions;
  roundcube: Omit<ProviderOptions, 'saveSession'> &
    Pick<TransportOptions, 'baseUrl' | 'fetch' | 'maxCookieHeaderBytes'>;
}): {
  draftGrant: ReturnType<typeof createPrivateDraftGrantService>;
  saveProvider: ReturnType<typeof createRoundcubePrivateDraftProvider>;
} {
  if (typeof deps.grant.authorizeAndConsume !== 'function') {
    throw new Error('EMAIL_DRAFT_AUTHORIZATION_UNAVAILABLE');
  }
  const grant = createPrivateDraftGrantService(deps.grant);
  const saveSession = createRoundcubeDraftTransport({
    ...deps.roundcube,
    issueGrant: ({ reservation, mime, cookie, operation, previous }) =>
      grant.issue(reservation, { mime, cookie, operation, ...(previous && { previous }) }),
  });
  return {
    draftGrant: grant,
    saveProvider: createRoundcubePrivateDraftProvider({ ...deps.roundcube, saveSession }),
  };
}
