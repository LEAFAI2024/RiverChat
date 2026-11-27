jest.mock('librechat-data-provider', () => ({ apiBaseUrl: () => '/app' }), { virtual: true });

import type { WhatsAppAgentShareQueue } from './whatsappAgentShare';
import {
  createAgentSharePrompt,
  createWhatsAppAgentSharePrompt,
  createWhatsAppOriginalMediaUrl,
} from './whatsappAgentShare';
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

test('creates an authenticated original-media endpoint URL with encoded path identifiers', () => {
  expect(createWhatsAppOriginalMediaUrl('account/id', 'chat@group', 'message/1')).toBe(
    '/app/api/auth/leaf/whatsapp/accounts/account%2Fid/chats/chat%40group/messages/message%2F1/media',
  );
});

test('includes original conversation and source attachment links in the Agent prompt', () => {
  const prompt = createWhatsAppAgentSharePrompt(
    'Please review this file.',
    undefined,
    '/whatsapp?accountId=account&chatId=chat',
    '/app/api/auth/leaf/whatsapp/accounts/account/chats/chat/messages/message/media',
  );

  expect(prompt).toContain('[Open the original WhatsApp conversation]');
  expect(prompt).toContain('[Open the original WhatsApp attachment]');
  expect(prompt).toContain('/messages/message/media');
});

test('keeps FileX Agent prompts free of WhatsApp conversation and media links', () => {
  const prompt = createAgentSharePrompt(
    'Read this FileX document: [Open original](http://localhost/files/open?projectId=764).',
    undefined,
    'filex',
    '/files?projectId=764',
    '/api/auth/leaf/whatsapp/accounts/account/chats/chat/messages/message/media',
  );

  expect(prompt).toBe(
    'Read this FileX document: [Open original](http://localhost/files/open?projectId=764).',
  );
  expect(prompt).not.toContain('WhatsApp');
  expect(prompt).not.toContain('/messages/message/media');
});

test('keeps WhatsApp conversation and media links in WhatsApp Agent prompts', () => {
  const prompt = createAgentSharePrompt(
    'Please review this attachment.',
    undefined,
    'source-chat@s.whatsapp.net',
    '/whatsapp?accountId=account&chatId=source-chat',
    '/api/auth/leaf/whatsapp/accounts/account/chats/source-chat/messages/message/media',
  );

  expect(prompt).toContain('[Open the original WhatsApp conversation]');
  expect(prompt).toContain('[Open the original WhatsApp attachment]');
  expect(prompt).toContain('/messages/message/media');
});

it('marks only the active FileX target accepted after its server-created event', () => {
  expect(acknowledgeFilexAgentShare(queue, 'agent-1')).toMatchObject({ phase: 'accepted' });
  expect(acknowledgeFilexAgentShare(queue, 'other-agent')).toBe(queue);
  expect(acknowledgeFilexAgentShare({ ...queue, chatId: 'whatsapp' }, 'agent-1')).toMatchObject({
    phase: 'starting',
  });
});
