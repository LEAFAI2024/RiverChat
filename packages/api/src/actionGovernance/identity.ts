import type { ActionApprovalScope } from './approval';

export interface WhatsAppExecutionIdentity extends Omit<ActionApprovalScope, 'tenantId'> {
  tenantId: string;
  nativeTenantId?: string;
  toolCallId: string;
  toolName: string;
  agentId: string;
}
