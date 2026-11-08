export type LeafRefreshReason =
  | 'open'
  | 'foreground'
  | 'daily'
  | 'manual'
  | 'reconnect'
  | 'high-risk';
export interface LeafReceivedHandoffsPage {
  records: Array<{
    id: string;
    revision: number;
    groupId: string;
    workOrderId: string;
    status: string;
    updatedAt: string;
  }>;
  nextCursor?: string;
}
export type LeafSentHandoffsPage = LeafReceivedHandoffsPage;
/** Tenant administrator discovery only; full content requires the audited exact-read route. */
export interface LeafAdministrativeHandoffsPage {
  records: Array<{
    id: string;
    revision: number;
    senderUserId: string;
    recipientUserId: string;
    groupId: string;
    workOrderId: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }>;
  nextCursor?: string;
}
export interface LeafAdministrativeHandoffDetail {
  id: string;
  revision: number;
  senderUserId: string;
  recipientUserId: string;
  senderAgentId: string;
  recipientAgentId: string;
  groupId: string;
  workOrderId: string;
  instruction: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  waitingReason?: 'data' | 'approval' | 'external_receipt';
}
export interface LeafSentHandoffDetail {
  id: string;
  revision: number;
  senderUserId: string;
  /** Present on servers that can confirm the current assignee after an uncertain write. */
  recipientUserId?: string;
  groupId: string;
  workOrderId: string;
  status: string;
  instruction: string;
  waitingReason?: 'data' | 'approval' | 'external_receipt';
}
export interface LeafEligibleRecipients {
  groupId: string;
  workOrderId: string;
  recipientAgentId: string;
  completeness: 'source_limited';
  limit: 200;
  recipients: Array<{ userId: string; leafUserId: string; name: string }>;
}
export interface LeafCreateHandoffInput {
  id: string;
  groupId: string;
  workOrderId: string;
  senderAgentId: string;
  recipientAgentId: string;
  recipientUserId: string;
  instruction: string;
}
export interface LeafCreatedHandoff extends LeafCreateHandoffInput {
  senderUserId: string;
  revision: number;
  status: string;
}
export interface LeafReassignSentHandoffResult {
  status: 'updated';
  record: {
    id: string;
    revision: number;
    senderUserId: string;
    recipientUserId: string;
    groupId: string;
    workOrderId: string;
    status: 'pending';
  };
}
export interface LeafSentHandoffResult {
  handoffId: string;
  groupId: string;
  workOrderId: string;
  draftId: string;
  content: string;
  createdAt: string;
  deliveryState: 'unverified';
}
export interface LeafReviseSentHandoffResult {
  status: 'updated';
  record: LeafSentHandoffDetail;
}
export interface LeafCancelSentHandoffResult {
  status: 'updated';
  record: {
    id: string;
    revision: number;
    senderUserId: string;
    groupId: string;
    workOrderId: string;
    status: 'cancelled' | 'cancel_requested';
  };
}
export interface LeafSentHandoffTransitionResult {
  status: 'updated';
  record: LeafSentHandoffDetail;
}
export interface LeafReceivedHandoffDetail {
  id: string;
  revision: number;
  senderUserId: string;
  recipientUserId: string;
  senderAgentId: string;
  recipientAgentId: string;
  groupId: string;
  workOrderId: string;
  instruction: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  waitingReason?: 'data' | 'approval' | 'external_receipt';
}
export interface LeafClaimReceivedHandoffResult {
  status: 'updated';
  record: LeafReceivedHandoffDetail;
  claimToken: string;
}
export interface LeafReceivedHandoffDraft {
  id: string;
  handoffId: string;
  recipientUserId: string;
  groupId: string;
  workOrderId: string;
  content: string;
  committed: boolean;
}
export interface LeafCompleteReceivedHandoffResult {
  status: 'updated';
  record: LeafReceivedHandoffDetail & { resultRef: string };
}
export interface LeafRoomRequest {
  type: 'single' | 'all-group';
  groupIds: string[];
  /** Selection hint for a first conversation binding; never an authorization grant. */
  rcSelection?: { id: string; version: number };
}
export interface LeafRoom extends LeafRoomRequest {
  state: 'READY' | 'REVOKED' | 'STALE' | 'SYNC_REQUIRED';
  updatedAt: string;
}
export interface LeafGroup {
  groupId: string;
  name: string;
  roles: string[];
  state: 'SYNC_REQUIRED' | 'FRESH' | 'CACHED' | 'STALE' | 'REVOKED' | 'INVALID';
  lastError: string | null;
  snapshot?: {
    version: string;
    payloadHash: string;
    capturedAt: string;
    payload: string;
  };
}
export interface LeafContext {
  accountId: string;
  /** Deployment-selected Master identity, independent of user favorites and model settings. */
  masterAgentId?: string | null;
  groups: LeafGroup[];
  room: LeafRoom | null;
  cacheKey: string;
  cacheMaxAgeMs: number;
  sessionExpiresAt: string;
  servedAt: string;
}
export interface LeafRefreshRequest {
  reason: LeafRefreshReason;
  requestId: string;
}
export interface LeafRefreshResponse {
  success: boolean;
  requestId: string;
  reason: string;
  groups: {
    groupId: string;
    success: boolean;
    version?: string;
    errorCode?: string;
  }[];
}

export interface LeafDraft {
  id: string;
  room: LeafRoomRequest;
  text: string;
  updatedAt: string;
}

export interface LeafWorkTask {
  capture_id: string;
  group_id: string;
  task_id: number;
  name: string | null;
  status: string | null;
  house_id?: number | null;
  complaint_id?: number | null;
  task_payload: LeafWorkObject;
  source_payload: LeafWorkObject | null;
  source_tool: string;
  source_read_at: string;
  captured_at: string;
  completeness: 'bounded_exact_id' | 'legacy_incomplete_source';
  payload_integrity?: 'verified' | 'unverified_legacy';
  subtask_count: number;
  subtasks_may_be_truncated: boolean;
  subtasks: {
    subtask_id: number;
    work_order_id: number | null;
    source_order: number | null;
    payload: LeafWorkObject;
    payload_integrity?: 'verified' | 'unverified_legacy';
  }[];
}

/** Shared Group snapshot: deliberately has no account capture ID or capture time. */
export interface LeafSystemWorkTask {
  scope: 'authorized_group_system_captures';
  sourceCompleteness: 'complete' | 'not_established';
  groupId: string;
  taskId: number;
  sourceReadAt: string;
  sourcePayload: LeafWorkObject;
}

export interface LeafSystemWorkTasksResponse {
  scope: 'authorized_group_system_captures';
  sourceCompleteness: 'complete' | 'not_established';
  tasks: LeafSystemWorkTask[];
  page: LeafWorkPage;
}

export interface LeafSystemWorkOrderTasksResponse {
  scope: 'authorized_group_system_captures';
  sourceCompleteness: 'complete' | 'not_established';
  groupId: string;
  workOrderId: number;
  tasks: LeafSystemWorkTask[];
  page: LeafWorkPage;
}

export type LeafTaskEditorValue = Pick<
  LeafWorkTask,
  'group_id' | 'task_id' | 'name' | 'task_payload'
> & {
  status?: string | null;
  source_read_at?: string;
  source_completeness?: 'complete' | 'not_established';
  subtasks_may_be_truncated?: boolean;
  subtasks: (Pick<LeafWorkTask['subtasks'][number], 'subtask_id' | 'payload'> & {
    work_order_id?: number | null;
  })[];
};

export interface LeafTaskMutationRequest {
  name?: string;
  description?: string;
  source?: string;
  priority?: string;
  status?: string;
  entry_date?: string;
  assigned_admin?: number;
  sop_reference?: string;
  sop_files?: string[];
  action?: string;
  approval?: string;
}

export interface LeafTaskMutationResponse {
  submitted: true;
  sourceTool: 'update_ai_task' | 'update_ai_subtask';
  snapshotRefreshed: boolean;
  /** PMS write succeeded, but the independent local snapshot refresh did not. */
  snapshotRefreshError?: 'TASK_SNAPSHOT_REFRESH_FAILED' | 'TASK_SNAPSHOT_REFRESH_UNAVAILABLE';
}

export type LeafWorkValue = string | number | boolean | null | LeafWorkValue[] | LeafWorkObject;
export interface LeafWorkObject {
  [field: string]: LeafWorkValue;
}

export interface LeafRelatedWorkResponse {
  completeness: 'bounded_captured_tasks';
  linkedContent: {
    workOrders: 'references_only';
    houses: 'id_only';
    complaints: 'id_only';
  };
  tasks: LeafWorkTask[];
}

export interface LeafWorkLink {
  groupId: string;
  taskId: number;
}

export interface LeafWorkTasksResponse {
  completeness: 'bounded_captured_tasks';
  linkedContent: {
    workOrders: 'references_only';
    houses: 'id_only';
    complaints: 'id_only';
  };
  page: LeafWorkPage & { unit: 'tasks' };
  tasks: LeafWorkTask[];
}

export interface LeafTaskConversation {
  conversation_id: string;
  linked_at: string;
}

export interface LeafTaskConversationsResponse {
  groupId: string;
  taskId: number;
  page: {
    unit: 'conversation_candidates';
    limit: number;
    offset: number;
    candidateTotal: number;
    hasMore: boolean;
  };
  conversations: LeafTaskConversation[];
}

export interface LeafWorkOrderReferencesResponse {
  completeness: 'bounded_captured_references';
  linkedContent: {
    workOrders: 'references_only';
    houses: 'id_only';
    complaints: 'id_only';
  };
  groupId: string;
  workOrderId: number;
  page: LeafWorkPage & { unit: 'tasks' };
  tasks: LeafWorkTask[];
}

export interface LeafWorkPage {
  unit: 'tasks' | 'subtask_references';
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

export interface LeafWorkOrderSubtaskReference {
  task_capture_id: string;
  task_id: number;
  task_source_read_at: string;
  task_payload: LeafWorkObject;
  task_source_payload: LeafWorkObject | null;
  subtask_id: number;
  subtask_payload: LeafWorkObject;
  payload_integrity: 'verified' | 'unverified_legacy';
}

export interface LeafStoredWorkOrderSnapshot {
  capture_id: string;
  group_id: string;
  work_order_id: number;
  source_identity: string;
  source_tool: string;
  source_payload: LeafWorkObject;
  source_payload_hash: string;
  source_read_at: string;
  captured_at: string;
  reference_completeness: 'captured_only_unconfirmed';
  subtask_references_page: LeafWorkPage & { unit: 'subtask_references' };
  subtask_references: LeafWorkOrderSubtaskReference[];
}

export type LeafWorkOrderDetailResponse =
  | {
      availability: 'captured_snapshot';
      groupId: string;
      workOrderId: number;
      snapshot: LeafStoredWorkOrderSnapshot;
    }
  | {
      availability: 'reference_only';
      groupId: string;
      workOrderId: number;
      snapshot: null;
    };

export interface LeafWorkCaptureRequest {
  groupId: string;
  taskIds: number[];
}

export interface LeafWorkCaptureResponse {
  completeness: 'bounded_exact_ids';
  results: (
    | { taskId: number; captured: true; captureId: string; errorCode?: never }
    | {
        taskId: number;
        captured: false;
        captureId?: never;
        errorCode: 'WORK_SOURCE_NOT_VERIFIED' | 'WORK_CAPTURE_FAILED';
      }
  )[];
}

export interface LeafWorkCaptureAttempt {
  task_id: number | string;
  outcome: 'captured' | 'failed';
  capture_id: string | null;
  error_code: string | null;
  attempted_at: string;
}

export interface LeafWorkAttemptsResponse {
  completeness: 'bounded_capture_attempts';
  attempts: LeafWorkCaptureAttempt[];
}

export interface LeafWorkSearch {
  groupId: string;
  query?: string;
  status?: string;
  limit: number;
  offset: number;
}
