import { randomUUID } from 'node:crypto';
import type { SocialMethods } from '@librechat/data-schemas';
import type { LeafFoundation, SocialRoomRevocation } from '../leaf/foundation/service';
import type { OpenIMClient } from './openim';

type Queue = Pick<
  LeafFoundation,
  | 'claimSocialRoomRevocations'
  | 'hasActiveSocialGroupMembership'
  | 'withSocialGroupMembershipLock'
  | 'continueSocialRoomRevocation'
  | 'retrySocialRoomRevocation'
  | 'completeSocialRoomRevocation'
>;

type Store = Pick<
  SocialMethods,
  | 'listSocialRoomMemberScopes'
  | 'getSocialRoomMember'
  | 'beginSocialRoomMemberSync'
  | 'supersedeSocialRoomMemberInviteForRevocation'
  | 'completeSocialRoomMemberSync'
  | 'disableRevokedProvisioningSocialRoom'
>;

type RemovalSync = {
  roomId: string;
  userId: string;
  operationId: string;
  expectedGeneration: number;
  from: 'invited' | 'active';
  to: 'removed';
  at: Date;
};

function safeFailureCode(error: unknown): string {
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{0,95}$/.test(error.message)) {
    return error.message;
  }
  return 'SOCIAL_ROOM_REVOCATION_FAILED';
}

async function ensureOpenIMMemberRemoved(
  openIM: OpenIMClient,
  groupID: string,
  userID: string,
): Promise<void> {
  if (!openIM.getGroupMember) throw new Error('SOCIAL_REVOCATION_LOOKUP_UNAVAILABLE');
  let present = await openIM.getGroupMember({ groupID, userID });
  if (!present) return;
  if (!openIM.requestRemoveGroupMember) throw new Error('SOCIAL_REVOCATION_REMOVE_UNAVAILABLE');
  try {
    await openIM.requestRemoveGroupMember({ groupID, userID });
  } catch {
    // A timeout may mean OpenIM accepted the removal; the authoritative read decides.
  }
  present = await openIM.getGroupMember({ groupID, userID });
  if (present) throw new Error('SOCIAL_REVOCATION_REMOTE_MEMBER_PRESENT');
}

async function reserveRemovalSync(
  db: Store,
  member: Awaited<ReturnType<Store['getSocialRoomMember']>>,
): Promise<RemovalSync | null> {
  if (!member || member.state === 'removed') return null;
  if (member.sync?.to === 'removed') {
    return {
      roomId: member.roomId,
      userId: member.userId,
      operationId: member.sync.operationId,
      expectedGeneration: member.sync.generation,
      from: member.sync.from,
      to: 'removed',
      at: member.sync.startedAt,
    };
  }
  const sync: RemovalSync = {
    roomId: member.roomId,
    userId: member.userId,
    operationId: randomUUID(),
    expectedGeneration: member.generation ?? 1,
    from: member.state,
    to: 'removed',
    at: member.sync?.from === 'invited' ? member.sync.startedAt : new Date(),
  };
  let started = await db.beginSocialRoomMemberSync(sync);
  if (
    started !== 'started' &&
    member.state === 'invited' &&
    member.sync?.from === 'invited' &&
    member.sync.to === 'active'
  ) {
    started = await db.supersedeSocialRoomMemberInviteForRevocation(sync);
  }
  if (started !== 'started') {
    const latest = await db.getSocialRoomMember({ roomId: member.roomId, userId: member.userId });
    if (latest?.state === 'removed' && latest.sync == null) return null;
    if (latest?.sync?.to === 'removed') {
      return {
        roomId: latest.roomId,
        userId: latest.userId,
        operationId: latest.sync.operationId,
        expectedGeneration: latest.sync.generation,
        from: latest.sync.from,
        to: 'removed',
        at: latest.sync.startedAt,
      };
    }
    throw new Error('SOCIAL_REVOCATION_MEMBER_STATE_CONFLICT');
  }
  return sync;
}

async function removeMember(
  db: Store,
  openIM: OpenIMClient,
  member: NonNullable<Awaited<ReturnType<Store['getSocialRoomMember']>>>,
  openIMGroupId: string,
  inviteSettleMs: number,
): Promise<void> {
  const sync = await reserveRemovalSync(db, member);
  await ensureOpenIMMemberRemoved(openIM, openIMGroupId, member.openIMUserId);
  if (sync) {
    if (sync.from === 'invited' && Date.now() - sync.at.getTime() < inviteSettleMs) {
      throw new Error('SOCIAL_REVOCATION_INVITE_SETTLEMENT_PENDING');
    }
    const result = await db.completeSocialRoomMemberSync({ ...sync, at: new Date() });
    if (result !== 'updated') {
      const latest = await db.getSocialRoomMember({ roomId: member.roomId, userId: member.userId });
      if (latest?.state !== 'removed' || latest.sync != null)
        throw new Error('SOCIAL_REVOCATION_MEMBER_STATE_CONFLICT');
    }
  }
}

async function processEvent(input: {
  event: SocialRoomRevocation;
  queue: Queue;
  db: Store;
  openIM: OpenIMClient;
  pageSize: number;
  inviteSettleMs: number;
}): Promise<void> {
  const { event, queue, db, openIM, pageSize, inviteSettleMs } = input;
  if (
    await queue.hasActiveSocialGroupMembership({
      tenantId: event.tenantId,
      riverUserId: event.riverUserId,
      groupId: event.groupId,
    })
  ) {
    await queue.completeSocialRoomRevocation(event.id);
    return;
  }

  const page = await db.listSocialRoomMemberScopes({
    tenantId: event.tenantId,
    groupId: event.groupId,
    userId: event.riverUserId,
    limit: pageSize,
    ...(event.cursorRoomId ? { cursor: event.cursorRoomId } : {}),
  });
  for (const item of page.members) {
    const active = await queue.withSocialGroupMembershipLock(
      {
        tenantId: event.tenantId,
        riverUserId: event.riverUserId,
        groupId: event.groupId,
      },
      async (hasActiveMembership) => {
        if (hasActiveMembership) return true;
        const latest = await db.getSocialRoomMember({
          roomId: item.member.roomId,
          userId: event.riverUserId,
        });
        if (!latest || latest.openIMUserId !== item.member.openIMUserId) return false;
        await removeMember(db, openIM, latest, item.openIMGroupId, inviteSettleMs);
        if (item.roomState === 'provisioning' && latest.role === 'owner') {
          const disabled = await db.disableRevokedProvisioningSocialRoom({
            roomId: latest.roomId,
            createdBy: event.riverUserId,
            tenantId: event.tenantId,
            groupId: event.groupId,
          });
          if (disabled === 'conflict') throw new Error('SOCIAL_REVOCATION_ROOM_STATE_CONFLICT');
        }
        return false;
      },
    );
    if (active) {
      await queue.completeSocialRoomRevocation(event.id);
      return;
    }
  }
  if (page.nextCursor) {
    await queue.continueSocialRoomRevocation({ id: event.id, cursorRoomId: page.nextCursor });
    return;
  }
  await queue.completeSocialRoomRevocation(event.id);
}

/** Durable LEAF permission-revocation outbox consumer; remote state is observed before completion. */
export function createSocialRoomRevocationWorker(input: {
  queue: Queue;
  db: Store;
  getOpenIMClient: () => OpenIMClient | undefined;
  reportFailure: (metadata: { errorCode: string }) => void;
}) {
  let running: Promise<void> | null = null;

  return {
    process: (options: {
      batchSize: number;
      leaseMs: number;
      pageSize: number;
      inviteSettleMs: number;
    }): Promise<void> => {
      if (running) return running;
      running = (async () => {
        const openIM = input.getOpenIMClient();
        if (!openIM) return;
        const events = await input.queue.claimSocialRoomRevocations({
          limit: options.batchSize,
          leaseMs: options.leaseMs,
        });
        for (const event of events) {
          try {
            await processEvent({
              queue: input.queue,
              db: input.db,
              event,
              openIM,
              pageSize: options.pageSize,
              inviteSettleMs: options.inviteSettleMs,
            });
          } catch (error) {
            const errorCode = safeFailureCode(error);
            try {
              await input.queue.retrySocialRoomRevocation({ id: event.id, errorCode });
            } catch {
              input.reportFailure({ errorCode: 'SOCIAL_REVOCATION_RETRY_WRITE_FAILED' });
            }
            input.reportFailure({ errorCode });
          }
        }
      })().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
