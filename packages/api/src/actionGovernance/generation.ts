export interface WhatsAppActionGenerationPort {
  updateMetadata(
    streamId: string,
    metadata: { whatsAppActionRun: true },
    epoch: number,
  ): Promise<void>;
  getJobStore(): { getJob(streamId: string): Promise<WhatsAppActionRun | null> };
}

export interface WhatsAppActionRun {
  streamId: string;
  userId: string;
  tenantId?: string;
  conversationId?: string;
  responseMessageId?: string;
  createdAt: number;
  status: string;
  whatsAppActionRun?: boolean;
  scheduleId?: string;
  agentEventDeliveryKey?: string;
  agentEventInvocationKey?: string;
  agentEventDetachedActionProducerRequired?: boolean;
}
