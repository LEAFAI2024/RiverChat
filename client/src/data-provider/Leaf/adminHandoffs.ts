import { useQuery } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, dataService, request } from 'librechat-data-provider';
import type {
  LeafAdministrativeHandoffDetail,
  LeafAdministrativeHandoffsPage,
} from 'librechat-data-provider';
import { handoffStatuses, useHandoffCacheRetirement } from './handoffs';
import { captureLeafSession, isLeafSessionCurrent } from './session';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const objectId = /^[a-f\d]{24}$/;
const positiveId = /^[1-9]\d*$/;
const timestamp = (value: string) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

export function useAdministrativeHandoffAccess(accountId: string) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafAdministrativeHandoffAccess);
  return useQuery<{ allowed: boolean }, Error>(
    [QueryKeys.leafAdministrativeHandoffAccess, accountId],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafAdministrativeHandoffAccess();
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (!result || typeof result.allowed !== 'boolean')
        throw new Error('WORK_HANDOFF_RESPONSE_INVALID');
      return result;
    },
    {
      enabled: !!accountId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}

export function useAdministrativeHandoffs(accountId: string, open: boolean, cursor?: string) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafAdministrativeHandoffs);
  return useQuery<LeafAdministrativeHandoffsPage, Error>(
    [QueryKeys.leafAdministrativeHandoffs, accountId, cursor],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const url = `${apiBaseUrl()}/api/auth/leaf/handoffs/admin${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
      const result = await request.get<LeafAdministrativeHandoffsPage>(url);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        !Array.isArray(result.records) ||
        result.records.length > 50 ||
        !result.records.every(
          (record) =>
            uuid.test(record.id) &&
            Number.isSafeInteger(record.revision) &&
            record.revision >= 0 &&
            objectId.test(record.senderUserId) &&
            objectId.test(record.recipientUserId) &&
            positiveId.test(record.groupId) &&
            positiveId.test(record.workOrderId) &&
            handoffStatuses.has(record.status) &&
            timestamp(record.createdAt) &&
            timestamp(record.updatedAt),
        ) ||
        (result.nextCursor !== undefined && !objectId.test(result.nextCursor))
      ) {
        throw new Error('WORK_HANDOFF_RESPONSE_INVALID');
      }
      return result;
    },
    {
      enabled: open && !!accountId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}

export function useAdministrativeHandoffDetail(
  accountId: string,
  groupId: string,
  selection?: { id: string; workOrderId: string; revision: number },
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafAdministrativeHandoffDetail);
  return useQuery<LeafAdministrativeHandoffDetail, Error>(
    [
      QueryKeys.leafAdministrativeHandoffDetail,
      accountId,
      groupId,
      selection?.id,
      selection?.revision,
    ],
    async () => {
      const session = captureLeafSession(accountId);
      if (
        !selection ||
        !isLeafSessionCurrent(session) ||
        !uuid.test(selection.id) ||
        !positiveId.test(groupId) ||
        !positiveId.test(selection.workOrderId) ||
        !Number.isSafeInteger(selection.revision) ||
        selection.revision < 0
      ) {
        throw new Error('INVALID_WORK_HANDOFF_SCOPE');
      }
      const record = await dataService.getLeafAdministrativeHandoffDetail(
        selection.id,
        groupId,
        selection.workOrderId,
      );
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !record ||
        record.id !== selection.id ||
        record.groupId !== groupId ||
        record.workOrderId !== selection.workOrderId ||
        record.revision < selection.revision ||
        !objectId.test(record.senderUserId) ||
        !objectId.test(record.recipientUserId) ||
        !handoffStatuses.has(record.status) ||
        !Number.isSafeInteger(record.revision) ||
        record.revision < 0 ||
        typeof record.instruction !== 'string' ||
        !timestamp(record.createdAt) ||
        !timestamp(record.updatedAt)
      ) {
        throw new Error('WORK_HANDOFF_RESPONSE_INVALID');
      }
      return record;
    },
    {
      enabled: !!selection && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}
