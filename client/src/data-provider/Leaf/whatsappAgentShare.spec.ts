import type { WhatsAppAgentShareQueue } from './whatsappAgentShare';
import { acknowledgeFilexAgentShare } from './whatsappAgentShare';

const queue: WhatsAppAgentShareQueue = {
  id: 'share-1',
  accountId: 'user-1',
  chatId: 'filex',
  returnTo: '/files?projectId=764',
  targets: [{ agentId: 'agent-1', name: 'Operating Agent', message: 'Read this file.' }],
  index: 0,
  phase: 'starting',
};

it('marks only the active FileX target accepted after its server-created event', () => {
  expect(acknowledgeFilexAgentShare(queue, 'agent-1')).toMatchObject({ phase: 'accepted' });
  expect(acknowledgeFilexAgentShare(queue, 'other-agent')).toBe(queue);
  expect(acknowledgeFilexAgentShare({ ...queue, chatId: 'whatsapp' }, 'agent-1')).toMatchObject({
    phase: 'starting',
  });
});
