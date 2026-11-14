/** Keep operational diagnostics limited to a known stage without exposing payloads. */
export class SocialSendStageError extends Error {
  constructor(readonly stage: 'provision' | 'identity' | 'enqueue' | 'model') {
    super('SOCIAL_SEND_STAGE_FAILED');
  }
}

export async function withSocialSendStage<T>(
  stage: SocialSendStageError['stage'],
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && error.name === 'AgentTriggerDeliveryConflictError') throw error;
    throw new SocialSendStageError(stage);
  }
}
