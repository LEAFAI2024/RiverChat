import type { SocialMethods } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { NativeBindingAssessment } from './nativeBinding';

/** Only LEAF-group rooms in the authenticated user's own tenant are supported. */
export function createLeafRoomListAccess(input: {
  getUserId: (request: Request) => string | undefined;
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
  assessBinding: (
    request: Request,
    userId: string,
    sessionId: string,
  ) => Promise<NativeBindingAssessment>;
}) {
  return async (
    request: Request,
    roomIds: string[],
    rooms: Awaited<ReturnType<SocialMethods['listActiveSocialRooms']>>,
  ): Promise<{ allowedIds: string[]; unavailableCount: number }> => {
    const readContext = () => ({
      userId: input.getUserId(request),
      tenantId: input.getTenantId(request),
      userTenantId: input.getUserTenantId(request),
      sessionId: input.getSessionId(request),
    });
    const initialContext = readContext();
    if (typeof initialContext.userId !== 'string' || !initialContext.userId)
      throw new Error('SOCIAL_ROOM_PRINCIPAL_MISSING');
    if (initialContext.userId.trim() !== initialContext.userId)
      throw new Error('SOCIAL_ROOM_PRINCIPAL_INVALID');
    if (typeof initialContext.tenantId !== 'string' || !initialContext.tenantId)
      throw new Error('SOCIAL_ROOM_TENANT_CONTEXT_MISSING');
    if (initialContext.tenantId.trim() !== initialContext.tenantId)
      throw new Error('SOCIAL_ROOM_TENANT_CONTEXT_INVALID');
    if (typeof initialContext.userTenantId !== 'string' || !initialContext.userTenantId)
      throw new Error('SOCIAL_ROOM_USER_TENANT_MISSING');
    if (initialContext.userTenantId !== initialContext.tenantId)
      throw new Error('SOCIAL_ROOM_TENANT_CONTEXT_MISMATCH');
    if (typeof initialContext.sessionId !== 'string' || !initialContext.sessionId)
      throw new Error('SOCIAL_ROOM_BRIDGE_SESSION_MISSING');
    if (initialContext.sessionId.trim() !== initialContext.sessionId)
      throw new Error('SOCIAL_ROOM_BRIDGE_SESSION_INVALID');
    const binding = await input.assessBinding(
      request,
      initialContext.userId,
      initialContext.sessionId,
    );
    if (!binding.valid) throw new Error(binding.reason);
    const { userId, tenantId, sessionId } = initialContext;
    const roomSnapshot = new Map(rooms.map((room) => [room.roomId, room]));
    const unsupported = Symbol('unsupported');
    const verify = async (roomId: string) => {
      const [room, member, identity] = await Promise.all([
        input.getRoom(roomId),
        input.getMember({ roomId, userId }),
        input.getIdentity(userId),
      ]);
      const original = roomSnapshot.get(roomId);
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
        group.scope.groupId !== room.scope.groupId
      )
        return null;
      const groupBinding = await input.assessBinding(request, userId, group.sessionId);
      const currentContext = readContext();
      if (
        !groupBinding.valid ||
        currentContext.userId !== userId ||
        currentContext.tenantId !== tenantId ||
        currentContext.userTenantId !== tenantId ||
        currentContext.sessionId !== sessionId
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
    const finalBinding = await input.assessBinding(request, userId, sessionId);
    if (!finalBinding.valid) throw new Error(finalBinding.reason);
    const finalContext = readContext();
    if (
      finalContext.userId !== userId ||
      finalContext.tenantId !== tenantId ||
      finalContext.userTenantId !== tenantId ||
      finalContext.sessionId !== sessionId
    )
      throw new Error('SOCIAL_ROOM_REQUEST_CONTEXT_CHANGED');
    return {
      allowedIds: decisions.filter((roomId): roomId is string => roomId !== null),
      unavailableCount,
    };
  };
}
