import type { SocialInboxV2Input } from '@librechat/data-schemas';
import type { HubV2Pointer, HubV2Recipient } from './v2';
import { fetchHubV2Message, parseHubV2Pointer } from './v2';

/** The host must resolve this from the authenticated user's current authority, never the pointer. */
export type SocialV2RecipientAuthority = {
  ownerUserId: string;
  recipient: HubV2Recipient;
  bearerToken: string;
};

/** Not an HTTP route: the host must obtain the user ID from verified server-side auth. */
export function createSocialV2Ingest(input: {
  hubBaseUrl: string;
  timeoutMs: number;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  /** The pointer is only a selector; the host must verify current access independently. */
  resolveAuthority: (
    authenticatedUserId: string,
    pointer: HubV2Pointer,
  ) => Promise<SocialV2RecipientAuthority | null>;
  persist: (value: SocialInboxV2Input) => Promise<'created' | 'existing' | 'conflict'>;
}) {
  return async (
    authenticatedUserId: string,
    rawPointer: unknown,
  ): Promise<'created' | 'existing'> => {
    if (!authenticatedUserId || authenticatedUserId.trim() !== authenticatedUserId) {
      throw new Error('SOCIAL_USER_REQUIRED');
    }
    const pointer = parseHubV2Pointer(rawPointer);
    const authority = await input.resolveAuthority(authenticatedUserId, pointer);
    if (
      !authority ||
      authority.ownerUserId !== authenticatedUserId ||
      authority.recipient.principalType !== 'person' ||
      authority.recipient.ownerId !== null
    ) {
      throw new Error('SOCIAL_RECIPIENT_UNAUTHORIZED');
    }
    const message = await fetchHubV2Message({
      baseUrl: input.hubBaseUrl,
      timeoutMs: input.timeoutMs,
      fetch: input.fetch,
      pointer,
      recipient: authority.recipient,
      bearerToken: authority.bearerToken,
    });
    const { recipient } = authority;
    const result = await input.persist({
      tenantId: recipient.tenantId,
      recipient: recipient.address,
      principalId: recipient.principalId,
      principalType: 'person',
      ownerUserId: authority.ownerUserId,
      projectScope: recipient.projectScope,
      projectId: recipient.projectId,
      hubMessageId: pointer.hubMessageId,
      content: JSON.stringify(message),
    });
    if (result === 'conflict') throw new Error('SOCIAL_INBOX_CONFLICT');
    if (result !== 'created' && result !== 'existing')
      throw new Error('SOCIAL_INBOX_INVALID_RESULT');
    return result;
  };
}
