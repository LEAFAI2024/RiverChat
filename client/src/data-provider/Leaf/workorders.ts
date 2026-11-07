import { useEffect, useSyncExternalStore } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  MutationKeys,
  dataService,
  workOrderListResponseSchema,
  workOrderDetailResponseSchema,
  workOrderMutationResponseSchema,
  workOrderCategoriesResponseSchema,
  workOrderUsersResponseSchema,
  workOrderAssigneesResponseSchema,
  workOrderAssignRequestSchema,
} from 'librechat-data-provider';
import type {
  WorkOrderCreateRequest,
  WorkOrderMutationResponse,
  WorkOrderUpdateRequest,
  WorkOrderAssignRequest,
  LeafContext,
} from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

type WorkOrderSubmitInput =
  | { operation: 'create'; input: WorkOrderCreateRequest }
  | { operation: 'update'; input: WorkOrderUpdateRequest };

function requireSession(accountId: string, groupId: string) {
  const session = captureLeafSession(accountId);
  if (!/^[1-9]\d*$/.test(groupId) || !Number.isSafeInteger(Number(groupId))) {
    throw new Error('WORK_ORDER_GROUP_INVALID');
  }
  if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
  return session;
}

const orderCacheTime = 30_000;
const cleanupSubscriptions = new WeakMap<QueryClient, () => void>();

function retireOrderQueries(client: QueryClient, accountId?: string) {
  const key = accountId === undefined ? [QueryKeys.workOrders] : [QueryKeys.workOrders, accountId];
  for (const query of client.getQueryCache().findAll(key)) {
    // Removing the cache alone leaves mounted observers holding their last result.
    query.setState({
      data: undefined,
      dataUpdatedAt: 0,
      status: 'error',
      error: new Error('LEAF_CACHE_LOCKED'),
    });
  }
  client.removeQueries(key);
}

/** Keep logout cleanup alive for cached queries, not for the screen's lifetime. */
function retainSessionCleanup(client: QueryClient) {
  if (cleanupSubscriptions.has(client)) return;
  const contextVersions = new Map<string, string>();
  const contextVersion = (context: LeafContext) =>
    JSON.stringify(
      context.groups.map((group) => [
        group.groupId,
        group.state,
        group.roles,
        group.lastError,
        group.snapshot?.version,
        group.snapshot?.payloadHash,
      ]),
    );
  for (const query of client.getQueryCache().findAll([QueryKeys.leafContext])) {
    if (query.queryKey.length !== 2 || typeof query.queryKey[1] !== 'string') continue;
    const context = query.state.data as LeafContext | undefined;
    if (context) contextVersions.set(context.accountId, contextVersion(context));
  }
  const unsubscribeSession = subscribeLeafSession(() => retireOrderQueries(client));
  const unsubscribeCache = client.getQueryCache().subscribe((event) => {
    if (!event) return;
    const key = event.query.queryKey;
    if (
      event.type === 'updated' &&
      key[0] === QueryKeys.leafContext &&
      key.length === 2 &&
      typeof key[1] === 'string'
    ) {
      const context = event.query.state.data as LeafContext | undefined;
      if (event.query.state.status === 'error') {
        retireOrderQueries(client, key[1]);
      } else if (event.query.state.status === 'success' && context) {
        const version = contextVersion(context);
        const previous = contextVersions.get(context.accountId);
        contextVersions.set(context.accountId, version);
        // Cache invalidation follows the existing authority snapshot; it grants nothing.
        if (previous !== undefined && previous !== version)
          retireOrderQueries(client, context.accountId);
      }
    }
    if (
      event.type === 'updated' &&
      key[0] === QueryKeys.workOrders &&
      event.query.state.status === 'error' &&
      event.query.state.data !== undefined
    ) {
      // A failed refresh must not leave a last-success value for a later route mount.
      event.query.setState({ data: undefined, dataUpdatedAt: 0 });
    }
    if (
      event.type !== 'removed' ||
      client.getQueryCache().findAll([QueryKeys.workOrders]).length > 0
    )
      return;
    unsubscribeSession();
    unsubscribeCache();
    cleanupSubscriptions.delete(client);
  });
  cleanupSubscriptions.set(client, unsubscribeSession);
}

function useOrderCacheLifetime(accountId: string) {
  const client = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(accountId).generation,
  );
  useEffect(() => {
    retainSessionCleanup(client);
  });
  return generation;
}

export function useWorkOrderSearch(
  accountId: string,
  groupId: string | undefined,
  query: string,
  offset: number,
  snapshotToken?: string,
  assignment: 'mine' | 'all' = 'mine',
  status = '',
  priority = '',
  direction: 'ascending' | 'descending' = 'descending',
) {
  const generation = useOrderCacheLifetime(accountId);
  return useQuery(
    [
      QueryKeys.workOrders,
      accountId,
      groupId,
      'search',
      query,
      offset,
      snapshotToken,
      assignment,
      status,
      priority,
      direction,
      generation,
    ],
    async ({ signal }) => {
      if (!groupId) throw new Error('WORK_ORDER_GROUP_INVALID');
      const session = requireSession(accountId, groupId);
      const result = await dataService.searchWorkOrders(groupId, {
        query,
        offset,
        limit: 25,
        assignment,
        status,
        priority,
        direction,
        ...(snapshotToken ? { snapshotToken } : {}),
      });
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return result;
    },
    {
      enabled: !!accountId && !!groupId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
    },
  );
}

export function useWorkOrderList(accountId: string, groupId: string) {
  const generation = useOrderCacheLifetime(accountId);
  return useQuery(
    [QueryKeys.workOrders, accountId, groupId, 'list', generation],
    async ({ signal }) => {
      const session = requireSession(accountId, groupId);
      const raw = await dataService.getWorkOrders(groupId);
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderListResponseSchema.safeParse(raw);
      if (!parsed.success) throw new Error('WORK_ORDER_RESPONSE_INVALID');
      const response = parsed.data;
      if (
        response.groupId !== groupId ||
        response.orders.length > response.limit ||
        !response.orders.every((order) => order.groupId === groupId) ||
        new Set(response.orders.map((order) => order.id)).size !== response.orders.length ||
        (response.returnedCount !== undefined &&
          response.returnedCount !== response.orders.length) ||
        !Number.isFinite(Date.parse(response.sourceReadAt))
      )
        throw new Error('WORK_ORDER_RESPONSE_INVALID');
      return response;
    },
    {
      enabled: !!accountId && !!groupId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      staleTime: 30_000,
      cacheTime: orderCacheTime,
      refetchOnWindowFocus: false,
    },
  );
}

export function useWorkOrderDetail(accountId: string, groupId: string, id: number) {
  const generation = useOrderCacheLifetime(accountId);
  return useQuery(
    [QueryKeys.workOrders, accountId, groupId, id, generation],
    async ({ signal }) => {
      const session = requireSession(accountId, groupId);
      const raw = await dataService.getWorkOrderDetail(groupId, id);
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderDetailResponseSchema.safeParse(raw);
      if (!parsed.success) throw new Error('WORK_ORDER_RESPONSE_INVALID');
      const response = parsed.data;
      if (
        response.groupId !== groupId ||
        response.order.groupId !== groupId ||
        response.order.id !== id ||
        !Number.isFinite(Date.parse(response.sourceReadAt))
      )
        throw new Error('WORK_ORDER_RESPONSE_INVALID');
      return response;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(id) &&
        id > 0 &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      staleTime: 30_000,
      cacheTime: orderCacheTime,
      refetchOnWindowFocus: false,
    },
  );
}

export function useWorkOrderSubmit(accountId: string, groupId: string, id?: number) {
  const client = useQueryClient();
  return useMutation<WorkOrderMutationResponse, Error, WorkOrderSubmitInput>(
    async ({ operation, input }) => {
      const session = requireSession(accountId, groupId);
      let result: WorkOrderMutationResponse;
      if (operation === 'create') {
        if (id !== undefined) throw new Error('WORK_ORDER_OPERATION_MISMATCH');
        result = await dataService.createWorkOrder(groupId, input);
      } else {
        if (id === undefined || !Number.isSafeInteger(id) || id <= 0)
          throw new Error('WORK_ORDER_ID_INVALID');
        result = await dataService.updateWorkOrder(groupId, id, input);
      }
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderMutationResponseSchema.safeParse(result);
      if (
        !parsed.success ||
        !parsed.data.sourceMessage.trim() ||
        (operation === 'update' &&
          parsed.data.workOrderId !== undefined &&
          parsed.data.workOrderId !== id)
      ) {
        throw new Error('WORK_ORDER_SUBMISSION_UNCONFIRMED');
      }
      return parsed.data;
    },
    {
      retry: false,
      mutationKey: [MutationKeys.submitWorkOrder, accountId, groupId, id],
      onSuccess: () => {
        void client.invalidateQueries([QueryKeys.workOrders, accountId, groupId]);
        void client.invalidateQueries([QueryKeys.leafWorkOrder, accountId, groupId]);
        void client.invalidateQueries([QueryKeys.leafWorkTasks, accountId, groupId]);
      },
    },
  );
}

export function useWorkOrderCategories(accountId: string, groupId: string) {
  const generation = useOrderCacheLifetime(accountId);
  return useQuery(
    [QueryKeys.workOrders, accountId, groupId, 'categories', generation],
    async ({ signal }) => {
      const session = requireSession(accountId, groupId);
      const raw = await dataService.getWorkOrderCategories(groupId);
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderCategoriesResponseSchema.safeParse(raw);
      if (!parsed.success || parsed.data.groupId !== groupId)
        throw new Error('WORK_ORDER_RESPONSE_INVALID');
      const response = parsed.data;
      if (
        new Set(response.categories.map((category) => category.id)).size !==
          response.categories.length ||
        !response.categories.every(
          (category) =>
            (category.groupId === groupId || category.groupId === '0') &&
            new Set(category.subcategories.map((sub) => sub.id)).size ===
              category.subcategories.length &&
            category.subcategories.every(
              (sub) =>
                sub.mainCategoryId === category.id &&
                (sub.groupId === groupId || sub.groupId === '0'),
            ),
        )
      )
        throw new Error('WORK_ORDER_RESPONSE_INVALID');
      return response;
    },
    {
      enabled: !!accountId && !!groupId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      staleTime: 30_000,
      cacheTime: orderCacheTime,
      refetchOnWindowFocus: false,
    },
  );
}

export function useWorkOrderUsers(accountId: string, groupId: string) {
  const generation = useOrderCacheLifetime(accountId);
  return useQuery(
    [QueryKeys.workOrders, accountId, groupId, 'users', generation],
    async ({ signal }) => {
      const session = requireSession(accountId, groupId);
      const raw = await dataService.getWorkOrderUsers(groupId);
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderUsersResponseSchema.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.groupId !== groupId ||
        new Set(parsed.data.users.map((user) => user.id)).size !== parsed.data.users.length
      )
        throw new Error('WORK_ORDER_RESPONSE_INVALID');
      return parsed.data;
    },
    {
      enabled: !!accountId && !!groupId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      staleTime: 30_000,
      cacheTime: orderCacheTime,
      refetchOnWindowFocus: false,
    },
  );
}

export function useWorkOrderAssignees(accountId: string, groupId: string, id: number) {
  const generation = useOrderCacheLifetime(accountId);
  return useQuery(
    [QueryKeys.workOrders, accountId, groupId, id, 'assignees', generation],
    async ({ signal }) => {
      const session = requireSession(accountId, groupId);
      const raw = await dataService.getWorkOrderAssignees(groupId, id);
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderAssigneesResponseSchema.safeParse(raw);
      if (!parsed.success || parsed.data.groupId !== groupId || parsed.data.workOrderId !== id)
        throw new Error('WORK_ORDER_RESPONSE_INVALID');
      return parsed.data;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(id) &&
        id > 0 &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      staleTime: 30_000,
      cacheTime: orderCacheTime,
      refetchOnWindowFocus: false,
    },
  );
}

export function useWorkOrderAssign(accountId: string, groupId: string, id: number) {
  const client = useQueryClient();
  return useMutation<WorkOrderMutationResponse, Error, WorkOrderAssignRequest>(
    async (input) => {
      const session = requireSession(accountId, groupId);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('WORK_ORDER_ID_INVALID');
      const request = workOrderAssignRequestSchema.safeParse(input);
      if (!request.success) throw new Error('WORK_ORDER_INVALID_INPUT');
      const raw = await dataService.assignWorkOrderAssignees(groupId, id, request.data);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const parsed = workOrderMutationResponseSchema.safeParse(raw);
      if (
        !parsed.success ||
        !parsed.data.sourceMessage.trim() ||
        (parsed.data.workOrderId !== undefined && parsed.data.workOrderId !== id)
      )
        throw new Error('WORK_ORDER_SUBMISSION_UNCONFIRMED');
      return parsed.data;
    },
    {
      retry: false,
      mutationKey: [MutationKeys.submitWorkOrder, accountId, groupId, id, 'assignees'],
      onSuccess: () => {
        void client.invalidateQueries([QueryKeys.workOrders, accountId, groupId]);
        void client.invalidateQueries([QueryKeys.leafWorkOrder, accountId, groupId]);
        void client.invalidateQueries([QueryKeys.leafWorkTasks, accountId, groupId]);
      },
    },
  );
}
