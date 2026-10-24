import type { SerializableJobData } from '../stream/interfaces/IJobStore';
import { composeActionTerminalHandler } from './terminal';
const job: SerializableJobData = {
  streamId: 'stream',
  userId: 'owner',
  tenantId: 'tenant',
  conversationId: 'conversation',
  responseMessageId: 'assistant',
  createdAt: 123,
  status: 'aborted',
  syncSent: false,
};
test('preserves the legacy scope and routes only server-marked WhatsApp generations', async () => {
  const legacy = jest.fn().mockResolvedValue(undefined);
  const whatsapp = jest.fn().mockResolvedValue(undefined);
  const handler = composeActionTerminalHandler(legacy, whatsapp);
  await handler('stream', job, [], []);
  expect(legacy).not.toHaveBeenCalled();
  expect(whatsapp).not.toHaveBeenCalled();
  await handler('stream', { ...job, agentEventDeliveryKey: 'event' }, [], []);
  expect(legacy).toHaveBeenCalledTimes(1);
  expect(whatsapp).not.toHaveBeenCalled();
  const marked = { ...job, whatsAppActionRun: true as const, agentEventDeliveryKey: 'event' };
  await handler('stream', marked, [], []);
  expect(legacy).toHaveBeenCalledTimes(2);
  expect(whatsapp).toHaveBeenCalledWith(marked);
});
test('does not turn either callback failure into acknowledgement', async () => {
  const legacy = jest.fn().mockRejectedValue(new Error('legacy unavailable'));
  const whatsapp = jest.fn().mockRejectedValue(new Error('audit unavailable'));
  const handler = composeActionTerminalHandler(legacy, whatsapp);
  await expect(
    handler('stream', { ...job, agentEventDeliveryKey: 'event', whatsAppActionRun: true }, [], []),
  ).rejects.toThrow('legacy unavailable');
  expect(whatsapp).not.toHaveBeenCalled();
  await expect(handler('stream', { ...job, whatsAppActionRun: true }, [], [])).rejects.toThrow(
    'audit unavailable',
  );
  await expect(
    composeActionTerminalHandler(legacy, undefined)(
      'stream',
      { ...job, whatsAppActionRun: true },
      [],
      [],
    ),
  ).rejects.toThrow('WHATSAPP_ACTION_TERMINAL_HANDLER_REQUIRED');
});
