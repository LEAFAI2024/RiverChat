import type { SocialMethods } from '@librechat/data-schemas';
import type { Request } from 'express';

/** Only LEAF-group rooms in the authenticated user's own tenant are supported. */
export function createLeafRoomListAccess(input: {
  getUserId: (request: Request) => string;
  getTenantId: (request: Request) => string | undefined;
  getUserTenantId: (request: Request) => string | undefined;
  getSessionId: (request: Request) => string | undefined;
  getRoom: SocialMethods['getSocialRoom'];
  getMember: SocialMethods['getSocialRoomMember'];
  getIdentity: SocialMethods['getSocialIdentity'];
  resolveGroup: (
    request: Request,
    groupId: string,
  ) => Promise<{
    userId: string;
    sessionId: string;
    scope: { kind: 'leaf_group'; tenantId: string; groupId: string };
  } | null>;
  verifyBinding: (request: Request, userId: string, sessionId: string) => Promise<boolean>;
}) {
  return async (
    request: Request,
    roomIds: string[],
    rooms: Awaited<ReturnType<SocialMethods['listActiveSocialRooms']>>,
  ): Promise<{ allowedIds: string[]; unavailableCount: number }> => {
    const userId = input.getUserId(request);
    const tenantId = input.getTenantId(request);
    const sessionId = input.getSessionId(request);
    if (
      !userId ||
      userId.trim() !== userId ||
      !tenantId ||
      tenantId.trim() !== tenantId ||
      input.getUserTenantId(request) !== tenantId ||
      !sessionId ||
      !(await input.verifyBinding(request, userId, sessionId))
    )
      throw new Error('SOCIAL_ROOM_SESSION_UNAVAILABLE');
    const initial = new Map(rooms.map((room) => [room.roomId, room]));
    const unsupported = Symbol('unsupported');
    const verify = async (roomId: string) => {
      const [room, member, identity] = await Promise.all([
        input.getRoom(roomId),
        input.getMember({ roomId, userId }),
        input.getIdentity(userId),
      ]);
      const original = initial.get(roomId);
      if (!room || !original) return null;
      if (
        room.roomId !== roomId ||
        room.state !== 'active' ||
        room.openIMGroupId !== original.openIMGroupId ||
        room.createdBy !== original.createdBy ||
        room.title !== original.title ||
        room.state !== original.state ||
        room.scopeRevision !== original.scopeRevision ||
        JSON.stringify(room.scope) !== JSON.stringify(original.scope) ||
        !room.openIMGroupId ||
        !member ||
        member.roomId !== roomId ||
        member.userId !== userId ||
        member.state !== 'active' ||
        member.sync != null ||
        !['owner', 'member'].includes(member.role) ||
        (member.role === 'owner') !== (room.createdBy === userId) ||
        !identity ||
        identity.userId !== userId ||
        identity.state !== 'active' ||
        !identity.openIMUserId ||
        identity.openIMUserId !== member.openIMUserId
      )
        return null;
      if (!room.scope || room.scope.kind !== 'leaf_group') return unsupported;
      if (
        room.scope.tenantId !== tenantId ||
        !Number.isSafeInteger(room.scopeRevision) ||
        (room.scopeRevision ?? 0) < 1
      )
        return null;
      const group = await input.resolveGroup(request, room.scope.groupId);
      if (
        !group ||
        group.userId !== userId ||
        group.sessionId !== sessionId ||
        group.scope.kind !== 'leaf_group' ||
        group.scope.tenantId !== room.scope.tenantId ||
        group.scope.groupId !== room.scope.groupId ||
        !(await input.verifyBinding(request, userId, group.sessionId)) ||
        input.getUserId(request) !== userId ||
        input.getTenantId(request) !== tenantId ||
        input.getUserTenantId(request) !== tenantId
      )
        return null;
      return JSON.stringify([
        room.openIMGroupId,
        room.scope,
        room.scopeRevision,
        room.createdBy,
        member.role,
        member.generation ?? null,
        identity.openIMUserId,
        group.sessionId,
      ]);
    };
    const decisions: Array<string | null> = [];
    let unavailableCount = 0;
    for (let offset = 0; offset < roomIds.length; offset += 8) {
      const batch = await Promise.all(
        roomIds.slice(offset, offset + 8).map(async (roomId) => {
          if (typeof roomId !== 'string' || !roomId || roomId.trim() !== roomId) return null;
          const first = await verify(roomId);
          if (!first) return null;
          if (first === unsupported)
            return (await verify(roomId)) === unsupported ? unsupported : null;
          return first === (await verify(roomId)) ? roomId : null;
        }),
      );
      for (const result of batch) {
        if (result === unsupported) unavailableCount++;
        else decisions.push(result);
      }
    }
    if (
      input.getUserId(request) !== userId ||
      input.getTenantId(request) !== tenantId ||
      input.getUserTenantId(request) !== tenantId ||
      input.getSessionId(request) !== sessionId ||
      !(await input.verifyBinding(request, userId, sessionId))
    )
      throw new Error('SOCIAL_ROOM_SESSION_UNAVAILABLE');
    return {
      allowedIds: decisions.filter((roomId): roomId is string => roomId !== null),
      unavailableCount,
    };
  };
}
