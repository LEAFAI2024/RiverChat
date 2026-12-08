import { z } from 'zod';
import type { AxiosResponse } from 'axios';
import type {
  BrowserPasswordCredentialCreateInput,
  BrowserPasswordCredentialSummary,
  BrowserPasswordCredentialUpdateInput,
} from './types/browserPasswords';
import type {
  FilexFilesPage,
  FilexNativeSession,
  FilexSearchPage,
  FilexUploadCapability,
  FilexUploadReceipt,
} from './filex';
export { getActionLog } from './actionLog';
export { getPrivateEmailSourceDetail } from './private-email';

import type {
  LeafDraft,
  LeafContext,
  LeafRoom,
  LeafRoomRequest,
  LeafRefreshRequest,
  LeafRefreshResponse,
  LeafWorkSearch,
  LeafWorkTask,
  LeafSystemWorkTask,
  LeafSystemWorkTasksResponse,
  LeafSystemWorkOrderTasksResponse,
  LeafTaskMutationRequest,
  LeafTaskMutationResponse,
  LeafTaskConversationsResponse,
  LeafWorkTasksResponse,
  LeafWorkOrderReferencesResponse,
  LeafWorkOrderDetailResponse,
  LeafRelatedWorkResponse,
  LeafWorkLink,
  LeafWorkCaptureRequest,
  LeafWorkCaptureResponse,
  LeafWorkAttemptsResponse,
  LeafReceivedHandoffsPage,
  LeafReceivedHandoffDetail,
  LeafClaimReceivedHandoffResult,
  LeafReceivedHandoffDraft,
  LeafCompleteReceivedHandoffResult,
  LeafSentHandoffsPage,
  LeafAdministrativeHandoffsPage,
  LeafAdministrativeHandoffDetail,
  LeafSentHandoffDetail,
  LeafEligibleRecipients,
  LeafCreateHandoffInput,
  LeafCreatedHandoff,
  LeafReassignSentHandoffResult,
  LeafSentHandoffResult,
  LeafReviseSentHandoffResult,
  LeafCancelSentHandoffResult,
  LeafSentHandoffTransitionResult,
} from './leaf';
import type {
  WorkOrderListResponse,
  WorkOrderDetailResponse,
  WorkOrderCreateRequest,
  WorkOrderMutationResponse,
  WorkOrderUpdateRequest,
  WorkOrderCategoriesResponse,
  WorkOrderUsersResponse,
  WorkOrderAssigneesResponse,
  WorkOrderAssignRequest,
  WorkOrderSearchInput,
  WorkOrderSearchResponse,
} from './workorders';
import { workOrderSearchInputSchema, workOrderSearchResponseSchema } from './workorders';
import type {
  AdminGroupMemberPage,
  AdminGroupPage,
  CompanyMailboxInput,
  CompanyMailboxSummary,
  CompanyMailboxUpdate,
} from './company-mailboxes';
import type {
  NotebookInput,
  NotebookEdit,
  NotebookItem,
  NotebookPage,
  NotebookFilters,
  NotebookCategories,
} from './notebook';
import type {
  TTracePage,
  TTracePageParams,
  TTraceAvailability,
  TTraceRecordParams,
  TTraceRecordDetail,
} from './types/traces';
import type { TInsightsAccessResponse, TInsightsParams, TInsightsResponse } from './types/insights';
import type { ScheduleMCPConsentView, ConfirmScheduleMCPConsent } from './types/scheduleConsent';
import type { NotebookDailyInput, NotebookDailyResult } from './notebook';
import type { TodoInput, TodoEdit, TodoItem, TodoPage } from './todo';
import type { CalendarEventRecord, CalendarInput, CalendarPage } from './calendar';
import type { WhatsAppCompanySetup } from './whatsappSetup';
import type { WhatsAppFailedSendPage } from './whatsappSend';
import type { TFileConfig } from './file-config';
import type * as tl from './types/tools';
import type * as t from './types';
import {
  notebookDailyInputSchema,
  notebookDailyResultSchema,
  notebookCategoriesSchema,
  notebookDeleteSchema,
  notebookInputSchema,
  notebookEditSchema,
  notebookItemResponseSchema,
  notebookPageSchema,
  notebookDailyProvenanceSchema,
  verifyDailyLogContentHash,
} from './notebook';
import { todoInputSchema, todoEditSchema, todoItemResponseSchema, todoPageSchema } from './todo';
import { calendarEventSchema, calendarInputSchema, calendarPageSchema } from './calendar';
import { TOOL_CALL_PREVIEWS_PARAM, TOOL_CALL_PREVIEWS_VERSION } from './previews';
import { whatsappCompanySetupSchema } from './whatsappSetup';
import * as permissions from './accessPermissions';
import * as endpoints from './api-endpoints';
export const getBrowserViewerConfig = (conversationId?: string, signal?: AbortSignal) =>
  request.get<{ viewerUrl: string }>(endpoints.browserViewer(conversationId), { signal });
export type BrowserRunStatus =
  | 'idle'
  | 'connecting'
  | 'session-open'
  | 'ending'
  | 'error'
  | 'ended';
export const getBrowserRunStatus = (conversationId: string, signal?: AbortSignal) =>
  request.get<{ status: BrowserRunStatus }>(endpoints.browserRunStatus(conversationId), { signal });
export const exchangeBrowserViewer = (
  input:
    | { browserRunId: string }
    | { streamId: string; expectedCreatedAt: number; conversationId?: string },
  signal?: AbortSignal,
): Promise<{
  viewerToken: string;
  sessionId: string;
  expiresAt: string;
  accessMode: 'read_only' | 'interactive';
}> => request.post(endpoints.browserViewer(), input, { signal });
export const beginBrowserRun = (
  input: { conversationId?: string; url?: string },
  signal?: AbortSignal,
): Promise<{
  runId: string;
  openedAt: string;
  sessionLifetime: 'until_closed';
  policyRevision: string;
  initialNavigationFailed?: boolean;
}> => request.post(endpoints.browserRun(), input, { signal, timeout: 60_000 });
export const closeBrowserRun = (runId: string, conversationId?: string) =>
  request.deleteWithOptions(endpoints.browserRun(runId), {
    ...(conversationId != null && { data: { conversationId } }),
    timeout: 60_000,
  });
export const lookupBrowserRun = (input: {
  conversationId?: string;
}): Promise<{ runId: string; status?: BrowserRunStatus }> =>
  request.post(`${endpoints.browserRun()}/lookup/current`, input, { timeout: 5000 });
export const attachBrowserRun = (runId: string, conversationId: string) =>
  request.post(endpoints.browserRun(), { attachRunId: runId, conversationId });
export const navigateBrowserRun = (
  runId: string,
  input: { url: string; conversationId?: string },
  signal?: AbortSignal,
) => request.post(`${endpoints.browserRun(runId)}/navigate`, input, { signal });
export const getBrowserPasswords = (conversationId?: string, signal?: AbortSignal) =>
  request.get<{ entries: BrowserPasswordCredentialSummary[] }>(
    endpoints.browserPasswords(conversationId),
    { signal },
  );
export const createBrowserPassword = (input: BrowserPasswordCredentialCreateInput) =>
  request.post(endpoints.browserPasswords(input.conversationId), input) as Promise<{
    entry: BrowserPasswordCredentialSummary;
  }>;
export const updateBrowserPassword = (
  credentialId: string,
  input: BrowserPasswordCredentialUpdateInput,
) =>
  request.put(endpoints.browserPasswordById(credentialId, input.conversationId), input) as Promise<{
    entry: BrowserPasswordCredentialSummary;
  }>;
export const deleteBrowserPassword = (credentialId: string, conversationId?: string) =>
  request.delete<void>(endpoints.browserPasswordById(credentialId, conversationId));
import { uploadEventStream } from './upload';
import * as mcp from './types/mcpServers';
import * as qt from './types/queuedTurns';
import * as sch from './types/schedules';
import * as a from './types/assistants';
import * as m from './types/mutations';
import * as ag from './types/agents';
import * as q from './types/queries';
import * as sk from './types/skills';
import * as f from './types/files';
import * as config from './config';
import request from './request';
import type { WhatsAppAvatar } from './whatsapp';
import type {
  WorkspaceDispatchResult,
  WorkspaceSettings,
  WorkspaceDescriptionInput,
  WorkspaceDispatchInput,
  WorkspaceConversation,
  WorkspaceMasterInput,
  WorkspacePage,
} from './workspace';

export function getWorkspaceSettings(): Promise<WorkspaceSettings> {
  return request.get(`${endpoints.workspace()}/settings`);
}

export function ensureWorkspaceMaster(
  input: WorkspaceMasterInput = {},
): Promise<{ conversation: WorkspaceConversation }> {
  return request.post(`${endpoints.workspace()}/master`, input);
}
export function listWorkspaceWindows(
  input: { search?: string; cursor?: string } = {},
): Promise<WorkspacePage> {
  const query = new URLSearchParams();
  if (input.search) query.set('search', input.search);
  if (input.cursor) query.set('cursor', input.cursor);
  return request.get(`${endpoints.workspace()}/windows?${query.toString()}`);
}
export function updateWorkspaceDescription(
  id: string,
  input: WorkspaceDescriptionInput,
): Promise<{ conversation: WorkspaceConversation }> {
  return request.patch(`${endpoints.workspace()}/windows/${encodeURIComponent(id)}`, input);
}
export function dispatchWorkspaceWork(
  input: WorkspaceDispatchInput,
): Promise<WorkspaceDispatchResult> {
  return request.post(`${endpoints.workspace()}/dispatch`, input);
}

export async function getWhatsAppCompanySetup(): Promise<WhatsAppCompanySetup> {
  const result = await request.get<WhatsAppCompanySetup>(endpoints.whatsappCompanySetup());
  const parsed = whatsappCompanySetupSchema.safeParse(result);
  if (
    !parsed.success ||
    new Set(parsed.data.lines.map((line) => line.accountId)).size !== parsed.data.lines.length
  ) {
    throw new Error('WHATSAPP_COMPANY_SETUP_INVALID');
  }
  return parsed.data;
}

export function getWhatsAppFailedSends(
  accountId: string,
  chatId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<WhatsAppFailedSendPage> {
  return request.get(endpoints.whatsappFailedSends(accountId, chatId, cursor), { signal });
}

export function dismissWhatsAppFailedSend(
  accountId: string,
  chatId: string,
  requestId: string,
): Promise<{ success: true }> {
  return request.delete(endpoints.whatsappFailedSend(accountId, chatId, requestId));
}
import * as s from './schemas';
import * as r from './roles';

// Bootstrap must terminate even before server configuration is available. Keep this
// transport safety bound independent of that configuration; other requests retain their limits.
const bootstrapReadOptions = { timeout: config.Time.THIRTY_SECONDS };

export function getInsights(params: TInsightsParams = {}): Promise<TInsightsResponse> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      value.forEach((item) => query.append(key, String(item)));
    } else if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value));
    }
  }
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return request.get(`${endpoints.insights()}${suffix}`);
}

export const getWorkOrders = (groupId: string): Promise<WorkOrderListResponse> =>
  request.get(endpoints.workOrders(groupId));

export const searchWorkOrders = async (
  groupId: string,
  input: WorkOrderSearchInput,
): Promise<WorkOrderSearchResponse> => {
  const parsed = workOrderSearchInputSchema.parse(input);
  const result = workOrderSearchResponseSchema.parse(
    await request.get(
      endpoints.searchWorkOrders(
        groupId,
        parsed.query,
        parsed.limit,
        parsed.offset,
        parsed.snapshotToken,
        parsed.assignment,
        parsed.status,
        parsed.priority,
        parsed.direction,
      ),
    ),
  );
  if (
    result.groupId !== groupId ||
    result.query !== parsed.query ||
    result.page.limit !== parsed.limit ||
    result.page.offset !== parsed.offset ||
    (parsed.offset > 0 &&
      (!parsed.snapshotToken || result.page.snapshotToken !== parsed.snapshotToken)) ||
    result.orders.length !==
      Math.min(parsed.limit, Math.max(0, result.page.total - parsed.offset)) ||
    result.page.hasMore !== parsed.offset + parsed.limit < result.page.total ||
    new Set(result.orders.map((order) => order.id)).size !== result.orders.length ||
    result.orders.some((order) => order.groupId !== groupId)
  )
    throw new Error('WORK_ORDER_SOURCE_INVALID');
  return result;
};
export const getWorkOrderDetail = (groupId: string, id: number): Promise<WorkOrderDetailResponse> =>
  request.get(endpoints.workOrderDetail(groupId, id));
export const getWorkOrderCategories = (groupId: string): Promise<WorkOrderCategoriesResponse> =>
  request.get(endpoints.workOrderCategories(groupId));
export const getWorkOrderUsers = (groupId: string): Promise<WorkOrderUsersResponse> =>
  request.get(endpoints.workOrderUsers(groupId));
export const getWorkOrderAssignees = (
  groupId: string,
  id: number,
): Promise<WorkOrderAssigneesResponse> => request.get(endpoints.workOrderAssignees(groupId, id));
export const assignWorkOrderAssignees = async (
  groupId: string,
  id: number,
  input: WorkOrderAssignRequest,
): Promise<WorkOrderMutationResponse> => {
  const response: WorkOrderMutationResponse = await request.put(
    endpoints.workOrderAssignees(groupId, id),
    input,
  );
  if (response.workOrderId !== id) {
    throw new Error('WORK_ORDER_IDENTITY_MISMATCH');
  }
  return response;
};
export const createWorkOrder = (
  groupId: string,
  input: WorkOrderCreateRequest,
): Promise<WorkOrderMutationResponse> => request.post(endpoints.workOrders(groupId), input);
export const updateWorkOrder = async (
  groupId: string,
  id: number,
  input: WorkOrderUpdateRequest,
): Promise<WorkOrderMutationResponse> => {
  const response: WorkOrderMutationResponse = await request.patch(
    endpoints.workOrderDetail(groupId, id),
    input,
  );
  if (response.workOrderId !== id) {
    throw new Error('WORK_ORDER_IDENTITY_MISMATCH');
  }
  return response;
};

export function getInsightsAccess(): Promise<TInsightsAccessResponse> {
  return request.get(endpoints.insightsAccess());
}

export function getConversationTraceAvailability(
  conversationId: string,
): Promise<TTraceAvailability> {
  return request.get(endpoints.conversationTraceAvailability(conversationId));
}

export function getConversationTraceRecords(
  { conversationId, cursor }: TTracePageParams,
  signal?: AbortSignal,
): Promise<TTracePage> {
  return request.get(
    endpoints.conversationTraceRecords(conversationId, cursor),
    signal ? { signal } : undefined,
  );
}

export function getConversationTraceRecord(
  { conversationId, recordId, messageId, sourceId }: TTraceRecordParams,
  signal?: AbortSignal,
): Promise<TTraceRecordDetail> {
  return request.get(
    endpoints.conversationTraceRecord(conversationId, recordId, messageId, sourceId),
    signal ? { signal } : undefined,
  );
}

export function getLangfuseConnection(): Promise<t.TLangfuseConnectionStatus> {
  return request.get(endpoints.adminLangfuseConnection());
}

export function updateLangfuseConnection(
  payload: t.TUpdateLangfuseConnectionRequest,
): Promise<t.TLangfuseConnectionStatus> {
  return request.put(endpoints.adminLangfuseConnection(), payload);
}

export function testLangfuseConnection(
  payload: t.TLangfuseConnectionTestRequest,
): Promise<t.TLangfuseConnectionTestResponse> {
  return request.post(endpoints.adminLangfuseConnectionTest(), payload);
}

export function getLangfuseSessionLink(
  conversationId: string,
): Promise<t.TLangfuseSessionLinkResponse> {
  return request.get(endpoints.adminLangfuseSessionLink(conversationId));
}

export function revokeUserKey(name: string): Promise<unknown> {
  return request.delete(endpoints.revokeUserKey(name));
}

export function revokeAllUserKeys(): Promise<unknown> {
  return request.delete(endpoints.revokeAllUserKeys());
}

export function deleteUser(payload?: t.TDeleteUserRequest): Promise<unknown> {
  return request.deleteWithOptions(endpoints.deleteUser(), { data: payload });
}

export function getCodeEnvironments(): Promise<t.TCodeEnvironmentsResponse> {
  return request.get(endpoints.codeEnvironments());
}

export function getCodeEnvironmentStatus(id: string): Promise<t.TCodeEnvironmentStatusResponse> {
  return request.get(endpoints.codeEnvironmentStatus(id));
}

export function moveConversationCodeEnvironment({
  conversationId,
  from,
  to,
}: t.TCodeEnvironmentMoveRequest): Promise<t.TCodeEnvironmentMoveResponse> {
  return request.patch(endpoints.codeEnvironmentConversationDecision(conversationId), {
    from,
    to,
  });
}

export function pairCodeEnvironment(payload: {
  name: string;
  controlPlaneId: string;
}): Promise<t.TCodeEnvironmentPairingResponse> {
  return request.post(endpoints.codeEnvironmentPairings(), payload);
}

export function deleteCodeEnvironment(
  id: string,
): Promise<{ environment: t.TCodeEnvironmentSummary }> {
  return request.delete(endpoints.codeEnvironmentById(id));
}

export function updateCodeEnvironmentSettings({
  id,
  settings,
}: {
  id: string;
  settings: config.CodeEnvironmentUserSettings;
}): Promise<{ environment: t.TCodeEnvironmentSummary }> {
  return request.patch(endpoints.codeEnvironmentSettings(id), { settings });
}

export function getFavorites(): Promise<q.TUserFavorite[]> {
  return request.get(`${endpoints.apiBaseUrl()}/api/user/settings/favorites`);
}

export function updateFavorites(favorites: q.TUserFavorite[]): Promise<q.TUserFavorite[]> {
  return request.post(`${endpoints.apiBaseUrl()}/api/user/settings/favorites`, {
    favorites,
  });
}

/** Combined Pinned-section display order: favorite and pinned-chat entry keys interleaved. */
export function getPinnedOrder(): Promise<string[]> {
  return request.get(endpoints.pinnedOrder());
}

export function getAgentAppearance(): Promise<Record<string, string>> {
  return request.get(endpoints.agentAppearance());
}

export function clearAgentAppearance(): Promise<{ cleared: boolean }> {
  return request.delete(endpoints.agentAppearance());
}

export function setAgentAppearance(
  agentId: string,
  appearance: string,
): Promise<{ appearance: string }> {
  return request.put(`${endpoints.agentAppearance()}/${encodeURIComponent(agentId)}`, {
    appearance,
  });
}

export function updatePinnedOrder(pinnedOrder: string[]): Promise<string[]> {
  return request.post(endpoints.pinnedOrder(), { pinnedOrder });
}

/** Tool favorites — starred marketplace items (builtins, tools, MCP servers, skills). */
export function getToolFavorites(): Promise<q.TToolFavorite[]> {
  return request.get(endpoints.toolFavorites());
}

export function addToolFavorite(favorite: q.TToolFavorite): Promise<q.TToolFavorite> {
  return request.put(endpoints.toolFavorite(favorite.itemType, favorite.itemId));
}

export function removeToolFavorite(favorite: q.TToolFavorite): Promise<{ ok: boolean }> {
  return request.delete(endpoints.toolFavorite(favorite.itemType, favorite.itemId));
}

/** Per-user skill active/inactive overrides. */
export function getSkillStates(): Promise<sk.TSkillStatesResponse> {
  return request.get(endpoints.skillStates());
}

export function updateSkillStates(
  skillStates: sk.TSkillStatesResponse,
): Promise<sk.TSkillStatesResponse> {
  return request.post(endpoints.skillStates(), { skillStates });
}

export function getSharedMessages(shareId: string): Promise<t.TSharedMessagesResponse> {
  return request.get(endpoints.shareMessages(shareId));
}

export function getSharedStartupConfig(shareId: string): Promise<config.TSharedLinkStartupConfig> {
  return request.get(endpoints.sharedStartupConfig(shareId));
}

export const listSharedLinks = async (
  params: q.SharedLinksListParams,
): Promise<q.SharedLinksResponse> => {
  const { pageSize, sortBy, sortDirection, search, cursor } = params;

  return request.get(endpoints.getSharedLinks(pageSize, sortBy, sortDirection, search, cursor));
};

export function getSharedLink(
  conversationId: string,
  signal?: AbortSignal,
): Promise<t.TSharedLinkGetResponse> {
  return request.get(endpoints.getSharedLink(conversationId), signal ? { signal } : undefined);
}

export function createSharedLink(
  conversationId: string,
  targetMessageId?: string,
  snapshotFiles?: boolean,
): Promise<t.TSharedLinkResponse> {
  return request.post(endpoints.createSharedLink(conversationId), {
    targetMessageId,
    snapshotFiles,
  });
}

export function updateSharedLink(
  shareId: string,
  targetMessageId?: string,
  snapshotFiles?: boolean,
): Promise<t.TSharedLinkResponse> {
  return request.patch(endpoints.updateSharedLink(shareId), {
    targetMessageId,
    snapshotFiles,
  });
}

export function deleteSharedLink(shareId: string): Promise<m.TDeleteSharedLinkResponse> {
  return request.delete(endpoints.shareMessages(shareId));
}

export function updateUserKey(payload: t.TUpdateUserKeyRequest) {
  const { value } = payload;
  if (!value) {
    throw new Error('value is required');
  }

  return request.put(endpoints.keys(), payload);
}

export function getAgentApiKeys(): Promise<t.TAgentApiKeyListResponse> {
  return request.get(endpoints.apiKeys());
}

export function createAgentApiKey(
  payload: t.TAgentApiKeyCreateRequest,
): Promise<t.TAgentApiKeyCreateResponse> {
  return request.post(endpoints.apiKeys(), payload);
}

export function deleteAgentApiKey(id: string): Promise<void> {
  return request.delete(endpoints.apiKeyById(id));
}

export function getPresets(): Promise<s.TPreset[]> {
  return request.get(endpoints.presets());
}

export function createPreset(payload: s.TPreset): Promise<s.TPreset> {
  return request.post(endpoints.presets(), payload);
}

export function updatePreset(payload: s.TPreset): Promise<s.TPreset> {
  return request.post(endpoints.presets(), payload);
}

export function deletePreset(arg: s.TPreset | undefined): Promise<m.PresetDeleteResponse> {
  return request.post(endpoints.deletePreset(), arg);
}

export function getSearchEnabled(): Promise<boolean> {
  return request.get(endpoints.searchEnabled());
}

export function getUser(): Promise<t.TUser> {
  return request.get(endpoints.user());
}

export function updateUserPreferences(
  preferences: t.TUpdateUserPreferencesRequest,
): Promise<t.TUpdateUserPreferencesResponse> {
  return request.patch(endpoints.userPreferences(), preferences);
}

export function completeLeafWorkspaceSetup(): Promise<{
  updated: boolean;
  leafWorkspaceSetupStatus: 'complete';
}> {
  return request.post(endpoints.completeLeafWorkspaceSetup());
}

export function saveOnboardingProfile(profile: {
  name: string;
  phone: string;
}): Promise<{ name: string; phone: string }> {
  return request.patch(endpoints.onboardingProfile(), profile);
}
export const searchOnboardingCompanies = (
  query: string,
): Promise<{ companies: Array<{ companyId: string; name: string }> }> =>
  request.get(`${endpoints.onboardingCompanies()}?q=${encodeURIComponent(query)}`);
export const getOnboardingPmsSuggestions = (): Promise<{
  suggestions: Array<{ projectId: string; projectName: string; companyName: string | null }>;
}> => request.get(endpoints.onboardingPmsSuggestions());
export const requestOnboardingCompany = (
  companyId: string,
  requestId: string,
): Promise<{ request: { companyId: string; status: string } }> =>
  request.post(endpoints.onboardingJoinRequests(companyId), { requestId });
export const getOnboardingMyRequests = (): Promise<{
  requests: Array<{ companyId: string; status: 'pending' | 'approved' | 'rejected' }>;
}> => request.get(endpoints.onboardingMyRequests());
export const registerOnboardingCompany = (input: {
  companyId: string;
  operationId: string;
  name: string;
  profile: {
    kind: 'commercial';
    legalName: null;
    registrationNumber: null;
    address: null;
    contactNumber: null;
    contactEmail: null;
    latitude: null;
    longitude: null;
    chairpersonName: null;
  };
}): Promise<{ companyId: string; operationId: string; status: string }> =>
  request.post(endpoints.onboardingCompany(), input);
export const completeOnboarding = (
  input: { mode: 'personal' } | { mode: 'company'; companyId: string; operationId?: string },
): Promise<{ status: 'complete'; mode: 'personal' | 'company' }> =>
  request.post(endpoints.onboardingComplete(), input);

export function getUserBalance(): Promise<t.TBalanceResponse> {
  return request.get(endpoints.balance());
}

export const login = (payload: t.TLoginUser): Promise<t.TLoginResponse> => {
  const { provider, ...credentials } = payload;
  return request.post(provider === 'leaf' ? endpoints.leafLogin() : endpoints.login(), credentials);
};

export const getLeafContext = (signal?: AbortSignal): Promise<LeafContext> =>
  request.get(endpoints.leafContext(), { ...bootstrapReadOptions, signal });
export const getLeafConversationRoom = (id: string): Promise<LeafRoom | null> =>
  request.get(endpoints.leafConversationRoom(id));
export const selectLeafRoom = (payload: LeafRoomRequest): Promise<LeafRoom> =>
  request.post(endpoints.leafRoom(), payload);
export const resolveLeafMasterConversation = (
  room: LeafRoomRequest,
): Promise<{ conversationId: string | null }> =>
  request.post(endpoints.leafMasterConversationResolve(), { room });
export const resolveLeafSpecialConversation = (payload: {
  agentId: string;
  room: LeafRoomRequest;
  existingOnly?: boolean;
}): Promise<{ kind: 'master' | 'missing' } | { conversationId: string }> =>
  request.post(endpoints.leafSpecialConversationResolve(), payload);
export const claimLeafMasterConversation = (
  room: LeafRoomRequest,
  conversationId: string,
): Promise<{ conversationId: string }> =>
  request.post(endpoints.leafMasterConversationClaim(), { room, conversationId });
export const refreshLeafAccess = (payload: LeafRefreshRequest): Promise<LeafRefreshResponse> =>
  request.post(endpoints.leafRefresh(), payload);

export const getLeafDrafts = (): Promise<LeafDraft[]> => request.get(endpoints.leafDrafts());
export const getWhatsAppAvatars = (
  accountId: string,
  chatIds: string[],
  signal?: AbortSignal,
): Promise<{ items: WhatsAppAvatar[] }> =>
  request.post(endpoints.whatsappAvatars(accountId), { chatIds }, { signal });
export const getLeafWorkTasks = (search: LeafWorkSearch): Promise<LeafWorkTasksResponse> =>
  request.get(
    endpoints.leafWorkTasks(
      search.groupId,
      search.query ?? '',
      search.limit,
      search.offset,
      search.status,
    ),
  );
export const getLeafWorkTask = (groupId: string, taskId: number): Promise<LeafWorkTask | null> =>
  request.get(endpoints.leafWorkTask(groupId, taskId));
export const getLeafSystemWorkTask = (
  groupId: string,
  taskId: number,
): Promise<LeafSystemWorkTask | null> => request.get(endpoints.leafSystemWorkTask(groupId, taskId));
export const getLeafSystemWorkTasks = (
  groupId: string,
  query: string,
  status: string | undefined,
  limit: number,
  offset: number,
  assignment: 'mine' | 'all' = 'mine',
): Promise<LeafSystemWorkTasksResponse> =>
  request.get(endpoints.leafSystemWorkTasks(groupId, query, status, limit, offset, assignment));
export const getLeafSystemWorkOrderTasks = (
  groupId: string,
  workOrderId: number,
  limit: number,
  offset: number,
): Promise<LeafSystemWorkOrderTasksResponse> =>
  request.get(endpoints.leafSystemWorkOrderTasks(groupId, workOrderId, limit, offset));
export const updateLeafWorkTask = (
  groupId: string,
  taskId: number,
  data: LeafTaskMutationRequest,
): Promise<LeafTaskMutationResponse> =>
  request.patch(endpoints.leafWorkTask(groupId, taskId), data);
export const updateLeafWorkSubtask = (
  groupId: string,
  taskId: number,
  subtaskId: number,
  data: LeafTaskMutationRequest,
): Promise<LeafTaskMutationResponse> =>
  request.patch(endpoints.leafWorkSubtask(groupId, taskId, subtaskId), data);
export const getLeafTaskConversations = (
  groupId: string,
  taskId: number,
  limit = 25,
  offset = 0,
): Promise<LeafTaskConversationsResponse> =>
  request.get(endpoints.leafTaskConversations(groupId, taskId, limit, offset));
export const captureLeafWork = (
  payload: LeafWorkCaptureRequest,
): Promise<LeafWorkCaptureResponse> => request.post(endpoints.leafWorkCapture(), payload);
export const getLeafWorkAttempts = (
  groupId: string,
  limit?: number,
): Promise<LeafWorkAttemptsResponse> => request.get(endpoints.leafWorkAttempts(groupId, limit));
export const getLeafReceivedHandoffs = (
  groupId: string,
  cursor?: string,
): Promise<LeafReceivedHandoffsPage> =>
  request.get(endpoints.leafReceivedHandoffs(groupId, cursor));
export const getLeafReceivedHandoffDetail = (id: string): Promise<LeafReceivedHandoffDetail> =>
  request.get(endpoints.leafReceivedHandoffDetail(id));
export const claimLeafReceivedHandoff = (
  id: string,
  revision: number,
): Promise<LeafClaimReceivedHandoffResult> =>
  request.post(endpoints.leafClaimReceivedHandoff(id), { revision });
export const saveLeafReceivedHandoffDraft = (input: {
  id: string;
  handoffId: string;
  revision: number;
  claimToken: string;
  content: string;
}): Promise<LeafReceivedHandoffDraft> =>
  request.post(endpoints.leafSaveReceivedHandoffDraft(input.handoffId), input);
export const completeLeafReceivedHandoff = (
  id: string,
  revision: number,
  claimToken: string,
  resultRef: string,
): Promise<LeafCompleteReceivedHandoffResult> =>
  request.post(endpoints.leafCompleteReceivedHandoff(id), {
    revision,
    claimToken,
    resultRef,
  });
export const getLeafSentHandoffs = (
  groupId: string,
  cursor?: string,
): Promise<LeafSentHandoffsPage> => request.get(endpoints.leafSentHandoffs(groupId, cursor));
export const getLeafAdministrativeHandoffs = (
  groupId?: string,
  cursor?: string,
): Promise<LeafAdministrativeHandoffsPage> =>
  request.get(endpoints.leafAdministrativeHandoffs(groupId, cursor));
export const getLeafAdministrativeHandoffAccess = (): Promise<{
  allowed: boolean;
}> => request.get(endpoints.leafAdministrativeHandoffAccess());
export const getLeafAdministrativeHandoffDetail = (
  id: string,
  groupId: string,
  workOrderId: string,
): Promise<LeafAdministrativeHandoffDetail> =>
  request.get(endpoints.leafAdministrativeHandoffDetail(id, groupId, workOrderId));
export const cancelLeafSentHandoff = (
  id: string,
  revision: number,
): Promise<LeafCancelSentHandoffResult | { status: 'conflict' | 'not_found' }> =>
  request.post(endpoints.leafCancelSentHandoff(id), { revision });
export const pauseLeafSentHandoff = (
  id: string,
  revision: number,
): Promise<LeafSentHandoffTransitionResult> =>
  request.post(endpoints.leafPauseSentHandoff(id), { revision });
export const resumeLeafSentHandoff = (
  id: string,
  revision: number,
): Promise<LeafSentHandoffTransitionResult> =>
  request.post(endpoints.leafResumeSentHandoff(id), { revision });
export const getLeafSentHandoffDetail = (id: string): Promise<LeafSentHandoffDetail> =>
  request.get(endpoints.leafSentHandoffDetail(id));
export const getLeafEligibleRecipients = (id: string): Promise<LeafEligibleRecipients> =>
  request.get(endpoints.leafEligibleRecipients(id));
export const getLeafPrecreateEligibleRecipients = (
  groupId: string,
  workOrderId: string,
  recipientAgentId: string,
): Promise<LeafEligibleRecipients> =>
  request.get(endpoints.leafPrecreateEligibleRecipients(groupId, workOrderId, recipientAgentId));
export const createLeafHandoff = (input: LeafCreateHandoffInput): Promise<LeafCreatedHandoff> =>
  request.post(endpoints.leafCreateHandoff(), input);
export const reassignLeafSentHandoff = (
  id: string,
  revision: number,
  recipientUserId: string,
): Promise<LeafReassignSentHandoffResult> =>
  request.post(endpoints.leafReassignSentHandoff(id), {
    revision,
    recipientUserId,
  });
export const getLeafSentHandoffResult = (id: string): Promise<LeafSentHandoffResult> =>
  request.get(endpoints.leafSentHandoffResult(id));
export const reviseLeafSentHandoff = (
  id: string,
  revision: number,
  instruction: string,
): Promise<LeafReviseSentHandoffResult> =>
  request.post(endpoints.leafReviseSentHandoff(id), { revision, instruction });
export const getLeafWorkOrderReferences = (
  groupId: string,
  workOrderId: number,
  offset = 0,
  limit = 25,
): Promise<LeafWorkOrderReferencesResponse> =>
  request.get(endpoints.leafWorkOrderReferences(groupId, workOrderId, offset, limit));
export const getLeafWorkOrder = (
  groupId: string,
  workOrderId: number,
  offset = 0,
  limit = 25,
): Promise<LeafWorkOrderDetailResponse> =>
  request.get(endpoints.leafWorkOrder(groupId, workOrderId, offset, limit));
export const getLeafRelatedWork = (conversationId: string): Promise<LeafRelatedWorkResponse> =>
  request.get(endpoints.leafRelatedWork(conversationId));
export const linkLeafWork = (conversationId: string, link: LeafWorkLink): Promise<void> =>
  request.post(endpoints.leafWorkLinks(conversationId), link);
export const unlinkLeafWork = (conversationId: string, link: LeafWorkLink): Promise<void> =>
  request.delete(endpoints.leafWorkLink(conversationId, link.groupId, link.taskId));
export const upsertLeafDraft = (payload: LeafDraft): Promise<LeafDraft> =>
  request.post(endpoints.leafDrafts(), payload);

export const logout = (): Promise<m.TLogoutResponse> => {
  return request.post(endpoints.logout());
};

export const register = (payload: t.TRegisterUser) => {
  return request.post(endpoints.register(), payload);
};

export const userKeyQuery = (name: string): Promise<t.TCheckUserKeyResponse> =>
  request.get(endpoints.userKeyQuery(name));

export const requestPasswordReset = (
  payload: t.TRequestPasswordReset,
): Promise<t.TRequestPasswordResetResponse> => {
  return request.post(endpoints.requestPasswordReset(), payload);
};

export const resetPassword = (payload: t.TResetPassword) => {
  return request.post(endpoints.resetPassword(), payload);
};

export const verifyEmail = (payload: t.TVerifyEmail): Promise<t.VerifyEmailResponse> => {
  return request.post(endpoints.verifyEmail(), payload);
};

export const requestEmailChange = (
  payload: t.TRequestEmailChange,
): Promise<t.TEmailChangeResponse> => {
  return request.post(endpoints.requestEmailChange(), payload);
};

export const confirmEmailChange = (
  payload: t.TConfirmEmailChange,
): Promise<t.TEmailChangeResponse> => {
  return request.post(endpoints.confirmEmailChange(), payload);
};

export const resendVerificationEmail = (
  payload: t.TResendVerificationEmail,
): Promise<t.VerifyEmailResponse> => {
  return request.post(endpoints.resendVerificationEmail(), payload);
};

export const updateUserPlugins = (payload: t.TUpdateUserPlugins) => {
  return request.post(endpoints.userPlugins(), payload);
};

export const reinitializeMCPServer = (serverName: string): Promise<mcp.MCPReinitializeResponse> => {
  return request.post(endpoints.mcpReinitialize(serverName));
};

export const bindMCPOAuth = (serverName: string): Promise<{ success: boolean }> => {
  return request.post(endpoints.mcpOAuthBind(serverName));
};

export const bindActionOAuth = (actionId: string): Promise<{ success: boolean }> => {
  return request.post(endpoints.actionOAuthBind(actionId));
};

export const getMCPConnectionStatus = (): Promise<q.MCPConnectionStatusResponse> => {
  return request.get(endpoints.mcpConnectionStatus());
};

export const getMCPAuthValues = (serverName: string): Promise<q.MCPAuthValuesResponse> => {
  return request.get(endpoints.mcpAuthValues(serverName));
};

export function cancelMCPOAuth(serverName: string): Promise<m.CancelMCPOAuthResponse> {
  return request.post(endpoints.cancelMCPOAuth(serverName), {});
}

export function getMCPOAuthStatus(flowId: string): Promise<mcp.MCPOAuthStatusResponse> {
  return request.get(endpoints.mcpOAuthStatus(flowId));
}

/* Config */

export type StartupConfigOptions = {
  context?: config.StartupConfigContext;
};

export const getStartupConfig = (
  options?: StartupConfigOptions,
): Promise<
  config.TStartupConfig & {
    mcpCustomUserVars?: Record<string, { title: string; description: string }>;
  }
> => {
  return request.get(endpoints.config(options?.context), bootstrapReadOptions);
};

export const getAIEndpoints = (): Promise<t.TEndpointsConfig> => {
  return request.get(endpoints.aiEndpoints(), bootstrapReadOptions);
};

export const getTokenConfig = (): Promise<t.TTokenConfigMap> => {
  return request.get(endpoints.tokenConfig());
};

export const getReasoningCapabilities = (
  endpoint: string,
): Promise<t.TReasoningCapabilitiesResponse> => {
  return request.get(endpoints.reasoningCapabilities(endpoint));
};

export const getModels = async (): Promise<t.TModelsConfig> => {
  return request.get(endpoints.models(), bootstrapReadOptions);
};

/* Assistants */

export const createAssistant = ({
  version,
  ...data
}: a.AssistantCreateParams): Promise<a.Assistant> => {
  return request.post(endpoints.assistants({ version }), data);
};

export const getAssistantById = ({
  endpoint,
  assistant_id,
  version,
}: {
  endpoint: s.AssistantsEndpoint;
  assistant_id: string;
  version: number | string | number;
}): Promise<a.Assistant> => {
  return request.get(
    endpoints.assistants({
      path: assistant_id,
      endpoint,
      version,
    }),
  );
};

export const updateAssistant = ({
  assistant_id,
  data,
  version,
}: {
  assistant_id: string;
  data: a.AssistantUpdateParams;
  version: number | string;
}): Promise<a.Assistant> => {
  return request.patch(
    endpoints.assistants({
      path: assistant_id,
      version,
    }),
    data,
  );
};

export const deleteAssistant = ({
  assistant_id,
  model,
  endpoint,
  version,
}: m.DeleteAssistantBody & { version: number | string }): Promise<void> => {
  return request.delete(
    endpoints.assistants({
      path: assistant_id,
      options: { model, endpoint },
      version,
    }),
  );
};

export const listAssistants = (
  params: a.AssistantListParams,
  version: number | string,
): Promise<a.AssistantListResponse> => {
  return request.get(
    endpoints.assistants({
      version,
      options: params,
    }),
  );
};

export function getAssistantDocs({
  endpoint,
  version,
}: {
  endpoint: s.AssistantsEndpoint | string;
  version: number | string;
}): Promise<a.AssistantDocument[]> {
  if (!s.isAssistantsEndpoint(endpoint)) {
    return Promise.resolve([]);
  }
  return request.get(
    endpoints.assistants({
      path: 'documents',
      version,
      options: { endpoint },
      endpoint: endpoint as s.AssistantsEndpoint,
    }),
  );
}

/* Tools */

export const getAvailableTools = (
  _endpoint: s.AssistantsEndpoint | s.EModelEndpoint.agents,
  version?: number | string,
): Promise<s.TPlugin[]> => {
  let path = '';
  if (s.isAssistantsEndpoint(_endpoint)) {
    const endpoint = _endpoint as s.AssistantsEndpoint;
    path = endpoints.assistants({
      path: 'tools',
      endpoint: endpoint,
      version: version ?? config.defaultAssistantsVersion[endpoint],
    });
  } else {
    path = endpoints.agents({
      path: 'tools',
    });
  }

  return request.get(path);
};

/* MCP Tools - Decoupled from regular tools */

export const getMCPTools = (): Promise<q.MCPServersResponse> => {
  return request.get(endpoints.mcp.tools);
};

export const getVerifyAgentToolAuth = (
  params: q.VerifyToolAuthParams,
): Promise<q.VerifyToolAuthResponse> => {
  return request.get(
    endpoints.agents({
      path: `tools/${params.toolId}/auth`,
    }),
  );
};

export const callTool = <T extends m.ToolId>({
  toolId,
  toolParams,
}: {
  toolId: T;
  toolParams: m.ToolParams<T>;
}): Promise<m.ToolCallResponse> => {
  return request.post(
    endpoints.agents({
      path: `tools/${toolId}/call`,
    }),
    toolParams,
  );
};

export const resetToolApprovalGrants = (params: {
  agentId: string;
  toolName?: string;
}): Promise<{ reset: true }> => request.post(endpoints.resetToolApprovalGrants(), params);

export const getToolCalls = (params: q.GetToolCallParams): Promise<q.ToolCallResults> => {
  return request.get(
    endpoints.agents({
      path: 'tools/calls',
      options: params,
    }),
  );
};

/* Files */

export const getFiles = (params?: { limit?: number }): Promise<f.TFile[]> => {
  return request.get(
    endpoints.files(),
    params?.limit != null ? { params: { limit: params.limit } } : undefined,
  );
};

/**
 * Poll the lifecycle of an inline file preview. Returns the smallest
 * shape needed to drive the UI:
 *   - `status` always present (defaults to `'ready'` server-side for
 *     legacy records that pre-date the field).
 *   - `text` and `textFormat` only when `status === 'ready'` and text
 *     was extracted (preserves the HTML-or-null security contract).
 *   - `previewError` only when `status === 'failed'`.
 *
 * Called from `useFilePreview`; React Query's `refetchInterval`
 * polls while `status === 'pending'` and stops on terminal status.
 */
export const getFilePreview = (fileId: string): Promise<f.TFilePreview> => {
  return request.get(endpoints.filePreview(fileId));
};

/** Preview status for a snapshotted file served through a shared link. */
export const getSharedFilePreview = (shareId: string, fileId: string): Promise<f.TFilePreview> => {
  return request.get(endpoints.sharedFilePreview(shareId, fileId));
};

export const getAgentFiles = (agentId: string): Promise<f.TFile[]> => {
  return request.get(endpoints.agentFiles(agentId));
};

export const getFileConfig = (): Promise<TFileConfig> => {
  return request.get(`${endpoints.files()}/config`);
};

export const uploadImage = (
  data: FormData,
  signal?: AbortSignal | null,
  sseEnabled = false,
): Promise<f.TFileUpload> => {
  const requestConfig = signal ? { signal } : undefined;
  if (sseEnabled) {
    return uploadEventStream(endpoints.images(), data, signal);
  }
  return request.postMultiPart(endpoints.images(), data, requestConfig);
};

export const uploadFile = (
  data: FormData,
  signal?: AbortSignal | null,
  sseEnabled = false,
): Promise<f.TFileUpload> => {
  const requestConfig = signal ? { signal } : undefined;
  if (sseEnabled) {
    return uploadEventStream(endpoints.files(), data, signal);
  }
  return request.postMultiPart(endpoints.files(), data, requestConfig);
};

/**
 * Marks uploaded files as used (owner-scoped TTL touch) so the upload-window
 * TTL cannot reap attachments held in a client-side queue during a long run.
 * Best-effort: callers fire-and-forget — send-time marking is the backstop.
 */
export const markFilesUsage = (body: f.TFilesUsageBody): Promise<f.TFilesUsageResponse> => {
  return request.post(endpoints.fileUsage(), body);
};

/* actions */

export const updateAction = (data: m.UpdateActionVariables): Promise<m.UpdateActionResponse> => {
  const { assistant_id, version, ...body } = data;
  return request.post(
    endpoints.assistants({
      path: `actions/${assistant_id}`,
      version,
    }),
    body,
  );
};

export function getActions(): Promise<ag.Action[]> {
  return request.get(
    endpoints.agents({
      path: 'actions',
    }),
  );
}

export const deleteAction = async ({
  assistant_id,
  action_id,
  model,
  version,
  endpoint,
}: m.DeleteActionVariables & { version: number | string }): Promise<void> =>
  request.delete(
    endpoints.assistants({
      path: `actions/${assistant_id}/${action_id}/${model}`,
      version,
      endpoint,
    }),
  );

/**
 * Agents
 */

export const createAgent = ({ ...data }: ag.AgentCreateParams): Promise<ag.Agent> => {
  return request.post(endpoints.agents({}), data);
};

export const getAgentById = ({ agent_id }: { agent_id: string }): Promise<ag.Agent> => {
  return request.get(
    endpoints.agents({
      path: agent_id,
    }),
  );
};

export const getExpandedAgentById = ({ agent_id }: { agent_id: string }): Promise<ag.Agent> => {
  return request.get(
    endpoints.agents({
      path: `${agent_id}/expanded`,
    }),
  );
};

export const getAgentVersions = ({ agent_id }: { agent_id: string }): Promise<ag.Agent[]> => {
  return request.get(
    endpoints.agents({
      path: `${agent_id}/versions`,
    }),
  );
};

export const updateAgent = ({
  agent_id,
  data,
}: {
  agent_id: string;
  data: ag.AgentUpdateParams;
}): Promise<ag.Agent> => {
  return request.patch(
    endpoints.agents({
      path: agent_id,
    }),
    data,
  );
};

export const duplicateAgent = ({
  agent_id,
}: m.DuplicateAgentBody): Promise<{
  agent: ag.Agent;
  actions: ag.Action[];
}> => {
  return request.post(
    endpoints.agents({
      path: `${agent_id}/duplicate`,
    }),
  );
};

export const deleteAgent = ({ agent_id }: m.DeleteAgentBody): Promise<void> => {
  return request.delete(
    endpoints.agents({
      path: agent_id,
    }),
  );
};

export const listAgents = (params: ag.AgentListParams): Promise<ag.AgentListResponse> => {
  return request.get(
    endpoints.agents({
      options: params,
    }),
    bootstrapReadOptions,
  );
};

export const revertAgentVersion = ({
  agent_id,
  version_index,
}: {
  agent_id: string;
  version_index: number;
}): Promise<ag.Agent> => request.post(endpoints.revertAgentVersion(agent_id), { version_index });

/* Marketplace */

/**
 * Get agent categories with counts for marketplace tabs
 */
export const getAgentCategories = (): Promise<t.TMarketplaceCategory[]> => {
  return request.get(endpoints.agents({ path: 'categories' }));
};

/**
 * Unified marketplace agents endpoint with query string controls
 */
export const getMarketplaceAgents = (params: ag.AgentListParams): Promise<ag.AgentListResponse> => {
  return request.get(
    endpoints.agents({
      options: params,
    }),
  );
};

/* Tools */

export const getAvailableAgentTools = (): Promise<s.TPlugin[]> => {
  return request.get(
    endpoints.agents({
      path: 'tools',
    }),
  );
};

/* Actions */

export const updateAgentAction = (
  data: m.UpdateAgentActionVariables,
): Promise<m.UpdateAgentActionResponse> => {
  const { agent_id, ...body } = data;
  return request.post(
    endpoints.agents({
      path: `actions/${agent_id}`,
    }),
    body,
  );
};

export const deleteAgentAction = async ({
  agent_id,
  action_id,
}: m.DeleteAgentActionVariables): Promise<void> =>
  request.delete(
    endpoints.agents({
      path: `actions/${agent_id}/${action_id}`,
    }),
  );

/**
 * MCP Servers
 */

/**
 *
 * Ensure and List loaded mcp server configs from the cache Enriched with effective permissions.
 */
export const getMCPServers = async (): Promise<mcp.MCPServersListResponse> => {
  return request.get(endpoints.mcp.servers);
};

/**
 * Get a single MCP server by ID
 */
export const getMCPServer = async (serverName: string): Promise<mcp.MCPServerDBObjectResponse> => {
  return request.get(endpoints.mcpServer(serverName));
};

/**
 * Create a new MCP server
 */
export const createMCPServer = async (
  data: mcp.MCPServerCreateParams,
): Promise<mcp.MCPServerDBObjectResponse> => {
  return request.post(endpoints.mcp.servers, data);
};

/**
 * Update an existing MCP server
 */
export const updateMCPServer = async (
  serverName: string,
  data: mcp.MCPServerUpdateParams,
): Promise<mcp.MCPServerDBObjectResponse> => {
  return request.patch(endpoints.mcpServer(serverName), data);
};

/**
 * Delete an MCP server
 */
export const deleteMCPServer = async (serverName: string): Promise<{ success: boolean }> => {
  return request.delete(endpoints.mcpServer(serverName));
};

/**
 * Imports a conversations file.
 *
 * @param data - The FormData containing the file to import.
 * @returns A Promise that resolves to the import start response.
 */
export const importConversationsFile = (data: FormData): Promise<t.TImportResponse> => {
  return request.postMultiPart(endpoints.importConversation(), data);
};

export const uploadAvatar = (data: FormData): Promise<f.AvatarUploadResponse> => {
  return request.postMultiPart(endpoints.avatar(), data);
};

export const uploadAssistantAvatar = (data: m.AssistantAvatarVariables): Promise<a.Assistant> => {
  return request.postMultiPart(
    endpoints.assistants({
      isAvatar: true,
      path: `${data.assistant_id}/avatar`,
      options: { model: data.model, endpoint: data.endpoint },
      version: data.version,
    }),
    data.formData,
  );
};

export const uploadAgentAvatar = (data: m.AgentAvatarVariables): Promise<ag.Agent> => {
  return request.postMultiPart(
    `${endpoints.images()}/agents/${data.agent_id}/avatar`,
    data.formData,
  );
};

export const getFileDownload = async (userId: string, file_id: string): Promise<AxiosResponse> => {
  return request.getResponse(`${endpoints.files()}/download/${userId}/${file_id}`, {
    responseType: 'blob',
    headers: {
      Accept: 'application/octet-stream',
    },
  });
};

export const getFileDownloadURL = async (
  userId: string,
  file_id: string,
): Promise<f.FileDownloadURLResponse> => {
  return request.get(`${endpoints.files()}/download-url/${userId}/${file_id}`);
};

/** Blob download for a snapshotted file served through a shared link. */
export const getSharedFileDownload = async (
  shareId: string,
  file_id: string,
): Promise<AxiosResponse> => {
  return request.getResponse(endpoints.sharedFileDownload(shareId, file_id), {
    responseType: 'blob',
    headers: {
      Accept: 'application/octet-stream',
    },
  });
};

export const getCodeOutputDownload = async (url: string): Promise<AxiosResponse> => {
  return request.getResponse(url, {
    responseType: 'blob',
    headers: {
      Accept: 'application/octet-stream',
    },
  });
};

export const deleteFiles = async (payload: {
  files: f.BatchFile[];
  agent_id?: string;
  assistant_id?: string;
  tool_resource?: tl.EToolResources;
}): Promise<f.DeleteFilesResponse> =>
  request.deleteWithOptions(endpoints.files(), {
    data: payload,
  });

/* Speech */

export const speechToText = (data: FormData): Promise<f.SpeechToTextResponse> => {
  return request.postMultiPart(endpoints.speechToText(), data);
};

export const textToSpeech = (data: FormData): Promise<ArrayBuffer> => {
  return request.postTTS(endpoints.textToSpeechManual(), data);
};

export const getVoices = (): Promise<f.VoiceResponse> => {
  return request.get(endpoints.textToSpeechVoices());
};

export const getCustomConfigSpeech = (): Promise<t.TCustomConfigSpeechResponse> => {
  return request.get(endpoints.getCustomConfigSpeech());
};

/* conversations */

/** Asks for tool-call previews in a response whose messages seed the conversation cache. */
function withToolCallPreviews(url: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}${TOOL_CALL_PREVIEWS_PARAM}=${TOOL_CALL_PREVIEWS_VERSION}`;
}

export function duplicateConversation(
  payload: t.TDuplicateConvoRequest,
): Promise<t.TDuplicateConvoResponse> {
  return request.post(withToolCallPreviews(endpoints.duplicateConversation()), payload);
}

export function forkConversation(payload: t.TForkConvoRequest): Promise<t.TForkConvoResponse> {
  return request.post(withToolCallPreviews(endpoints.forkConversation()), payload);
}

export function forkSharedConversation(
  shareId: string,
  targetMessageIndex?: number,
  shareRevision?: string,
): Promise<t.TForkConvoResponse> {
  return request.post(withToolCallPreviews(endpoints.forkSharedMessages(shareId)), {
    targetMessageIndex,
    shareRevision,
  });
}

export function deleteConversation(payload: t.TDeleteConversationRequest) {
  return request.deleteWithOptions(endpoints.deleteConversation(), {
    data: { arg: payload },
  });
}

export function clearAllConversations(): Promise<unknown> {
  return request.delete(endpoints.deleteAllConversation());
}

export const listConversations = (
  params?: q.ConversationListParams,
  signal?: AbortSignal,
): Promise<q.ConversationListResponse> => {
  return request.get(endpoints.conversations(params ?? {}), { ...bootstrapReadOptions, signal });
};

export function getConversationById(id: string, signal?: AbortSignal): Promise<s.TConversation> {
  return request.get(endpoints.conversationById(id), { ...bootstrapReadOptions, signal });
}

export function updateConversation(
  payload: t.TUpdateConversationRequest,
): Promise<t.TUpdateConversationResponse> {
  return request.post(endpoints.updateConversation(), { arg: payload });
}

export function archiveConversation(
  payload: t.TArchiveConversationRequest,
): Promise<t.TArchiveConversationResponse> {
  return request.post(endpoints.archiveConversation(), { arg: payload });
}

export function archiveAllConversations(): Promise<t.TArchiveAllConversationsResponse> {
  return request.post(endpoints.archiveAllConversations(), {});
}

export function listProjects(params?: q.ProjectListParams): Promise<q.ProjectListResponse> {
  return request.get(endpoints.projects(params ?? {}));
}

export function createProject(payload: t.TCreateChatProjectRequest): Promise<t.TChatProject> {
  return request.post(endpoints.projects(), payload);
}

export function getProjectById(projectId: string): Promise<t.TChatProject> {
  return request.get(endpoints.projectById(projectId), bootstrapReadOptions);
}

export function updateProject(payload: t.TUpdateChatProjectRequest): Promise<t.TChatProject> {
  const { projectId, ...data } = payload;
  return request.patch(endpoints.projectById(projectId), data);
}

export function deleteProject(projectId: string): Promise<t.TDeleteChatProjectResponse> {
  return request.delete(endpoints.projectById(projectId));
}

export function getProjectFiles(projectId: string): Promise<t.TChatProjectFile[]> {
  return request.get(endpoints.projectFiles(projectId));
}

export function getAvailableProjectFiles(
  projectId: string,
  params: q.ProjectAvailableFilesParams = {},
): Promise<q.ProjectAvailableFilesResponse> {
  return request.get(endpoints.projectAvailableFiles(projectId, params));
}

export function addProjectFile(payload: {
  projectId: string;
  file_id: string;
}): Promise<t.TChatProject> {
  return request.post(endpoints.projectFiles(payload.projectId), {
    file_id: payload.file_id,
  });
}

export function removeProjectFile(payload: {
  projectId: string;
  file_id: string;
}): Promise<t.TChatProject> {
  return request.delete(endpoints.projectFile(payload.projectId, payload.file_id));
}

export function assignConversationToProject(
  payload: t.TAssignConversationToProjectRequest,
): Promise<t.TAssignConversationToProjectResponse> {
  const { conversationId, projectId } = payload;
  return request.put(endpoints.projectConversation(conversationId), {
    projectId,
  });
}

export function pinConversation(
  payload: t.TPinConversationRequest,
): Promise<t.TPinConversationResponse> {
  return request.post(endpoints.pinConversation(), { arg: payload });
}

export function markConversationSeen(
  payload: t.TMarkConversationSeenRequest,
): Promise<t.TMarkConversationSeenResponse> {
  return request.post(endpoints.markConversationSeen(), { arg: payload });
}

export function markConversationUnread(
  payload: t.TMarkConversationUnreadRequest,
): Promise<t.TMarkConversationUnreadResponse> {
  return request.post(endpoints.markConversationUnread(), { arg: payload });
}

export function genTitle(payload: m.TGenTitleRequest): Promise<m.TGenTitleResponse> {
  return request.get(endpoints.genTitle(payload.conversationId));
}

export const listMessages = (
  params?: q.MessagesListParams,
  options?: { toolPreviews?: boolean },
): Promise<q.MessagesListResponse> => {
  const url = endpoints.messagesList(params);
  return request.get(options?.toolPreviews === true ? withToolCallPreviews(url) : url);
};

export function updateMessage(payload: t.TUpdateMessageRequest): Promise<unknown> {
  const { conversationId, messageId, text } = payload;
  if (!conversationId) {
    throw new Error('conversationId is required');
  }

  return request.put(endpoints.messages({ conversationId, messageId }), {
    text,
  });
}

export function updateMessageContent(payload: t.TUpdateMessageContent): Promise<unknown> {
  const { conversationId, messageId, index, text } = payload;
  if (!conversationId) {
    throw new Error('conversationId is required');
  }

  return request.put(endpoints.messages({ conversationId, messageId }), {
    text,
    index,
  });
}

export const editArtifact = async ({
  messageId,
  ...params
}: m.TEditArtifactRequest): Promise<m.TEditArtifactResponse> => {
  return request.post(withToolCallPreviews(endpoints.messagesArtifacts(messageId)), params);
};

export const branchMessage = async (
  payload: m.TBranchMessageRequest,
): Promise<m.TBranchMessageResponse> => {
  return request.post(withToolCallPreviews(endpoints.messagesBranch()), payload);
};

export interface OwnerMessageText {
  canonicalText: string;
  messageId: string;
  revision: string;
  text?: string;
}

/** Private display data; never merge into ordinary message/query-cache objects. */
export function getOwnerMessageTexts(
  conversationId: string,
  messageIds: string[],
): Promise<{ messages: OwnerMessageText[] }> {
  return request.post(`${endpoints.messages({ conversationId })}/owner-text`, {
    messageIds,
  });
}

/**
 * Loads a conversation's messages. `toolPreviews` asks for bounded previews of settled tool
 * calls; a caller that needs every byte (export, share, trace) leaves it off.
 */
export function getMessagesByConvoId(
  conversationId: string,
  options?: { toolPreviews?: boolean },
): Promise<s.TMessage[]> {
  if (
    conversationId === config.Constants.NEW_CONVO ||
    conversationId === config.Constants.PENDING_CONVO
  ) {
    return Promise.resolve([]);
  }
  const url = endpoints.messages({ conversationId });
  return request.get(options?.toolPreviews === true ? withToolCallPreviews(url) : url);
}

export function getToolCallPart(params: q.ToolCallPartParams): Promise<q.ToolCallPartResponse> {
  return request.get(endpoints.messageToolCallPart(params));
}

export function getMessageById(conversationId: string, messageId: string): Promise<s.TMessage[]> {
  return request.get(endpoints.messages({ conversationId, messageId }));
}

export function getParentSubagents(parentConversationId: string): Promise<t.ParentSubagentIndex> {
  return request.get(endpoints.parentSubagents(parentConversationId));
}

export function getSubagentThread(
  parentConversationId: string,
  threadId: string,
  taskId?: string,
  cursor?: string,
): Promise<t.SubagentThreadView> {
  return request.get(endpoints.subagentThread(parentConversationId, threadId, taskId, cursor));
}

export function controlSubagentTask(
  parentConversationId: string,
  threadId: string,
  body: t.SubagentControlRequest,
): Promise<t.SubagentControlResponse> {
  return request.post(endpoints.subagentControl(parentConversationId, threadId), body);
}

export function getBackgroundTasks(conversationId: string): Promise<t.BackgroundTaskIndex> {
  return request.get(endpoints.backgroundTasks(conversationId));
}

export function cancelBackgroundTasks(
  conversationId: string,
  body: t.BackgroundTaskCancelRequest,
): Promise<t.BackgroundTaskCancelResponse> {
  return request.post(endpoints.backgroundTasksCancel(conversationId), body);
}

export function getConversationPullRequest(
  conversationId: string,
  options?: { signal?: AbortSignal },
): Promise<t.TConversationPullRequestResponse> {
  return request.get(endpoints.conversationPullRequest(conversationId), options);
}

export function getConversationPullRequests(
  conversationIds: string[],
  options?: { signal?: AbortSignal },
): Promise<t.TConversationPullRequestsResponse> {
  return request.post(endpoints.conversationPullRequests(), { conversationIds }, options);
}

export function getPullRequestConnection(): Promise<t.TPullRequestConnection> {
  return request.get(endpoints.pullRequestConnection());
}

export function connectPullRequestAccount(): Promise<t.TPullRequestConnectStart> {
  return request.get(endpoints.pullRequestConnect());
}

export function disconnectPullRequestAccount(): Promise<void> {
  return request.delete(endpoints.pullRequestDisconnect());
}

export function getPrompt(id: string): Promise<{ prompt: t.TPrompt }> {
  return request.get(endpoints.getPrompt(id));
}

export function getPrompts(filter: t.TPromptsWithFilterRequest): Promise<t.TPrompt[]> {
  return request.get(endpoints.getPromptsWithFilters(filter));
}

export function getAllPromptGroups(): Promise<q.AllPromptGroupsResponse> {
  return request.get(endpoints.getAllPromptGroups());
}

export function getPromptGroups(
  filter: t.TPromptGroupsWithFilterRequest,
): Promise<t.PromptGroupListResponse> {
  return request.get(endpoints.getPromptGroupsWithFilters(filter));
}

export function getPromptGroup(id: string): Promise<t.TPromptGroup> {
  return request.get(endpoints.getPromptGroup(id));
}

export function createPrompt(payload: t.TCreatePrompt): Promise<t.TCreatePromptResponse> {
  return request.post(endpoints.postPrompt(), payload);
}

export function addPromptToGroup(
  groupId: string,
  payload: t.TCreatePrompt,
): Promise<t.TCreatePromptResponse> {
  return request.post(endpoints.addPromptToGroup(groupId), payload);
}

export function updatePromptGroup(
  variables: t.TUpdatePromptGroupVariables,
): Promise<t.TUpdatePromptGroupResponse> {
  return request.patch(endpoints.updatePromptGroup(variables.id), variables.payload);
}

export function recordPromptGroupUsage(groupId: string): Promise<{ numberOfGenerations: number }> {
  return request.post(endpoints.recordPromptGroupUsage(groupId));
}

export function deletePrompt(payload: t.TDeletePromptVariables): Promise<t.TDeletePromptResponse> {
  return request.delete(endpoints.deletePrompt(payload));
}

export function makePromptProduction(id: string): Promise<t.TMakePromptProductionResponse> {
  return request.patch(endpoints.updatePromptTag(id));
}

export function updatePromptLabels(
  variables: t.TUpdatePromptLabelsRequest,
): Promise<t.TUpdatePromptLabelsResponse> {
  return request.patch(endpoints.updatePromptLabels(variables.id), variables.payload);
}

export function deletePromptGroup(id: string): Promise<t.TDeletePromptGroupResponse> {
  return request.delete(endpoints.deletePromptGroup(id));
}

export function getCategories(): Promise<t.TGetCategoriesResponse> {
  return request.get(endpoints.getCategories());
}

export function getRandomPrompts(
  variables: t.TGetRandomPromptsRequest,
): Promise<t.TGetRandomPromptsResponse> {
  return request.get(endpoints.getRandomPrompts(variables.limit, variables.skip));
}

/* Skills */

export function listSkills(params?: sk.TSkillListRequest): Promise<sk.TSkillListResponse> {
  return request.get(endpoints.listSkillsWithFilters(params ?? {}));
}

export function getSchedules(): Promise<sch.TSchedulesResponse> {
  return request.get(endpoints.schedules());
}

export async function enqueueAgentQueuedTurn(
  payload: qt.TEnqueueAgentQueuedTurnRequest,
): Promise<qt.TEnqueueAgentQueuedTurnResponse> {
  if (payload.codeApprovalMode == null) {
    return request.post(endpoints.agentQueuedTurns(), payload);
  }
  const unsupported = () =>
    Object.assign(new Error('Queued approval snapshots require protocol v2'), {
      response: {
        status: 409,
        data: { code: 'QUEUED_TURN_PROTOCOL_REQUIRED' },
      },
    });
  try {
    // The versioned URL is the capability gate. Do not preflight with a list:
    // retries must reach receipt lookup even when mutable access has changed.
    return await request.post(endpoints.agentQueuedTurns(2), payload);
  } catch (error) {
    const response = (error as { response?: { status?: number; data?: { code?: unknown } } })
      ?.response;
    const status = response?.status;
    // Structured origin responses (notably priority fallback) are authoritative.
    if ((status === 404 || status === 501) && typeof response?.data?.code !== 'string') {
      throw unsupported();
    }
    throw error;
  }
}

export function listAgentQueuedTurns(
  conversationId: string,
  clientRequestIds?: string[],
): Promise<qt.TListAgentQueuedTurnsResponse> {
  return request.get(endpoints.agentQueuedTurnsByConversation(conversationId, clientRequestIds));
}

export function cancelAgentQueuedTurn(
  queuedTurnId: string,
): Promise<qt.TCancelAgentQueuedTurnResponse> {
  return request.delete(endpoints.agentQueuedTurn(queuedTurnId));
}

export function getSchedule(id: string): Promise<sch.TSchedule> {
  return request.get(endpoints.schedule(id));
}

export function createSchedule(payload: sch.TCreateSchedule): Promise<sch.TSchedule> {
  return request.post(endpoints.schedules(), payload);
}

export function updateSchedule(id: string, payload: sch.TUpdateSchedule): Promise<sch.TSchedule> {
  return request.patch(endpoints.schedule(id), payload);
}

export function deleteSchedule(id: string): Promise<{ id: string }> {
  return request.delete(endpoints.schedule(id));
}

export function runScheduleNow(id: string): Promise<sch.TScheduleRunNowResponse> {
  return request.post(endpoints.runSchedule(id), {});
}

export function getSkill(id: string): Promise<sk.TSkill> {
  return request.get(endpoints.getSkill(id));
}

export function createSkill(payload: sk.TCreateSkill): Promise<sk.TSkill> {
  return request.post(endpoints.skills(), payload);
}

export function updateSkill(variables: sk.TUpdateSkillVariables): Promise<sk.TUpdateSkillResponse> {
  return request.patch(endpoints.getSkill(variables.id), {
    expectedVersion: variables.expectedVersion,
    ...variables.payload,
  });
}

export function deleteSkill(id: string): Promise<sk.TDeleteSkillResponse> {
  return request.delete(endpoints.getSkill(id));
}

export function listSkillFiles(skillId: string): Promise<sk.TListSkillFilesResponse> {
  return request.get(endpoints.skillFiles(skillId));
}

export function uploadSkillFile(skillId: string, formData: FormData): Promise<sk.TSkillFile> {
  const relativePath = formData.get('relativePath');
  // Conditional edits use a new route: older servers must reject the request,
  // not silently ignore expectedFileId and perform an unconditional replacement.
  if (formData.has('expectedFileId') && typeof relativePath === 'string') {
    return request.postMultiPart(endpoints.skillFile(skillId, relativePath), formData);
  }
  return request.postMultiPart(endpoints.skillFiles(skillId), formData);
}

/**
 * Import a skill from a .md, .zip, or .skill file. The backend extracts the
 * archive, creates the skill from SKILL.md, and persists all additional files.
 * Single HTTP request — no client-side zip processing needed.
 */
export function importSkill(formData: FormData): Promise<sk.TSkill> {
  return request.postMultiPart(endpoints.importSkill(), formData);
}

export function getSkillFileContent(
  skillId: string,
  relativePath: string,
): Promise<sk.TSkillFileContentResponse> {
  return request.get(endpoints.skillFile(skillId, relativePath));
}

export function deleteSkillFile(
  skillId: string,
  relativePath: string,
): Promise<sk.TDeleteSkillFileResponse> {
  return request.delete(endpoints.skillFile(skillId, relativePath));
}

/* -------------------------------------------------------------------------- */
/* Skill Tree (nodes) — phase 2 backend                                       */
/* -------------------------------------------------------------------------- */
/* These were introduced by the original UI PR and are shipped as stubs in    */
/* phase 1 so the tree UI compiles. Each resolves with empty/no-op data until */
/* the backend persists a folder hierarchy. The call surface matches what the */
/* tree hooks expect so wiring real endpoints later is a one-line swap.       */

export const getSkillTree = (_skillId: string): Promise<t.TSkillTreeResponse> => {
  return Promise.resolve({ nodes: [] });
};

export const createSkillNode = (
  skillId: string,
  data: FormData | t.TCreateSkillNodeRequest,
): Promise<t.TSkillNode> => {
  const name = data instanceof FormData ? (data.get('name') as string) || 'untitled' : data.name;
  const type = data instanceof FormData ? 'file' : data.type;
  const now = new Date().toISOString();
  return Promise.resolve({
    _id: `pending-${now}`,
    skillId,
    parentId: null,
    type,
    name,
    order: 0,
    author: '',
    createdAt: now,
    updatedAt: now,
  });
};

export const updateSkillNode = (variables: {
  skillId: string;
  nodeId: string;
  data: t.TUpdateSkillNodeRequest;
}): Promise<t.TSkillNode> => {
  const now = new Date().toISOString();
  return Promise.resolve({
    _id: variables.nodeId,
    skillId: variables.skillId,
    parentId: variables.data.parentId ?? null,
    type: 'file',
    name: variables.data.name ?? '',
    order: variables.data.order ?? 0,
    author: '',
    createdAt: now,
    updatedAt: now,
  });
};

export const deleteSkillNode = (_variables: { skillId: string; nodeId: string }): Promise<void> => {
  return Promise.resolve();
};

export const getSkillNodeContent = (_variables: {
  skillId: string;
  nodeId: string;
}): Promise<{ content: string; mimeType: string }> => {
  return Promise.resolve({ content: '', mimeType: 'text/plain' });
};

export const updateSkillNodeContent = (variables: {
  skillId: string;
  nodeId: string;
  content: string;
}): Promise<t.TSkillNode> => {
  const now = new Date().toISOString();
  return Promise.resolve({
    _id: variables.nodeId,
    skillId: variables.skillId,
    parentId: null,
    type: 'file',
    name: '',
    order: 0,
    author: '',
    createdAt: now,
    updatedAt: now,
  });
};

export function getGitHubSkillSyncStatus(): Promise<sk.TGitHubSkillSyncStatusResponse> {
  return request.get(endpoints.adminSkillsSyncStatus());
}

export function runGitHubSkillSync(): Promise<sk.TGitHubSkillSyncManualRunResponse> {
  return request.post(endpoints.adminSkillsSyncRun());
}

export function setGitHubSkillSyncCredential(variables: {
  credentialKey: string;
  token: string;
}): Promise<sk.TGitHubSkillSyncCredentialSummary> {
  return request.put(endpoints.adminSkillsSyncCredential(variables.credentialKey), {
    token: variables.token,
  } satisfies sk.TGitHubSkillSyncCredentialUpdateRequest);
}

export function deleteGitHubSkillSyncCredential(
  credentialKey: string,
): Promise<{ credentialKey: string; deleted: boolean }> {
  return request.delete(endpoints.adminSkillsSyncCredential(credentialKey));
}

/* Roles */
export function listRoles(): Promise<q.ListRolesResponse> {
  return request.get(`${endpoints.adminRoles()}?limit=200`);
}

export function getAdminRoleById(roleId: string): Promise<{ role: q.AdminRole }> {
  return request.get(endpoints.adminRoleById(roleId));
}

export function updateAdminRoleById(
  roleId: string,
  input: { name?: string; description?: string },
): Promise<{ role: q.AdminRole }> {
  return request.patch(endpoints.updateAdminRoleById(roleId), input);
}

export function updateAdminRolePermissionsById(
  roleId: string,
  permissions: Record<string, Record<string, boolean>>,
): Promise<{ role: q.AdminRole }> {
  return request.patch(endpoints.updateAdminRolePermissionsById(roleId), {
    permissions,
  });
}

export function getAdminRoleMembersById(
  roleId: string,
  limit = 100,
  offset = 0,
): Promise<q.AdminRoleMembersResponse> {
  return request.get(endpoints.adminRoleMembersById(roleId, limit, offset));
}

export function addAdminRoleMemberById(
  roleId: string,
  userId: string,
): Promise<{ success: boolean }> {
  return request.post(endpoints.addAdminRoleMemberById(roleId), { userId });
}

export function removeAdminRoleMemberById(
  roleId: string,
  userId: string,
): Promise<{ success: boolean }> {
  return request.delete(endpoints.removeAdminRoleMemberById(roleId, userId));
}

export function searchAdminUsers(query: string, limit = 20): Promise<q.AdminUserSearchResponse> {
  return request.get(endpoints.adminUserSearch(query, limit));
}

export function listAdminCompanyMailboxes(): Promise<{
  mailboxes: CompanyMailboxSummary[];
}> {
  return request.get(endpoints.adminCompanyMailboxes());
}

export function createAdminCompanyMailbox(
  input: CompanyMailboxInput,
): Promise<{ mailbox: CompanyMailboxSummary }> {
  return request.post(endpoints.adminCompanyMailboxes(), input);
}

export function updateAdminCompanyMailbox(
  id: string,
  input: CompanyMailboxUpdate,
): Promise<{ mailbox: CompanyMailboxSummary }> {
  return request.patch(endpoints.adminCompanyMailbox(id), input);
}

export function listAdminGroups(limit = 100, offset = 0): Promise<AdminGroupPage> {
  return request.get(endpoints.adminCompanyMailboxGroups(limit, offset));
}

export function listAdminGroupMembers(
  id: string,
  limit = 100,
  offset = 0,
): Promise<AdminGroupMemberPage> {
  return request.get(endpoints.adminCompanyMailboxGroupMembers(id, limit, offset));
}

export function getRole(roleName: string): Promise<r.TRole> {
  return request.get(endpoints.getRole(roleName), bootstrapReadOptions);
}

export async function updateFilexRolePermissions(
  variables: m.UpdateFilexRolePermissionsVars,
): Promise<{ role: r.TRole }> {
  if (!variables.roleId) {
    throw new Error('A role must be selected before saving permissions');
  }
  return request.patch(endpoints.updateAdminRolePermissionsById(variables.roleId), {
    permissions: { [variables.permissionType]: variables.updates },
  });
}

export function updatePromptPermissions(
  variables: m.UpdatePromptPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updatePromptPermissions(variables.roleName), variables.updates);
}

export function updateAgentPermissions(
  variables: m.UpdateAgentPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateAgentPermissions(variables.roleName), variables.updates);
}

export function updateMemoryPermissions(
  variables: m.UpdateMemoryPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateMemoryPermissions(variables.roleName), variables.updates);
}

export function updatePeoplePickerPermissions(
  variables: m.UpdatePeoplePickerPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(
    endpoints.updatePeoplePickerPermissions(variables.roleName),
    variables.updates,
  );
}

export function updateMCPServersPermissions(
  variables: m.UpdateMCPServersPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateMCPServersPermissions(variables.roleName), variables.updates);
}

export function updateRemoteAgentsPermissions(
  variables: m.UpdateRemoteAgentsPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(
    endpoints.updateRemoteAgentsPermissions(variables.roleName),
    variables.updates,
  );
}

export function updateMarketplacePermissions(
  variables: m.UpdateMarketplacePermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateMarketplacePermissions(variables.roleName), variables.updates);
}

export function updateSkillPermissions(
  variables: m.UpdateSkillPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateSkillPermissions(variables.roleName), variables.updates);
}

/* Tags */
export function getConversationTags(): Promise<t.TConversationTagsResponse> {
  return request.get(endpoints.conversationTags());
}

export function createConversationTag(
  payload: t.TConversationTagRequest,
): Promise<t.TConversationTagResponse> {
  return request.post(endpoints.conversationTags(), payload);
}

export function updateConversationTag(
  tag: string,
  payload: t.TConversationTagRequest,
): Promise<t.TConversationTagResponse> {
  return request.put(endpoints.conversationTags(tag), payload);
}
export function deleteConversationTag(tag: string): Promise<t.TConversationTagResponse> {
  return request.delete(endpoints.conversationTags(tag));
}

export function addTagToConversation(
  conversationId: string,
  payload: t.TTagConversationRequest,
): Promise<t.TTagConversationResponse> {
  return request.put(endpoints.addTagToConversation(conversationId), payload);
}
export function healthCheck(): Promise<string> {
  return request.get(endpoints.health());
}

export function getUserTerms(): Promise<t.TUserTermsResponse> {
  return request.get(endpoints.userTerms());
}

export function acceptTerms(): Promise<t.TAcceptTermsResponse> {
  return request.post(endpoints.acceptUserTerms());
}

export function getBanner(): Promise<t.TBannerResponse> {
  return request.get(endpoints.banner());
}

export function updateFeedback(
  conversationId: string,
  messageId: string,
  payload: t.TUpdateFeedbackRequest,
): Promise<t.TUpdateFeedbackResponse> {
  return request.put(endpoints.feedback(conversationId, messageId), payload);
}

// 2FA
export function enableTwoFactor(payload?: t.TEnable2FARequest): Promise<t.TEnable2FAResponse> {
  return request.post(endpoints.enableTwoFactor(), payload);
}

export function enableTwoFactorSetup(
  payload: t.TEnable2FASetupRequest,
): Promise<t.TEnable2FAResponse> {
  return request.post(endpoints.enableTwoFactorSetup(), payload);
}

export function confirmTwoFactorSetup(
  payload: t.TConfirm2FASetupRequest,
): Promise<t.TConfirm2FASetupResponse> {
  return request.post(endpoints.confirmTwoFactorSetup(), payload);
}

export function acknowledgeTwoFactorSetup(
  payload: t.TAcknowledge2FASetupRequest,
): Promise<t.TAcknowledge2FASetupResponse> {
  return request.post(endpoints.acknowledgeTwoFactorSetup(), payload);
}

export function finalizeTwoFactorSetup(
  payload: t.TFinalize2FASetupRequest,
): Promise<t.TFinalize2FASetupResponse> {
  return request.post(endpoints.finalizeTwoFactorSetup(), payload);
}

export function verifyTwoFactor(payload: t.TVerify2FARequest): Promise<t.TVerify2FAResponse> {
  return request.post(endpoints.verifyTwoFactor(), payload);
}

export function confirmTwoFactor(payload: t.TVerify2FARequest): Promise<t.TVerify2FAResponse> {
  return request.post(endpoints.confirmTwoFactor(), payload);
}

export function disableTwoFactor(payload?: t.TDisable2FARequest): Promise<t.TDisable2FAResponse> {
  return request.post(endpoints.disableTwoFactor(), payload);
}

export function regenerateBackupCodes(
  payload?: t.TRegenerateBackupCodesRequest,
): Promise<t.TRegenerateBackupCodesResponse> {
  return request.post(endpoints.regenerateBackupCodes(), payload);
}

export function verifyTwoFactorTemp(
  payload: t.TVerify2FATempRequest,
): Promise<t.TVerify2FATempResponse> {
  return request.post(endpoints.verifyTwoFactorTemp(), payload);
}

// Passkeys (WebAuthn)
export function getPasskeys(): Promise<t.TPasskeysResponse> {
  return request.get(endpoints.passkeys());
}

export function getPasskeyRegistrationOptions(
  payload: t.TPasskeyRegistrationOptionsRequest,
): Promise<t.TPasskeyCreationOptions> {
  return request.post(endpoints.passkeyRegistrationOptions(), payload);
}

export function verifyPasskeyRegistration(
  payload: t.TVerifyPasskeyRegistrationRequest,
): Promise<t.TPasskeyResponse> {
  return request.post(endpoints.passkeyRegistrationVerify(), payload);
}

export function getPasskeyLoginOptions(): Promise<t.TPasskeyAuthenticationOptionsResponse> {
  return request.post(endpoints.passkeyLoginOptions(), {});
}

export function verifyPasskeyLogin(
  payload: t.TVerifyPasskeyLoginRequest,
): Promise<t.TLoginResponse> {
  return request.post(endpoints.passkeyLoginVerify(), payload);
}

export function renamePasskey({
  passkeyId,
  name,
}: t.TRenamePasskeyRequest): Promise<t.TPasskeyResponse> {
  return request.patch(endpoints.passkey(passkeyId), { name });
}

export function deletePasskey({
  passkeyId,
  password,
}: t.TDeletePasskeyRequest): Promise<{ message: string }> {
  return request.deleteWithOptions(endpoints.passkey(passkeyId), {
    data: { password },
  });
}

/* Memories */
export const getMemories = (): Promise<q.MemoriesResponse> => {
  return request.get(endpoints.memories());
};

export const deleteMemory = (key: string, agentId?: string): Promise<q.DeleteMemoryResponse> => {
  return request.delete(endpoints.memory(key, agentId));
};

export const deleteMemoryById = (id: string, agentId?: string): Promise<q.DeleteMemoryResponse> => {
  return request.delete(endpoints.memoryById(id, agentId));
};

export const updateMemory = (
  key: string,
  value: string,
  originalKey?: string,
  agentId?: string,
): Promise<q.UpdateMemoryResponse> => {
  return request.patch(endpoints.memory(originalKey || key, agentId), {
    key,
    value,
  });
};

export const updateMemoryById = (
  id: string,
  value: string,
  key?: string,
  agentId?: string,
): Promise<q.UpdateMemoryResponse> => {
  return request.patch(endpoints.memoryById(id, agentId), {
    value,
    ...(key ? { key } : {}),
  });
};

export const updateMemoryPreferences = (preferences: {
  memories: boolean;
}): Promise<{ updated: boolean; preferences: { memories: boolean } }> => {
  return request.patch(endpoints.memoryPreferences(), preferences);
};

export const createMemory = (data: {
  key: string;
  value: string;
  agentId?: string;
}): Promise<{ created: boolean; memory: q.TUserMemory }> => {
  return request.post(endpoints.memories(), data);
};

export function searchPrincipals(
  params: q.PrincipalSearchParams,
): Promise<q.PrincipalSearchResponse> {
  return request.get(endpoints.searchPrincipals(params));
}

export function getAccessRoles(
  resourceType: permissions.ResourceType,
): Promise<q.AccessRolesResponse> {
  return request.get(endpoints.getAccessRoles(resourceType));
}

export function getResourcePermissions(
  resourceType: permissions.ResourceType,
  resourceId: string,
): Promise<permissions.TGetResourcePermissionsResponse> {
  return request.get(endpoints.getResourcePermissions(resourceType, resourceId));
}

export function updateResourcePermissions(
  resourceType: permissions.ResourceType,
  resourceId: string,
  data: permissions.TUpdateResourcePermissionsRequest,
): Promise<permissions.TUpdateResourcePermissionsResponse> {
  return request.put(endpoints.updateResourcePermissions(resourceType, resourceId), data);
}

export function getEffectivePermissions(
  resourceType: permissions.ResourceType,
  resourceId: string,
): Promise<permissions.TEffectivePermissionsResponse> {
  return request.get(endpoints.getEffectivePermissions(resourceType, resourceId));
}

export function getAllEffectivePermissions(
  resourceType: permissions.ResourceType,
): Promise<permissions.TAllEffectivePermissionsResponse> {
  return request.get(endpoints.getAllEffectivePermissions(resourceType));
}

// SharePoint Graph API Token
export function getGraphApiToken(params: q.GraphTokenParams): Promise<q.GraphTokenResponse> {
  return request.get(endpoints.graphToken(params.scopes));
}

/* Active Jobs */
export interface ActiveJobsResponse {
  activeJobIds: string[];
}

export const getActiveJobs = (): Promise<ActiveJobsResponse> => {
  return request.get(endpoints.activeJobs());
};

export const getTodos = async (cursor?: string): Promise<TodoPage> =>
  todoPageSchema.parse(
    await request.get(
      `${endpoints.todos()}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
  );
export const getCalendarEvents = async (
  from: string,
  to: string,
  cursor?: { start: string; id: string },
): Promise<CalendarPage> => {
  const query = new URLSearchParams({ from, to });
  if (cursor) {
    query.set('cursorStart', cursor.start);
    query.set('cursorId', cursor.id);
  }
  return calendarPageSchema.parse(await request.get(`${endpoints.calendar()}?${query}`));
};
export const createCalendarEvent = async (
  input: CalendarInput,
  requestId: string,
): Promise<CalendarEventRecord> =>
  calendarEventSchema.parse(
    await request.post(endpoints.calendar(), {
      requestId: z.string().uuid().parse(requestId),
      event: calendarInputSchema.parse(input),
    }),
  );
export const updateCalendarEvent = async (
  id: string,
  revision: number,
  event: CalendarInput,
): Promise<CalendarEventRecord> => {
  if (!z.string().uuid().safeParse(id).success || !Number.isSafeInteger(revision) || revision < 0)
    throw new Error('INVALID_CALENDAR_EVENT');
  const response = await request.patch(`${endpoints.calendar()}/${encodeURIComponent(id)}`, {
    revision,
    event: calendarInputSchema.parse(event),
  });
  const result = z
    .object({ status: z.literal('updated'), record: calendarEventSchema })
    .strict()
    .parse(response).record;
  if (result.id !== id) throw new Error('CALENDAR_RESPONSE_MISMATCH');
  return result;
};
export const removeCalendarEvent = async (id: string, revision: number): Promise<void> => {
  if (!z.string().uuid().safeParse(id).success || !Number.isSafeInteger(revision) || revision < 0)
    throw new Error('INVALID_CALENDAR_EVENT');
  z.object({ status: z.literal('deleted') })
    .strict()
    .parse(
      await request.deleteWithOptions(`${endpoints.calendar()}/${encodeURIComponent(id)}`, {
        data: { revision },
      }),
    );
};
export const getNotebook = async (
  kind: 'note' | 'daily_log',
  q: string,
  cursor?: string,
  signal?: AbortSignal,
  filters?: NotebookFilters,
): Promise<NotebookPage> => {
  const params = new URLSearchParams({ kind, q });
  if (cursor) params.set('cursor', cursor);
  if (filters?.state) params.set('state', filters.state);
  if (filters?.categoryPath) params.set('categoryPath', JSON.stringify(filters.categoryPath));
  const page = notebookPageSchema.parse(
    await request.get(`${endpoints.notebook()}?${params}`, { signal }),
  );
  for (const item of page.items) {
    if (item.kind !== 'daily_log') continue;
    const provenance = notebookDailyProvenanceSchema.parse(JSON.parse(item.source.reference));
    await verifyDailyLogContentHash(item.content, provenance.contentSha256);
  }
  return page;
};
export const getNotebookCategories = async (signal?: AbortSignal): Promise<NotebookCategories> =>
  notebookCategoriesSchema.parse(
    await request.get(`${endpoints.notebook()}/categories`, { signal }),
  );
export const deleteNotebook = async (id: string, revision: number): Promise<{ id: string }> => {
  if (!id.trim()) throw new Error('INVALID_NOTE_ID');
  const input = notebookDeleteSchema.parse({ revision });
  const result = await request.deleteWithOptions<{ id: string }>(
    `${endpoints.notebook()}/${encodeURIComponent(id)}`,
    { data: input },
  );
  if (!result || result.id !== id) throw new Error('NOTE_DELETE_RESPONSE_MISMATCH');
  return result;
};
export const createNotebook = async (input: NotebookInput): Promise<NotebookItem> =>
  notebookItemResponseSchema.parse(
    await request.post(endpoints.notebook(), notebookInputSchema.parse(input)),
  );
export const updateNotebook = async (id: string, input: NotebookEdit): Promise<NotebookItem> => {
  if (!id.trim()) throw new Error('INVALID_NOTE_ID');
  const result = notebookItemResponseSchema.parse(
    await request.patch(
      `${endpoints.notebook()}/${encodeURIComponent(id)}`,
      notebookEditSchema.parse(input),
    ),
  );
  if (result.id !== id) throw new Error('NOTE_UPDATE_RESPONSE_MISMATCH');
  return result;
};
export const generateNotebookDaily = async (
  input: NotebookDailyInput,
): Promise<NotebookDailyResult> => {
  const values = notebookDailyInputSchema.parse(input);
  const timezone = new Intl.DateTimeFormat('en', {
    timeZone: values.timezone,
  }).resolvedOptions().timeZone;
  const result = notebookDailyResultSchema.parse(
    await request.post(`${endpoints.notebook()}/daily`, values),
  );
  if (result.status !== 'empty') {
    await verifyDailyLogContentHash(result.item.content, result.provenance.contentSha256);
  }
  const recorded = result.status === 'empty' ? result : result.provenance;
  if (recorded.day !== values.day || recorded.timezone !== timezone)
    throw new Error('DAILY_LOG_RESPONSE_MISMATCH');
  return result;
};
export const createTodo = async (input: TodoInput): Promise<TodoItem> =>
  todoItemResponseSchema.parse(await request.post(endpoints.todos(), todoInputSchema.parse(input)));
export const updateTodo = async (id: string, input: TodoEdit): Promise<TodoItem> => {
  if (!id.trim()) throw new Error('INVALID_TODO_ID');
  const result = todoItemResponseSchema.parse(
    await request.patch(
      `${endpoints.todos()}/${encodeURIComponent(id)}`,
      todoEditSchema.parse(input),
    ),
  );
  if (result.id !== id) throw new Error('TODO_UPDATE_RESPONSE_MISMATCH');
  return result;
};
export function getScheduleMCPConsent(id: string): Promise<ScheduleMCPConsentView> {
  return request.get(endpoints.scheduleMCPConsent(id));
}
export function confirmScheduleMCPConsent(
  id: string,
  payload: ConfirmScheduleMCPConsent,
): Promise<ScheduleMCPConsentView> {
  return request.post(endpoints.scheduleMCPConsent(id), payload);
}
export function revokeScheduleMCPConsent(id: string, expectedRevision: string): Promise<void> {
  return request.deleteWithOptions(endpoints.scheduleMCPConsent(id), {
    data: { expectedRevision },
  });
}

export function listFilexFiles(
  projectId: string,
  path = '',
  resourceId?: string,
): Promise<FilexFilesPage> {
  return request.get(endpoints.filexEntries(projectId, path, resourceId));
}
export function searchFilexFiles(
  projectId: string,
  query: string,
  path: string,
  resourceId: string,
): Promise<FilexSearchPage> {
  return request.get(endpoints.filexSearch(projectId, query, path, resourceId));
}
export function getFilexNativeSession(projectId: string): Promise<FilexNativeSession> {
  return request.get(endpoints.filexNativeSession(projectId));
}
export function getFilexUploadCapability(
  projectId: string,
  resourceId: string,
  signal?: AbortSignal,
): Promise<FilexUploadCapability> {
  return request.get(endpoints.filexUploadCapability(projectId, resourceId), { signal });
}
export function uploadFilexFile(
  projectId: string,
  resourceId: string,
  file: File,
  relativePath: string,
  signal: AbortSignal,
  onlyOffice?: { operationId: string; sessionId: string; currentSessionId: string },
): Promise<FilexUploadReceipt> {
  const form = new FormData();
  form.append('file[]', file);
  const normalizedPath = relativePath.replace(/\\/g, '/');
  const pathSegments = normalizedPath.split('/');
  const name = pathSegments[pathSegments.length - 1] || file.name;
  form.append('name[]', name);
  form.append('relativePath[]', normalizedPath);
  if (onlyOffice) {
    form.append('onlyOfficeOperationId', onlyOffice.operationId);
    form.append('onlyOfficeSessionId', onlyOffice.sessionId);
    form.append('onlyOfficeCurrentSessionId', onlyOffice.currentSessionId);
  }
  return request.postMultiPart(endpoints.filexUpload(projectId, resourceId), form, { signal });
}
export function getFilexFileContent(
  projectId: string,
  path: string,
  resourceId: string,
  signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
  return request.getResponse(endpoints.filexContent(projectId, path, resourceId), {
    signal,
    responseType: 'blob',
    headers: { Accept: '*/*' },
  });
}

export {
  createSocialRoom,
  getSocialIMSession,
  inviteSocialRoomMembers,
  listSocialRooms,
  openSocialAgentHubMessage,
  searchSocialRoomInvitees,
} from './social';
