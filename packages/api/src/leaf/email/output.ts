import { createHash } from 'node:crypto';
import type { PrivateEmailActor, PrivateEmailReadResult } from './private';
import type { PrivateEmailToolInput } from './input';
import { privateEmailResponses } from './input';

/** The hash describes the exact validated response; it is not an IMAP message revision. */
export function privateEmailEnvelope(
  actor: PrivateEmailActor,
  mailboxId: string,
  input: PrivateEmailToolInput,
  result: Extract<PrivateEmailReadResult<unknown>, { ok: true }>,
) {
  if (
    result.source.classification !== 'private_personal' ||
    result.source.tenantId !== actor.tenantId ||
    result.source.ownerUserId !== actor.userId ||
    result.source.mailboxId !== mailboxId ||
    !Number.isSafeInteger(result.source.mailboxRevision) ||
    result.source.mailboxRevision < 1
  ) {
    return null;
  }
  const parsed = privateEmailResponses[input.operation].safeParse(result.value);
  if (!parsed.success) return null;
  if (
    input.operation === 'read' &&
    'message' in parsed.data &&
    parsed.data.message.uid !== input.uid
  ) {
    return null;
  }
  if (input.includeSourceIdentity && typeof parsed.data.uidValidity !== 'string') return null;
  if (input.operation === 'read_many') {
    const uids = input.uids;
    if (
      !uids ||
      !Array.isArray(parsed.data.messages) ||
      parsed.data.messages.length !== uids.length ||
      input.uidValidity !== parsed.data.uidValidity
    )
      return null;
    for (const [index, item] of parsed.data.messages.entries()) {
      if (
        item.message.uid !== uids[index] ||
        (input.bodyMaxBytes !== undefined &&
          Buffer.byteLength(item.body, 'utf8') > input.bodyMaxBytes)
      )
        return null;
    }
  }
  const data = parsed.data;
  let searchSummary: { returnedCount: number; hasMore: boolean } | undefined;
  if (input.operation === 'search') {
    if (
      !Array.isArray(data.messages) ||
      typeof data.truncated !== 'boolean' ||
      (typeof data.nextCursor !== 'string' && data.nextCursor !== null) ||
      data.truncated !== (data.nextCursor !== null)
    )
      return null;
    if (
      input.includeSourceIdentity &&
      data.messages.some(
        (message: { revision?: unknown; occurredAt?: unknown }) =>
          typeof message.revision !== 'string' ||
          !/^[a-f0-9]{64}$/.test(message.revision) ||
          typeof message.occurredAt !== 'string' ||
          !Number.isFinite(Date.parse(message.occurredAt)),
      )
    )
      return null;
    searchSummary = { returnedCount: data.messages.length, hasMore: data.nextCursor !== null };
  }
  const responseSha256 = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return {
    data,
    ...(searchSummary ? { searchSummary } : {}),
    source: {
      classification: 'private_personal' as const,
      tenantId: actor.tenantId,
      ownerUserId: actor.userId,
      mailboxId,
      mailboxRevision: result.source.mailboxRevision,
      responseSha256,
      ...(input.operation === 'read' ? { folder: input.folder, messageUid: input.uid } : {}),
      ...(input.operation === 'read_many' ? { folder: input.folder, messageUids: input.uids } : {}),
      ...(input.operation === 'read_many' ? { uidValidity: parsed.data.uidValidity } : {}),
    },
  };
}
