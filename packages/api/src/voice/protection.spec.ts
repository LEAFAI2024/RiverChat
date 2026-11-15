import type { FiltersConfig } from 'librechat-data-provider';
import { createVoiceInputProtection } from './protection';

const key = 'ab'.repeat(32);
const options = { userId: 'owner', tenantId: 'tenant', getKey: () => key };
const row = {
  messageId: 'source',
  parentMessageId: 'parent',
  conversationId: 'conversation',
  isCreatedByUser: true,
  text: 'Email alice@example.com',
};
const filters: FiltersConfig = {
  messages: {
    pii: {
      action: 'redact',
      fields: ['text'],
      starterPatterns: [],
      customPatterns: [
        { id: 'email', label: 'Email', regex: '[a-z]+@[a-z]+\\.[a-z]+', category: 'email' },
      ],
    },
  },
};

it('protects source text with the platform cipher and restores it only with the owner binding', () => {
  const protection = createVoiceInputProtection({ ...options, filters });
  const encoded = protection.encode(row);
  expect(encoded.message.text).not.toContain('alice@example.com');
  expect(encoded.privateText).toBeDefined();
  const stored = {
    ...encoded.message,
    privateText: encoded.privateText!.envelope,
    privacyRevision: encoded.privateText!.revision,
  };
  expect(protection.decode(stored)).toEqual(row);
  expect(() =>
    createVoiceInputProtection({ ...options, userId: 'other' }).decode(stored),
  ).toThrow();
  expect(() =>
    createVoiceInputProtection({ ...options, tenantId: 'other' }).decode(stored),
  ).toThrow();
  expect(() => protection.decode({ ...stored, messageId: 'other' })).toThrow();
  expect(() => protection.decode({ ...stored, privateText: undefined })).toThrow();
});

it('fails closed when configured protection lacks its existing key and preserves unprotected text exactly', () => {
  expect(() =>
    createVoiceInputProtection({ ...options, filters, getKey: () => '' }).encode(row),
  ).toThrow();
  const protection = createVoiceInputProtection(options);
  expect(protection.encode(row).message.text).toBe(row.text);
  expect(protection.encode(row).privateText).toBeUndefined();
});

it('honors the existing blocking PII policy before any source can be written', () => {
  const blocked: FiltersConfig = {
    messages: { pii: { ...filters.messages!.pii!, action: 'block' } },
  };
  expect(() => createVoiceInputProtection({ ...options, filters: blocked }).encode(row)).toThrow(
    'VOICE_INPUT_CONTENT_DENIED',
  );
});
