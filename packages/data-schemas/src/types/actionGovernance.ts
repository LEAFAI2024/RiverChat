export interface ActionLogRecord {
  tenantId: string;
  user: string;
  eventId: string;
  actionId: string;
  instructionId: string;
  eventType: string;
  /** Older canonical event bodies predate this indexed projection. */
  status?: string;
  sourceKey: string;
  attempt: number;
  projectId?: string;
  groupId?: string;
  payload: string;
  createdAt: Date;
}
export interface ActionPolicyRecord {
  tenantId: string;
  scopeType: 'group' | 'role' | 'project';
  scopeId: string;
  version: number;
  payload: string;
  previous: string | null;
  updatedBy: string;
  updatedAt: Date;
}

export interface ActionIdentityRecord {
  tenantId: string;
  user: string;
  actionId: string;
  instructionId: string;
  sourceKey: string;
  projectId?: string;
  groupId?: string;
}
