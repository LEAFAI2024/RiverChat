import { createHmac, hkdfSync } from 'node:crypto';

function derive(hexKey: string, purpose: string): Buffer {
  if (!/^[a-fA-F0-9]{64}$/.test(hexKey)) throw new Error('AGENT_MESSAGE_SIGNING_UNAVAILABLE');
  return Buffer.from(hkdfSync('sha256', Buffer.from(hexKey, 'hex'), '', purpose, 32));
}

/** Fingerprints identical text within one authorized turn without storing its plaintext. */
export function createAgentMessageFenceSigner(hexKey: string) {
  const key = derive(hexKey, 'riverchat-agent-message-fence-v1');
  return (input: {
    tenantId: string;
    ownerUserId: string;
    conversationId: string;
    turnId: string;
    senderAgentId: string;
    recipientAgentId: string;
    body: string;
  }): string =>
    createHmac('sha256', key)
      .update(
        JSON.stringify([
          'agent-message-fence-v1',
          input.tenantId,
          input.ownerUserId,
          input.conversationId,
          input.turnId,
          input.senderAgentId,
          input.recipientAgentId,
          input.body,
        ]),
      )
      .digest('hex');
}

export function getAgentMessageFenceKeyFingerprint(hexKey: string): string {
  const purpose = 'riverchat-agent-message-fence-key-id-v1';
  return createHmac('sha256', derive(hexKey, purpose)).update(purpose).digest('hex');
}
