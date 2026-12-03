import type { AdminBrowserPayloadUsageQuery, AdminUsageQuery } from './adminUsage';
import type { AdminErrorLogQuery } from './adminErrorLogs';
import type { StartupConfigContext } from './config';
import type { AssistantsEndpoint } from './schemas';
import { ResourceType } from './accessPermissions';
import * as q from './types/queries';

let BASE_URL = '';
if (
  typeof process === 'undefined' ||
  (process as typeof process & { browser?: boolean }).browser === true
) {
  // process is only available in node context, or process.browser is true in client-side code
  // This is to ensure that the BASE_URL is set correctly based on the <base>
  // element in the HTML document, if it exists.
  const baseEl = document.querySelector('base');
  BASE_URL = baseEl?.getAttribute('href') || '/';
}

if (BASE_URL && BASE_URL.endsWith('/')) {
  BASE_URL = BASE_URL.slice(0, -1);
}

export const todos = (): string => `${BASE_URL}/api/todos`;
export const calendar = (): string => `${BASE_URL}/api/calendar`;
export const workspace = (): string => `${BASE_URL}/api/workspace`;
export const notebook = (): string => `${BASE_URL}/api/notebook`;
export const actionLog = (): string => `${BASE_URL}/api/auth/leaf/actions`;
export const leafPrivateEmailMailboxes = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/mailboxes`;
export const leafPrivateEmailReviewMode = (mailboxId: string): string =>
  `${leafPrivateEmailMailboxes()}/${encodeURIComponent(mailboxId)}/review-mode`;
export const leafPrivateEmailStatus = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/status`;
export const leafPrivateEmailConnect = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/connect`;
export const leafPrivateEmailSignInTicket = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/session-tickets`;
export const leafPrivateEmailSourceDetail = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/source-detail`;
export const leafPrivateEmailSourceAttachments = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/source-attachments`;
export const leafPrivateEmailDraftPreview = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/drafts/preview`;

export const leafPrivateEmailDraftReview = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/drafts/preview/review`;
export const leafPrivateEmailManualReview = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/drafts/manual/review`;
export const leafPrivateEmailManualSend = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/drafts/manual/send`;
export const leafPrivateEmailManualReceipts = (): string =>
  `${BASE_URL}/api/auth/leaf/email/private/drafts/manual/receipts`;

export const apiBaseUrl = () => BASE_URL;

// Testing this buildQuery function
const buildQuery = (params: Record<string, unknown>): string => {
  const query = Object.entries(params)
    .filter(([, value]) => {
      if (Array.isArray(value)) {
        return value.length > 0;
      }
      return value !== undefined && value !== null && value !== '';
    })
    .map(([key, value]) => {
      if (Array.isArray(value)) {
        return value.map((v) => `${key}=${encodeURIComponent(v)}`).join('&');
      }
      return `${key}=${encodeURIComponent(String(value))}`;
    })
    .join('&');
  return query ? `?${query}` : '';
};

export const health = () => `${BASE_URL}/health`;
export const user = () => `${BASE_URL}/api/user`;
export const userPreferences = () => `${user()}/preferences`;
export const completeLeafWorkspaceSetup = () => `${user()}/leaf-workspace-setup/complete`;
export const onboardingProfile = () => `${user()}/onboarding/profile`;
export const onboardingCompanies = () => `${user()}/onboarding/companies`;
export const onboardingPmsSuggestions = () => `${user()}/onboarding/pms-suggestions`;
export const onboardingCompany = () => `${user()}/onboarding/company`;
export const onboardingComplete = () => `${user()}/onboarding/complete`;
export const onboardingJoinRequests = (companyId: string) => `${apiBaseUrl()}/api/admin/organizations/${encodeURIComponent(companyId)}/join-requests`;
export const onboardingMyRequests = () => `${apiBaseUrl()}/api/admin/organizations/join-requests/mine`;

export const balance = () => `${BASE_URL}/api/balance`;

export const userPlugins = () => `${BASE_URL}/api/user/plugins`;

export const deleteUser = () => `${BASE_URL}/api/user/delete`;
export const codeEnvironments = () => `${BASE_URL}/api/code-environments`;
export const codeEnvironmentPairings = () => `${codeEnvironments()}/pairings`;
export const codeEnvironmentById = (id: string) =>
  `${codeEnvironments()}/${encodeURIComponent(id)}`;
export const codeEnvironmentSettings = (id: string) => `${codeEnvironmentById(id)}/settings`;
export const codeEnvironmentStatus = (id: string) => `${codeEnvironmentById(id)}/status`;
export const codeEnvironmentConversationDecision = (conversationId: string) =>
  `${codeEnvironments()}/conversations/${encodeURIComponent(conversationId)}/decision`;

const messagesRoot = `${BASE_URL}/api/messages`;

export const messages = (params: q.MessagesListParams) => {
  const { conversationId, messageId, ...rest } = params;

  if (conversationId && messageId) {
    return `${messagesRoot}/${conversationId}/${messageId}`;
  }

  if (conversationId) {
    return `${messagesRoot}/${conversationId}`;
  }

  return `${messagesRoot}${buildQuery(rest)}`;
};

/** The list response is always served by the query route, including conversation pages. */
export const messagesList = (params: q.MessagesListParams = {}) =>
  `${messagesRoot}${buildQuery(params)}`;

export const messagesArtifacts = (messageId: string) => `${messagesRoot}/artifact/${messageId}`;

/** One tool-call part of a stored message, in full. */
export const messageToolCallPart = ({
  conversationId,
  messageId,
  partIndex,
  toolCallId,
  stepId,
  agentId,
}: q.ToolCallPartParams) => {
  const path = `${messagesRoot}/${encodeURIComponent(conversationId)}/${encodeURIComponent(messageId)}/parts/${partIndex}`;
  const query = [
    ['toolCallId', toolCallId],
    ['stepId', stepId],
    ['agentId', agentId],
  ]
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return query === '' ? path : `${path}?${query}`;
};

export const messagesBranch = () => `${messagesRoot}/branch`;

const shareRoot = `${BASE_URL}/api/share`;
export const shareMessages = (shareId: string) => `${shareRoot}/${shareId}`;
export const forkSharedMessages = (shareId: string) => `${shareRoot}/${shareId}/fork`;
export const sharedStartupConfig = (shareId: string) => `${shareMessages(shareId)}/config`;
export const getSharedLink = (conversationId: string) => `${shareRoot}/link/${conversationId}`;
export const getSharedLinks = (
  pageSize: number,
  sortBy: 'title' | 'createdAt',
  sortDirection: 'asc' | 'desc',
  search?: string,
  cursor?: string,
) => `${shareRoot}${buildQuery({ pageSize, sortBy, sortDirection, search, cursor })}`;
export const createSharedLink = (conversationId: string) => `${shareRoot}/${conversationId}`;
export const updateSharedLink = (shareId: string) => `${shareRoot}/${shareId}`;
/** Share-scoped file routes: serve snapshotted files via shared-link permission. */
export const sharedFile = (shareId: string, fileId: string) =>
  `${shareRoot}/${shareId}/files/${encodeURIComponent(fileId)}`;
export const sharedFileDownload = (shareId: string, fileId: string) =>
  `${sharedFile(shareId, fileId)}/download`;
export const sharedFilePreview = (shareId: string, fileId: string) =>
  `${sharedFile(shareId, fileId)}/preview`;

const keysEndpoint = `${BASE_URL}/api/keys`;

export const keys = () => keysEndpoint;

export const userKeyQuery = (name: string) => `${keysEndpoint}?name=${name}`;

export const revokeUserKey = (name: string) => `${keysEndpoint}/${name}`;

export const revokeAllUserKeys = () => `${keysEndpoint}?all=true`;

const apiKeysEndpoint = `${BASE_URL}/api/api-keys`;

export const apiKeys = () => apiKeysEndpoint;

export const apiKeyById = (id: string) => `${apiKeysEndpoint}/${id}`;

export const conversationsRoot = `${BASE_URL}/api/convos`;

export const conversations = (params: q.ConversationListParams) => {
  return `${conversationsRoot}${buildQuery(params)}`;
};

export const conversationById = (id: string) => `${conversationsRoot}/${id}`;

export const parentSubagents = (parentConversationId: string) =>
  `${conversationsRoot}/${encodeURIComponent(parentConversationId)}/subagents`;

export const subagentThread = (
  parentConversationId: string,
  threadId: string,
  taskId?: string,
  cursor?: string,
) => {
  const endpoint = `${conversationsRoot}/${encodeURIComponent(parentConversationId)}/subagents/${encodeURIComponent(threadId)}`;
  if (taskId != null) return `${endpoint}?taskId=${encodeURIComponent(taskId)}`;
  return cursor == null ? endpoint : `${endpoint}?cursor=${encodeURIComponent(cursor)}`;
};

export const subagentControl = (parentConversationId: string, threadId: string) =>
  `${conversationsRoot}/${encodeURIComponent(parentConversationId)}/subagents/${encodeURIComponent(threadId)}/control`;

export const backgroundTasks = (conversationId: string) =>
  `${conversationsRoot}/${encodeURIComponent(conversationId)}/background-tasks`;

export const backgroundTasksCancel = (conversationId: string) =>
  `${backgroundTasks(conversationId)}/cancel`;

export const conversationPullRequest = (conversationId: string) =>
  `${conversationsRoot}/${encodeURIComponent(conversationId)}/pull-request`;

export const conversationPullRequests = () => `${conversationsRoot}/pull-requests`;

const pullRequestOAuthRoot = `${BASE_URL}/api/pull-requests/oauth`;

export const pullRequestConnection = () => `${pullRequestOAuthRoot}/status`;

export const pullRequestConnect = () => `${pullRequestOAuthRoot}/connect`;

export const pullRequestDisconnect = () => pullRequestOAuthRoot;

export const genTitle = (conversationId: string) =>
  `${conversationsRoot}/gen_title/${encodeURIComponent(conversationId)}`;

export const updateConversation = () => `${conversationsRoot}/update`;

export const archiveConversation = () => `${conversationsRoot}/archive`;
export const archiveAllConversations = () => `${conversationsRoot}/archive/all`;
export const pinConversation = () => `${conversationsRoot}/pin`;
export const markConversationSeen = () => `${conversationsRoot}/seen`;
export const markConversationUnread = () => `${conversationsRoot}/unread`;

export const deleteConversation = () => `${conversationsRoot}`;

export const deleteAllConversation = () => `${conversationsRoot}/all`;

export const importConversation = () => `${conversationsRoot}/import`;

export const forkConversation = () => `${conversationsRoot}/fork`;

export const duplicateConversation = () => `${conversationsRoot}/duplicate`;

export const projectsRoot = `${BASE_URL}/api/projects`;

export const projects = (params: q.ProjectListParams = {}) => {
  return `${projectsRoot}${buildQuery(params)}`;
};

export const projectById = (id: string) => `${projectsRoot}/${encodeURIComponent(id)}`;

export const projectFiles = (projectId: string) => `${projectById(projectId)}/files`;
export const projectAvailableFiles = (
  projectId: string,
  params: q.ProjectAvailableFilesParams = {},
) => `${projectById(projectId)}/files/available${buildQuery(params)}`;

export const projectFile = (projectId: string, fileId: string) =>
  `${projectFiles(projectId)}/${encodeURIComponent(fileId)}`;

export const projectConversation = (conversationId: string) =>
  `${projectsRoot}/conversations/${encodeURIComponent(conversationId)}`;

export const search = (q: string, cursor?: string | null) =>
  `${BASE_URL}/api/search?q=${q}${cursor ? `&cursor=${cursor}` : ''}`;

export const searchEnabled = () => `${BASE_URL}/api/search/enable`;

export const presets = () => `${BASE_URL}/api/presets`;

export const deletePreset = () => `${BASE_URL}/api/presets/delete`;

export const aiEndpoints = () => `${BASE_URL}/api/endpoints`;

export const tokenConfig = () => `${BASE_URL}/api/endpoints/token-config`;

export const reasoningCapabilities = (endpoint: string) =>
  `${BASE_URL}/api/endpoints/reasoning-capabilities?endpoint=${encodeURIComponent(endpoint)}`;

export const models = () => `${BASE_URL}/api/models`;

export const login = () => `${BASE_URL}/api/auth/login`;
export const leafLogin = () => `${BASE_URL}/api/auth/leaf/login`;
export const leafContext = () => `${BASE_URL}/api/auth/leaf/context`;
export const whatsappCompanySetup = () => `${BASE_URL}/api/auth/leaf/whatsapp/setup`;
export const whatsappFailedSends = (accountId: string, chatId: string, cursor?: string) =>
  `${BASE_URL}/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/failed-sends?chatId=${encodeURIComponent(chatId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
export const whatsappFailedSend = (accountId: string, chatId: string, requestId: string) =>
  `${BASE_URL}/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/failed-sends/${encodeURIComponent(requestId)}?chatId=${encodeURIComponent(chatId)}`;
export const leafRoom = () => `${BASE_URL}/api/auth/leaf/room`;
export const leafMasterConversationResolve = () =>
  `${BASE_URL}/api/auth/leaf/master/conversation/resolve`;
export const leafMasterConversationClaim = () =>
  `${BASE_URL}/api/auth/leaf/master/conversation/claim`;
export const leafSpecialConversationResolve = () =>
  `${BASE_URL}/api/auth/leaf/agents/conversation/resolve`;
export const leafRefresh = () => `${BASE_URL}/api/auth/leaf/sync`;
export const leafDrafts = () => `${BASE_URL}/api/auth/leaf/drafts`;
export const whatsappAvatars = (accountId: string) =>
  `${BASE_URL}/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/avatars`;
export const leafWorkTasks = (
  groupId: string,
  query: string,
  limit: number,
  offset: number,
  status?: string,
) =>
  `${BASE_URL}/api/auth/leaf/work/tasks?groupId=${encodeURIComponent(groupId)}&query=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}${status ? `&status=${encodeURIComponent(status)}` : ''}`;
export const leafWorkTask = (groupId: string, taskId: number) =>
  `${BASE_URL}/api/auth/leaf/work/tasks/${encodeURIComponent(groupId)}/${encodeURIComponent(String(taskId))}`;
export const leafSystemWorkTask = (groupId: string, taskId: number) =>
  `${BASE_URL}/api/auth/leaf/work/system/tasks/${encodeURIComponent(groupId)}/${encodeURIComponent(String(taskId))}`;
export const leafSystemWorkTasks = (
  groupId: string,
  query: string,
  status: string | undefined,
  limit: number,
  offset: number,
  assignment: 'mine' | 'all' = 'mine',
) => {
  const params = new URLSearchParams({
    query,
    limit: String(limit),
    offset: String(offset),
  });
  if (status) params.set('status', status);
  params.set('assignment', assignment);
  return `${BASE_URL}/api/auth/leaf/work/system/tasks/${encodeURIComponent(groupId)}?${params}`;
};
export const leafSystemWorkOrderTasks = (
  groupId: string,
  workOrderId: number,
  limit: number,
  offset: number,
) =>
  `${BASE_URL}/api/auth/leaf/work/system/orders/${encodeURIComponent(groupId)}/${encodeURIComponent(String(workOrderId))}/tasks?limit=${limit}&offset=${offset}`;
export const leafWorkSubtask = (groupId: string, taskId: number, subtaskId: number) =>
  `${leafWorkTask(groupId, taskId)}/subtasks/${encodeURIComponent(String(subtaskId))}`;
export const leafTaskConversations = (groupId: string, taskId: number, limit = 25, offset = 0) =>
  `${BASE_URL}/api/auth/leaf/work/tasks/${encodeURIComponent(groupId)}/${encodeURIComponent(String(taskId))}/conversations?limit=${limit}&offset=${offset}`;
export const leafWorkCapture = () => `${BASE_URL}/api/auth/leaf/work/capture`;
export const leafReceivedHandoffs = (groupId: string, cursor?: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/received?groupId=${encodeURIComponent(groupId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
export const leafCreateHandoff = () => `${BASE_URL}/api/auth/leaf/handoffs`;
export const leafReceivedHandoffDetail = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/received/${encodeURIComponent(id)}`;
export const leafClaimReceivedHandoff = (id: string) => `${leafReceivedHandoffDetail(id)}/claim`;
export const leafSaveReceivedHandoffDraft = (id: string) =>
  `${leafReceivedHandoffDetail(id)}/drafts`;
export const leafCompleteReceivedHandoff = (id: string) =>
  `${leafReceivedHandoffDetail(id)}/complete`;
export const leafSentHandoffs = (groupId: string, cursor?: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent?groupId=${encodeURIComponent(groupId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
export const leafAdministrativeHandoffs = (groupId?: string, cursor?: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/admin${groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''}${cursor ? `${groupId ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : ''}`;
export const leafAdministrativeHandoffAccess = () =>
  `${BASE_URL}/api/auth/leaf/handoffs/admin/access`;
export const leafAdministrativeHandoffDetail = (id: string, groupId: string, workOrderId: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/admin/${encodeURIComponent(id)}?groupId=${encodeURIComponent(groupId)}&workOrderId=${encodeURIComponent(workOrderId)}`;
export const leafCancelSentHandoff = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent/${encodeURIComponent(id)}/cancel`;
export const leafPauseSentHandoff = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent/${encodeURIComponent(id)}/pause`;
export const leafResumeSentHandoff = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent/${encodeURIComponent(id)}/resume`;
export const leafSentHandoffDetail = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent/${encodeURIComponent(id)}`;
export const leafEligibleRecipients = (id: string) => `${leafSentHandoffDetail(id)}/recipients`;
export const leafPrecreateEligibleRecipients = (
  groupId: string,
  workOrderId: string,
  recipientAgentId: string,
) =>
  `${BASE_URL}/api/auth/leaf/handoffs/recipients?groupId=${encodeURIComponent(groupId)}&workOrderId=${encodeURIComponent(workOrderId)}&recipientAgentId=${encodeURIComponent(recipientAgentId)}`;
export const leafReassignSentHandoff = (id: string) => `${leafSentHandoffDetail(id)}/recipient`;
export const leafSentHandoffResult = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent/${encodeURIComponent(id)}/result`;
export const leafReviseSentHandoff = (id: string) =>
  `${BASE_URL}/api/auth/leaf/handoffs/sent/${encodeURIComponent(id)}/instruction`;
export const workOrders = (groupId: string) =>
  `${BASE_URL}/api/auth/leaf/work-orders/${encodeURIComponent(groupId)}`;
export const searchWorkOrders = (
  groupId: string,
  query: string,
  limit: number,
  offset: number,
  snapshotToken?: string,
  assignment: 'mine' | 'all' = 'mine',
  status = '',
  priority = '',
  direction: 'ascending' | 'descending' = 'descending',
) =>
  `${workOrders(groupId)}/search?query=${encodeURIComponent(query)}&assignment=${assignment}&status=${encodeURIComponent(status)}&priority=${encodeURIComponent(priority)}&direction=${direction}&limit=${limit}&offset=${offset}${snapshotToken ? `&snapshotToken=${encodeURIComponent(snapshotToken)}` : ''}`;
export const workOrderDetail = (groupId: string, id: number) =>
  `${workOrders(groupId)}/${encodeURIComponent(String(id))}`;
export const workOrderCategories = (groupId: string) => `${workOrders(groupId)}/categories`;
export const workOrderUsers = (groupId: string) => `${workOrders(groupId)}/users`;
export const workOrderAssignees = (groupId: string, id: number) =>
  `${workOrderDetail(groupId, id)}/assignees`;
export const leafWorkAttempts = (groupId: string, limit?: number) =>
  `${BASE_URL}/api/auth/leaf/work/attempts?groupId=${encodeURIComponent(groupId)}${limit !== undefined ? `&limit=${limit}` : ''}`;
export const leafWorkOrderReferences = (
  groupId: string,
  workOrderId: number,
  offset = 0,
  limit = 25,
) =>
  `${BASE_URL}/api/auth/leaf/work/orders/${encodeURIComponent(groupId)}/${encodeURIComponent(String(workOrderId))}/references?limit=${limit}&offset=${offset}`;
export const leafWorkOrder = (groupId: string, workOrderId: number, offset = 0, limit = 25) =>
  `${BASE_URL}/api/auth/leaf/work/orders/${encodeURIComponent(groupId)}/${encodeURIComponent(String(workOrderId))}?limit=${limit}&offset=${offset}`;
export const leafRelatedWork = (conversationId: string) =>
  `${BASE_URL}/api/auth/leaf/work/conversations/${encodeURIComponent(conversationId)}/related`;
export const leafWorkLinks = (conversationId: string) =>
  `${BASE_URL}/api/auth/leaf/work/conversations/${encodeURIComponent(conversationId)}/links`;
export const leafWorkLink = (conversationId: string, groupId: string, taskId: number) =>
  `${leafWorkLinks(conversationId)}/${encodeURIComponent(groupId)}/${encodeURIComponent(String(taskId))}`;
export const leafConversationRoom = (id: string) =>
  `${BASE_URL}/api/auth/leaf/conversation/${encodeURIComponent(id)}`;

export const logout = () => `${BASE_URL}/api/auth/logout`;

export const register = () => `${BASE_URL}/api/auth/register`;

export const refreshToken = (retry?: boolean) =>
  `${BASE_URL}/api/auth/refresh${retry === true ? '?retry=true' : ''}`;

export const requestPasswordReset = () => `${BASE_URL}/api/auth/requestPasswordReset`;

export const resetPassword = () => `${BASE_URL}/api/auth/resetPassword`;

export const verifyEmail = () => `${BASE_URL}/api/user/verify`;

export const requestEmailChange = () => `${BASE_URL}/api/user/email/change`;

export const confirmEmailChange = () => `${BASE_URL}/api/user/email/verify`;

// Auth page URLs (for client-side navigation and redirects)
export const loginPage = () => `${BASE_URL}/login`;
export const registerPage = () => `${BASE_URL}/register`;

const REDIRECT_PARAM = 'redirect_to';
const LOGIN_PATH_RE = /(?:^|\/)login(?:\/|$)/;

/**
 * Builds a `/login?redirect_to=...` URL from the given or current location.
 * Returns plain `/login` (no param) when already on a login route to prevent recursive nesting.
 */
export function buildLoginRedirectUrl(pathname?: string, search?: string, hash?: string): string {
  const p = pathname ?? window.location.pathname;
  if (LOGIN_PATH_RE.test(p)) {
    return '/login';
  }
  const s = search ?? window.location.search;
  const h = hash ?? window.location.hash;

  const stripped =
    BASE_URL && (p === BASE_URL || p.startsWith(BASE_URL + '/'))
      ? p.slice(BASE_URL.length) || '/'
      : p;
  const currentPath = `${stripped}${s}${h}`;
  if (!currentPath || currentPath === '/') {
    return '/login';
  }
  return `/login?${REDIRECT_PARAM}=${encodeURIComponent(currentPath)}`;
}

export const resendVerificationEmail = () => `${BASE_URL}/api/user/verify/resend`;

export const mcpReinitialize = (serverName: string) =>
  `${BASE_URL}/api/mcp/${serverName}/reinitialize`;
export const mcpConnectionStatus = () => `${BASE_URL}/api/mcp/connection/status`;
export const mcpAuthValues = (serverName: string) => {
  return `${BASE_URL}/api/mcp/${serverName}/auth-values`;
};

export const cancelMCPOAuth = (serverName: string) => {
  return `${BASE_URL}/api/mcp/oauth/cancel/${serverName}`;
};

export const mcpOAuthStatus = (flowId: string) =>
  `${BASE_URL}/api/mcp/oauth/status/${encodeURIComponent(flowId)}`;

export const mcpOAuthBind = (serverName: string) => `${BASE_URL}/api/mcp/${serverName}/oauth/bind`;

export const actionOAuthBind = (actionId: string) =>
  `${BASE_URL}/api/actions/${actionId}/oauth/bind`;

export const config = (context?: StartupConfigContext) =>
  `${BASE_URL}/api/config${buildQuery({ context })}`;

export const prompts = () => `${BASE_URL}/api/prompts`;

export const addPromptToGroup = (groupId: string) =>
  `${BASE_URL}/api/prompts/groups/${groupId}/prompts`;

export const assistants = ({
  path = '',
  options,
  version,
  endpoint,
  isAvatar,
}: {
  path?: string;
  options?: object;
  endpoint?: AssistantsEndpoint;
  version: number | string;
  isAvatar?: boolean;
}) => {
  let url = isAvatar === true ? `${images()}/assistants` : `${BASE_URL}/api/assistants/v${version}`;

  if (path && path !== '') {
    url += `/${path}`;
  }

  if (endpoint) {
    options = {
      ...(options ?? {}),
      endpoint,
    };
  }

  if (options && Object.keys(options).length > 0) {
    const queryParams = new URLSearchParams(options as Record<string, string>).toString();
    url += `?${queryParams}`;
  }

  return url;
};

export const agents = ({ path = '', options }: { path?: string; options?: object }) => {
  let url = `${BASE_URL}/api/agents`;

  if (path && path !== '') {
    url += `/${path}`;
  }

  if (options && Object.keys(options).length > 0) {
    const queryParams = new URLSearchParams(options as Record<string, string>).toString();
    url += `?${queryParams}`;
  }

  return url;
};

export const activeJobs = () => `${BASE_URL}/api/agents/chat/active`;
export const browserViewer = (conversationId?: string) =>
  `${BASE_URL}/api/agents/chat/browser-viewer${
    conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''
  }`;
export const browserRun = (runId?: string) =>
  `${BASE_URL}/api/agents/chat/browser/run${runId ? `/${encodeURIComponent(runId)}` : ''}`;
export const browserRunStatus = (conversationId: string) =>
  `${BASE_URL}/api/agents/chat/browser/run/status/${encodeURIComponent(conversationId)}`;
export const browserPasswords = (conversationId?: string) =>
  `${BASE_URL}/api/agents/chat/browser/passwords${
    conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''
  }`;
export const browserPasswordById = (credentialId: string, conversationId?: string) =>
  `${BASE_URL}/api/agents/chat/browser/passwords/${encodeURIComponent(credentialId)}${
    conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''
  }`;

const agentQueuedTurnsRoot = `${BASE_URL}/api/agents/chat/queued-turns`;
export const agentQueuedTurns = (protocolVersion?: 2) =>
  protocolVersion === 2 ? `${agentQueuedTurnsRoot}/v2` : agentQueuedTurnsRoot;
export const agentQueuedTurnsByConversation = (
  conversationId: string,
  clientRequestIds: string[] = [],
) => {
  const uniqueIds = Array.from(new Set(clientRequestIds)).slice(0, 100);
  const knownIds =
    uniqueIds.length > 0
      ? `&${uniqueIds.map((id) => `clientRequestIds=${encodeURIComponent(id)}`).join('&')}`
      : '';
  return `${agentQueuedTurnsRoot}?conversationId=${encodeURIComponent(conversationId)}${knownIds}`;
};
export const agentQueuedTurn = (queuedTurnId: string) =>
  `${agentQueuedTurnsRoot}/${encodeURIComponent(queuedTurnId)}`;

export const mcp = {
  tools: `${BASE_URL}/api/mcp/tools`,
  servers: `${BASE_URL}/api/mcp/servers`,
};

export const mcpServer = (serverName: string) => `${BASE_URL}/api/mcp/servers/${serverName}`;

export const revertAgentVersion = (agent_id: string) => `${agents({ path: `${agent_id}/revert` })}`;

export const files = () => `${BASE_URL}/api/files`;
export const fileUpload = () => `${BASE_URL}/api/files`;
export const fileDelete = () => `${BASE_URL}/api/files`;
export const fileDownload = (userId: string, fileId: string) =>
  `${BASE_URL}/api/files/download/${userId}/${fileId}`;
/* Deferred-preview lifecycle endpoint. Returns
 * `{ status, text?, textFormat?, previewError? }` so the frontend can
 * poll while background HTML extraction is in flight. See PR #12957. */
export const filePreview = (fileId: string) =>
  `${BASE_URL}/api/files/${encodeURIComponent(fileId)}/preview`;
export const fileConfig = () => `${BASE_URL}/api/files/config`;
/** Owner-scoped usage touch so queued attachments outlive the upload-window TTL. */
export const fileUsage = () => `${BASE_URL}/api/files/usage`;
export const agentFiles = (agentId: string) => `${BASE_URL}/api/files/agent/${agentId}`;

export const images = () => `${files()}/images`;

export const avatar = () => `${images()}/avatar`;

export const speech = () => `${files()}/speech`;

export const speechToText = () => `${speech()}/stt`;

export const textToSpeech = () => `${speech()}/tts`;

export const textToSpeechManual = () => `${textToSpeech()}/manual`;

export const textToSpeechVoices = () => `${textToSpeech()}/voices`;

export const getCustomConfigSpeech = () => `${speech()}/config/get`;

export const getPromptGroup = (_id: string) => `${prompts()}/groups/${_id}`;

export const getPromptGroupsWithFilters = (filter: object) => {
  let url = `${prompts()}/groups`;
  // Filter out undefined/null values
  const cleanedFilter = Object.entries(filter).reduce(
    (acc, [key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        acc[key] = value;
      }
      return acc;
    },
    {} as Record<string, string>,
  );

  if (Object.keys(cleanedFilter).length > 0) {
    const queryParams = new URLSearchParams(cleanedFilter).toString();
    url += `?${queryParams}`;
  }
  return url;
};

export const getPromptsWithFilters = (filter: object) => {
  let url = prompts();
  if (Object.keys(filter).length > 0) {
    const queryParams = new URLSearchParams(filter as Record<string, string>).toString();
    url += `?${queryParams}`;
  }
  return url;
};

export const getPrompt = (_id: string) => `${prompts()}/${_id}`;

export const getRandomPrompts = (limit: number, skip: number) =>
  `${prompts()}/random?limit=${limit}&skip=${skip}`;

export const postPrompt = prompts;

export const updatePromptGroup = getPromptGroup;

export const recordPromptGroupUsage = (groupId: string) => `${prompts()}/groups/${groupId}/use`;

export const updatePromptLabels = (_id: string) => `${getPrompt(_id)}/labels`;

export const updatePromptTag = (_id: string) => `${getPrompt(_id)}/tags/production`;

export const deletePromptGroup = getPromptGroup;

export const deletePrompt = ({ _id, groupId }: { _id: string; groupId: string }) => {
  return `${prompts()}/${_id}?groupId=${groupId}`;
};

export const getCategories = () => `${BASE_URL}/api/categories`;

export const getAllPromptGroups = () => `${prompts()}/all`;

/* Scheduled chats */
export const schedules = () => `${BASE_URL}/api/schedules`;
export const schedule = (id: string) => `${schedules()}/${encodeURIComponent(id)}`;
export const scheduleMCPConsent = (id: string) => `${schedule(id)}/mcp-consent`;
export const runSchedule = (id: string) => `${schedule(id)}/run`;

/* Skills */
export const skills = () => `${BASE_URL}/api/skills`;
export const importSkill = () => `${skills()}/import`;

export const getSkill = (id: string) => `${skills()}/${encodeURIComponent(id)}`;

export const listSkillsWithFilters = (
  filter: Record<string, string | number | undefined | null>,
) => {
  const cleaned = Object.entries(filter).reduce(
    (acc, [key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        acc[key] = String(value);
      }
      return acc;
    },
    {} as Record<string, string>,
  );
  const query =
    Object.keys(cleaned).length > 0 ? `?${new URLSearchParams(cleaned).toString()}` : '';
  return `${skills()}${query}`;
};

export const skillFiles = (id: string) => `${getSkill(id)}/files`;

export const skillFile = (id: string, relativePath: string) =>
  `${skillFiles(id)}/${encodeURIComponent(relativePath)}`;

export const insights = () => `${BASE_URL}/api/insights`;
export const insightsAccess = () => `${insights()}/access`;

/* Conversation traces */
export const conversationTrace = (conversationId: string) =>
  `${BASE_URL}/api/traces/${encodeURIComponent(conversationId)}`;
export const conversationTraceAvailability = (conversationId: string) =>
  `${conversationTrace(conversationId)}/availability`;
export const conversationTraceRecords = (conversationId: string, cursor?: string) =>
  `${conversationTrace(conversationId)}/records${
    cursor ? `?${new URLSearchParams({ cursor }).toString()}` : ''
  }`;
export const conversationTraceRecord = (
  conversationId: string,
  recordId: string,
  messageId: string,
  sourceId?: string,
) =>
  `${conversationTrace(conversationId)}/records/${encodeURIComponent(recordId)}?${new URLSearchParams(
    { message: messageId, ...(sourceId ? { source: sourceId } : {}) },
  ).toString()}`;

export const adminSkillsSync = () => `${BASE_URL}/api/admin/skills/sync`;
export const adminSkillsSyncStatus = () => `${adminSkillsSync()}/status`;
export const adminSkillsSyncRun = () => `${adminSkillsSync()}/run`;
export const adminSkillsSyncCredential = (credentialKey: string) =>
  `${adminSkillsSync()}/credentials/${encodeURIComponent(credentialKey)}`;

/**
 * Skill filesystem tree (phase 2). URL shape mirrors the original UI PR so
 * the tree hooks keep their call surface. `path` is pre-encoded by the
 * caller (e.g. `${nodeId}/content`).
 */
export const skillTree = ({ skillId, path = '' }: { skillId: string; path?: string }) => {
  let url = `${BASE_URL}/api/skills/${encodeURIComponent(skillId)}/tree`;
  if (path) {
    url += `/${path}`;
  }
  return url;
};

/* Skill active states (per-user overrides) */
export const skillStates = () => `${BASE_URL}/api/user/settings/skills/active`;

/* Langfuse connection (admin) */
export const adminLangfuseConnection = () => `${BASE_URL}/api/admin/langfuse/connection`;
export const adminLangfuseConnectionTest = () => `${adminLangfuseConnection()}/test`;
export const adminLangfuseSessionLink = (conversationId: string) =>
  `${adminLangfuseConnection()}/session/${encodeURIComponent(conversationId)}`;

/* Combined Pinned-section display order: favorite and pinned-chat entry keys interleaved. */
export const pinnedOrder = () => `${BASE_URL}/api/user/settings/pinned-order`;
export const agentAppearance = () => `${BASE_URL}/api/user/settings/agent-appearance`;

/* Tool favorites (starred marketplace items) */
export const toolFavorites = () => `${BASE_URL}/api/user/settings/favorites/tools`;
export const toolFavorite = (itemType: string, itemId: string) =>
  `${toolFavorites()}/${itemType}/${encodeURIComponent(itemId)}`;

/* Roles */
export const roles = () => `${BASE_URL}/api/roles`;
export const adminRoles = () => `${BASE_URL}/api/admin/roles`;
export const adminErrorLogs = (query: AdminErrorLogQuery) => {
  const params = new URLSearchParams({
    from: query.from,
    to: query.to,
    limit: String(query.limit),
    offset: String(query.offset),
  });
  if (query.source) params.set('source', query.source);
  return `${BASE_URL}/api/admin/usage/errors?${params.toString()}`;
};
export const adminUsage = (query: AdminUsageQuery) => {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  for (const [key, value] of Object.entries(query)) {
    if (key !== 'from' && key !== 'to' && value != null && value !== '') {
      params.set(key, String(value));
    }
  }
  return `${BASE_URL}/api/admin/usage?${params.toString()}`;
};
export const adminUsageProjects = () => `${BASE_URL}/api/admin/usage/projects`;
export const adminBrowserPayloadUsage = (query: AdminBrowserPayloadUsageQuery) => {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  for (const [key, value] of Object.entries(query)) {
    if (key !== 'from' && key !== 'to' && value != null && value !== '') {
      params.set(key, String(value));
    }
  }
  return `${BASE_URL}/api/admin/usage/browser-payload?${params.toString()}`;
};
export const adminRoleById = (roleId: string) =>
  `${adminRoles()}/by-id/${encodeURIComponent(roleId)}`;
export const updateAdminRoleById = (roleId: string) => adminRoleById(roleId);
export const updateAdminRolePermissionsById = (roleId: string) =>
  `${adminRoleById(roleId)}/permissions`;
export const adminRoleMembersById = (roleId: string, limit: number, offset: number) =>
  `${adminRoleById(roleId)}/members?limit=${limit}&offset=${offset}`;
export const addAdminRoleMemberById = (roleId: string) => `${adminRoleById(roleId)}/members`;
export const removeAdminRoleMemberById = (roleId: string, userId: string) =>
  `${adminRoleById(roleId)}/members/${encodeURIComponent(userId)}`;
export const adminUserSearch = (query: string, limit: number) =>
  `${BASE_URL}/api/admin/users/search?q=${encodeURIComponent(query)}&limit=${limit}`;
export const adminCompanyMailboxes = () => `${BASE_URL}/api/admin/company-mailboxes`;
export const adminCompanyMailbox = (id: string) =>
  `${adminCompanyMailboxes()}/${encodeURIComponent(id)}`;
export const adminCompanyMailboxGroups = (limit: number, offset: number) =>
  `${adminCompanyMailboxes()}/groups?limit=${limit}&offset=${offset}`;
export const adminCompanyMailboxGroupMembers = (id: string, limit: number, offset: number) =>
  `${adminCompanyMailboxes()}/groups/${encodeURIComponent(id)}/members?limit=${limit}&offset=${offset}`;
export const getRole = (roleName: string) => `${roles()}/${encodeURIComponent(roleName)}`;
export const updatePromptPermissions = (roleName: string) => `${getRole(roleName)}/prompts`;
export const updateMemoryPermissions = (roleName: string) => `${getRole(roleName)}/memories`;
export const updateAgentPermissions = (roleName: string) => `${getRole(roleName)}/agents`;
export const updatePeoplePickerPermissions = (roleName: string) =>
  `${getRole(roleName)}/people-picker`;
export const updateMCPServersPermissions = (roleName: string) => `${getRole(roleName)}/mcp-servers`;
export const updateRemoteAgentsPermissions = (roleName: string) =>
  `${getRole(roleName)}/remote-agents`;

export const updateMarketplacePermissions = (roleName: string) =>
  `${getRole(roleName)}/marketplace`;
export const updateSkillPermissions = (roleName: string) => `${getRole(roleName)}/skills`;

/* Conversation Tags */
export const conversationTags = (tag?: string) =>
  `${BASE_URL}/api/tags${tag != null && tag ? `/${encodeURIComponent(tag)}` : ''}`;

export const addTagToConversation = (conversationId: string) =>
  `${conversationTags()}/convo/${conversationId}`;

export const userTerms = () => `${BASE_URL}/api/user/terms`;
export const acceptUserTerms = () => `${BASE_URL}/api/user/terms/accept`;
export const banner = () => `${BASE_URL}/api/banner`;

// Message Feedback
export const feedback = (conversationId: string, messageId: string) =>
  `${BASE_URL}/api/messages/${conversationId}/${messageId}/feedback`;

// Two-Factor Endpoints
export const enableTwoFactor = () => `${BASE_URL}/api/auth/2fa/enable`;
export const enableTwoFactorSetup = () => `${BASE_URL}/api/auth/2fa/setup`;
export const confirmTwoFactorSetup = () => `${BASE_URL}/api/auth/2fa/setup/confirm`;
export const acknowledgeTwoFactorSetup = () => `${BASE_URL}/api/auth/2fa/setup/acknowledge`;
export const finalizeTwoFactorSetup = () => `${BASE_URL}/api/auth/2fa/setup/finalize`;
export const verifyTwoFactor = () => `${BASE_URL}/api/auth/2fa/verify`;
export const confirmTwoFactor = () => `${BASE_URL}/api/auth/2fa/confirm`;
export const disableTwoFactor = () => `${BASE_URL}/api/auth/2fa/disable`;
export const regenerateBackupCodes = () => `${BASE_URL}/api/auth/2fa/backup/regenerate`;
export const verifyTwoFactorTemp = () => `${BASE_URL}/api/auth/2fa/verify-temp`;

// Passkey (WebAuthn) Endpoints
export const passkeys = () => `${BASE_URL}/api/auth/passkey`;
export const passkey = (passkeyId: string) => `${passkeys()}/${encodeURIComponent(passkeyId)}`;
export const passkeyRegistrationOptions = () => `${passkeys()}/register/options`;
export const passkeyRegistrationVerify = () => `${passkeys()}/register/verify`;
export const passkeyLoginOptions = () => `${passkeys()}/login/options`;
export const passkeyLoginVerify = () => `${passkeys()}/login/verify`;

/* Memories */
export const memories = () => `${BASE_URL}/api/memories`;
export const memory = (key: string, agentId?: string) =>
  `${memories()}/${encodeURIComponent(key)}${agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`;
export const memoryById = (id: string, agentId?: string) =>
  `${memories()}/id/${encodeURIComponent(id)}${agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`;
export const memoryPreferences = () => `${memories()}/preferences`;

export const searchPrincipals = (params: q.PrincipalSearchParams) => {
  const { q: query, limit, types } = params;
  let url = `${BASE_URL}/api/permissions/search-principals?q=${encodeURIComponent(query)}`;

  if (limit !== undefined) {
    url += `&limit=${limit}`;
  }

  if (types && types.length > 0) {
    url += `&types=${types.join(',')}`;
  }

  return url;
};

export const getAccessRoles = (resourceType: ResourceType) =>
  `${BASE_URL}/api/permissions/${resourceType}/roles`;

export const getResourcePermissions = (resourceType: ResourceType, resourceId: string) =>
  `${BASE_URL}/api/permissions/${resourceType}/${resourceId}`;

export const updateResourcePermissions = (resourceType: ResourceType, resourceId: string) =>
  `${BASE_URL}/api/permissions/${resourceType}/${resourceId}`;

export const getEffectivePermissions = (resourceType: ResourceType, resourceId: string) =>
  `${BASE_URL}/api/permissions/${resourceType}/${resourceId}/effective`;

export const getAllEffectivePermissions = (resourceType: ResourceType) =>
  `${BASE_URL}/api/permissions/${resourceType}/effective/all`;

// SharePoint Graph API Token
export const graphToken = (scopes: string) =>
  `${BASE_URL}/api/auth/graph-token?scopes=${encodeURIComponent(scopes)}`;

export const resetToolApprovalGrants = (): string => `${BASE_URL}/api/agents/tools/approvals/reset`;

export const filexEntries = (projectId: string, path: string, resourceId?: string) =>
  `${BASE_URL}/api/filex/entries?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}${resourceId ? `&resourceId=${encodeURIComponent(resourceId)}` : ''}`;
export const filexSearch = (projectId: string, query: string, path: string, resourceId: string) =>
  `${BASE_URL}/api/filex/search?projectId=${encodeURIComponent(projectId)}&query=${encodeURIComponent(query)}&path=${encodeURIComponent(path)}&resourceId=${encodeURIComponent(resourceId)}`;
export const filexNativeSession = (projectId: string) =>
  `${BASE_URL}/api/filex/native-session?projectId=${encodeURIComponent(projectId)}`;
export const filexNativeBase = (projectId: string) =>
  `${BASE_URL}/api/filex/native/${encodeURIComponent(projectId)}`;
export const filexUpload = (projectId: string, resourceId: string) =>
  `${BASE_URL}/api/filex/upload?projectId=${encodeURIComponent(projectId)}&resourceId=${encodeURIComponent(resourceId)}`;
export const filexUploadCapability = (projectId: string, resourceId: string) =>
  `${BASE_URL}/api/filex/upload-capability?projectId=${encodeURIComponent(projectId)}&resourceId=${encodeURIComponent(resourceId)}`;
export const filexContent = (projectId: string, path: string, resourceId: string) =>
  `${BASE_URL}/api/filex/content?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}&resourceId=${encodeURIComponent(resourceId)}`;
