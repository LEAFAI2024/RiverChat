import type { TerminalHostActionHandler } from '../stream/GenerationJobManager';
import type { SerializableJobData } from '../stream/interfaces/IJobStore';

export type WhatsAppActionTerminalHandler = (job: SerializableJobData) => Promise<void>;

/** At-least-once durable audit dispatch. Neither adapter has provider-send authority. */
export function composeActionTerminalHandler(
  existing: TerminalHostActionHandler,
  whatsapp: WhatsAppActionTerminalHandler | undefined,
): TerminalHostActionHandler {
  return async (streamId, job, runSteps, content) => {
    if (job.agentEventDeliveryKey != null) await existing(streamId, job, runSteps, content);
    if (job.whatsAppActionRun !== true) return;
    if (!whatsapp) throw new Error('WHATSAPP_ACTION_TERMINAL_HANDLER_REQUIRED');
    await whatsapp(job);
  };
}
