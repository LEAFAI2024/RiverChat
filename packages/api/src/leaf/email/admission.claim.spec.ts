import {
  createPrivateEmailClaimCheck,
  createPrivateEmailFirstTurnAdmission,
  privateEmailAdmissionId,
} from './admission';
import { InMemoryEventTransport } from '../../stream/implementations/InMemoryEventTransport';
import { InMemoryJobStore } from '../../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../../stream/GenerationJobManager';

it('rejects an Email turn when the real generation claim starts during shell creation', async () => {
  const manager = new GenerationJobManagerClass();
  manager.configure({
    jobStore: new InMemoryJobStore({ ttlAfterComplete: 0 }),
    eventTransport: new InMemoryEventTransport(),
    isRedis: false,
  });
  manager.initialize();
  try {
    const claim = await manager.claimGeneration('owner', 'request', 'conversation', 'conversation');
    const token = claim.existing?.claimToken;
    if (!token) throw new Error('claim token missing');
    const scope = {
      surface: 'ai' as const,
      tenantId: 'tenant',
      userId: 'owner',
      projectId: 'project',
      conversationId: 'conversation',
      mailboxId: 'mailbox',
      groupId: '764',
      initialAgentId: null,
      clientRequestId: 'request',
      claimToken: token,
      sessionId: 'a'.repeat(64),
    };
    const admit = createPrivateEmailFirstTurnAdmission({
      ownsClaim: createPrivateEmailClaimCheck(manager),
      authorize: async () => true,
      isPrivate: async () => true,
      createShell: async () => {
        await manager.createJob('conversation', 'owner', 'conversation', {
          idempotencyClientRequestId: 'request',
          idempotencyClaimToken: token,
        });
        return { ok: true, shellId: 'shell' };
      },
    });
    await expect(admit(scope)).resolves.toMatchObject({
      ok: false,
      code: 'EMAIL_GENERATION_CLAIM_LOST',
    });
  } finally {
    await manager.destroy();
  }
});

it('rejects the old claim after takeover and permits the successor to reuse the same admission', async () => {
  const manager = new GenerationJobManagerClass();
  manager.configure({
    jobStore: new InMemoryJobStore({ ttlAfterComplete: 0 }),
    eventTransport: new InMemoryEventTransport(),
    isRedis: false,
  });
  manager.initialize();
  try {
    const original = await manager.claimGeneration(
      'owner',
      'request',
      'conversation',
      'conversation',
    );
    if (!original.existing?.claimToken) throw new Error('claim token missing');
    const scope = {
      surface: 'ai' as const,
      tenantId: 'tenant',
      userId: 'owner',
      projectId: 'project',
      conversationId: 'conversation',
      mailboxId: 'mailbox',
      groupId: '764',
      initialAgentId: null,
      clientRequestId: 'request',
      claimToken: original.existing.claimToken,
      sessionId: 'a'.repeat(64),
    };
    const successor = await manager.takeoverGeneration(
      'owner',
      'request',
      'conversation',
      original.existing,
    );
    if (!successor.claimed || !successor.existing?.claimToken) throw new Error('takeover failed');
    const newScope = { ...scope, claimToken: successor.existing.claimToken };
    const checkClaim = createPrivateEmailClaimCheck(manager);
    await expect(checkClaim(scope)).resolves.toBe(false);
    await expect(checkClaim(newScope)).resolves.toBe(true);
    expect(privateEmailAdmissionId(Buffer.alloc(32, 7), scope)).toBe(
      privateEmailAdmissionId(Buffer.alloc(32, 7), newScope),
    );
  } finally {
    await manager.destroy();
  }
});
