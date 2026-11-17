import type {
  LeafPersonalContactsAuthorize,
  LeafPersonalContactsClient,
  LeafPersonalContactsOwner,
} from '@librechat/data-schemas';
import type {
  PersonalContact,
  PersonalContactCreateInput,
  PersonalContactDuplicateMatch,
} from 'librechat-data-provider';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../foundation/types';
import {
  createPersonalContactAssistantPort,
  isInteractiveResumableAgentRequest,
  PersonalContactsService,
} from './personal';
import { FoundationError } from '../foundation/types';

const context: AuthContext = {
  tenantId: 'contacts-api-test',
  riverUserId: 'synthetic-owner',
  leafUserId: '42',
  sessionId: 'synthetic-session',
};
const authorize: LeafPersonalContactsAuthorize = async () => {};
const contact: PersonalContact = {
  id: 'fd6d2a73-7758-4a46-a87f-c41f7b276f83',
  displayName: 'Lin Shih Wei',
  phones: [{ label: 'Mobile', value: '+60 16 415 4938' }],
  emails: [{ value: 'linsw@example.test' }],
  addresses: [],
  websites: [],
  sourceKind: 'business_card',
  relationshipRoles: ['customer'],
  createdAt: '2026-11-17T01:02:03.123Z',
  updatedAt: '2026-11-17T01:02:03.123Z',
};

function createStore() {
  return {
    bootstrap: jest.fn(async () => {}),
    list: jest.fn(async () => ({ items: [contact], nextCursor: null })),
    get: jest.fn(async () => contact),
    getSourceImage: jest.fn(async () => ({
      mimeType: 'image/jpeg' as const,
      bytes: Buffer.from([1]),
    })),
    create: jest.fn(async () => contact),
    update: jest.fn(async () => contact),
    delete: jest.fn(async () => {}),
    findDuplicates: jest.fn(async () => [] as PersonalContactDuplicateMatch[]),
  };
}

describe('PersonalContactsService', () => {
  test('allows the primary resumable My Agents start path', () => {
    const request = {
      originalUrl: '/api/agents/chat/agents?clientRequestId=synthetic',
      url: '/api/agents/chat/agents',
      body: { endpointOption: { endpoint: 'agents' } },
    } as unknown as Request;
    expect(isInteractiveResumableAgentRequest(request)).toBe(true);
  });

  test('allows the actual ask-answer resume payload with endpoint=agents', () => {
    const request = {
      originalUrl: '/api/agents/chat/resume',
      url: '/api/agents/chat/resume',
      body: { endpoint: 'agents', conversationId: 'synthetic-conversation' },
    } as Request;
    expect(isInteractiveResumableAgentRequest(request)).toBe(true);
  });

  test.each([
    '/api/agents/chat',
    '/api/agents/chat/openAI',
    '/api/agents/v1/chat/completions',
    '/api/agents/chat/agents/child',
    '/api/agents/chat/resume',
  ])('does not expose the Agent port on route %s', (path) => {
    const request = {
      originalUrl: path,
      url: path,
      body: { endpointOption: { endpoint: 'agents' } },
    } as Request;
    expect(isInteractiveResumableAgentRequest(request)).toBe(false);
  });

  test('rejects unattended or non-My-Agents requests', () => {
    const socialTrigger = {
      originalUrl: '/api/agents/chat/agents',
      url: '/api/agents/chat/agents',
      _isSocialAgentTrigger: true,
      body: { endpointOption: { endpoint: 'agents' } },
    } as unknown as Request;
    const scheduled = {
      originalUrl: '/api/agents/chat/agents',
      url: '/api/agents/chat/agents',
      body: { endpointOption: { endpoint: 'agents' }, scheduleId: 'scheduled-run' },
    } as Request;
    const otherEndpoint = {
      originalUrl: '/api/agents/chat/agents',
      url: '/api/agents/chat/agents',
      body: { endpointOption: { endpoint: 'openAI' } },
    } as Request;
    expect(isInteractiveResumableAgentRequest(socialTrigger)).toBe(false);
    expect(isInteractiveResumableAgentRequest(scheduled)).toBe(false);
    expect(isInteractiveResumableAgentRequest(otherEndpoint)).toBe(false);
  });

  test('creates with authenticated owner, immutable source, separate relationship roles and generated id', async () => {
    const store = createStore();
    const service = new PersonalContactsService(store as never);
    const input: PersonalContactCreateInput = {
      displayName: 'Lin Shih Wei',
      phones: [{ label: 'Mobile', value: '+60 16 415 4938' }],
      sourceKind: 'business_card',
      relationshipRoles: ['customer'],
    };
    await expect(service.create(context, input, authorize)).resolves.toEqual(contact);
    expect(store.create).toHaveBeenCalledWith(
      { tenantId: context.tenantId, riverUserId: context.riverUserId },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      input,
      authorize,
    );
  });

  test.each([
    { displayName: '', sourceKind: 'manual' },
    { displayName: 'Valid', sourceKind: 'unknown' },
    { displayName: 'Valid', sourceKind: 'manual', tenantId: 'attacker' },
    { displayName: 'Valid', sourceKind: 'manual', ownerId: 'attacker' },
    { displayName: 'Valid', sourceKind: 'manual', relationshipRoles: ['vendor', 'vendor'] },
  ])('rejects invalid create body before storage: %j', async (input) => {
    const store = createStore();
    const service = new PersonalContactsService(store as never);
    await expect(service.create(context, input as never, authorize)).rejects.toMatchObject({
      code: 'CONTACTS_PERSONAL_REQUEST_INVALID',
    });
    expect(store.create).not.toHaveBeenCalled();
  });

  test('rejects invalid update and keeps source kind out of the update contract', async () => {
    const store = createStore();
    const service = new PersonalContactsService(store as never);
    await expect(
      service.update(context, contact.id, { sourceKind: 'manual' } as never, authorize),
    ).rejects.toBeInstanceOf(FoundationError);
    await expect(service.update(context, contact.id, {}, authorize)).rejects.toMatchObject({
      code: 'CONTACTS_PERSONAL_REQUEST_INVALID',
    });
    expect(store.update).not.toHaveBeenCalled();
  });

  test('duplicate check returns suggestions only and never creates or merges', async () => {
    const store = createStore();
    store.findDuplicates.mockResolvedValue([
      { id: contact.id, displayName: contact.displayName, matchedFields: ['phone'] },
    ]);
    const service = new PersonalContactsService(store as never);
    await expect(
      service.duplicateCheck(context, { phones: [{ value: '+60 16 415 4938' }] }, authorize),
    ).resolves.toEqual([
      { id: contact.id, displayName: contact.displayName, matchedFields: ['phone'] },
    ]);
    expect(store.findDuplicates).toHaveBeenCalledWith(
      { tenantId: context.tenantId, riverUserId: context.riverUserId },
      [{ value: '+60 16 415 4938' }],
      [],
      authorize,
    );
    expect(store.create).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
  });

  test('Agent port binds owner, rechecks session and write permission, initializes storage, and hashes replay key', async () => {
    const client = {} as PoolClient;
    const create = jest.fn(
      async (
        _owner: LeafPersonalContactsOwner,
        _id: string,
        _input: PersonalContactCreateInput,
        authorize: LeafPersonalContactsAuthorize,
        _operationKey?: string,
      ) => {
        await authorize(client as unknown as LeafPersonalContactsClient);
        await authorize(client as unknown as LeafPersonalContactsClient);
        return contact;
      },
    );
    const store = { ...createStore(), create };
    const service = new PersonalContactsService(store as never);
    const contextLookup = jest.fn(async () => context);
    const authorizeWrite = jest.fn(async () => {});
    const ensureReady = jest.fn(async () => {});
    const assertActive = jest.fn();
    const sourceImage = { mimeType: 'image/jpeg' as const, bytes: Buffer.from([1, 2, 3]) };
    const resolveSourceImage = jest.fn(async () => sourceImage);
    const port = createPersonalContactAssistantPort({
      service,
      owner: context,
      context: contextLookup,
      authorizeWrite,
      ensureReady,
      assertActive,
      resolveSourceImage,
    });
    const input: PersonalContactCreateInput = {
      displayName: 'Lin Shih Wei',
      sourceKind: 'business_card',
      relationshipRoles: ['customer'],
    };
    await expect(port.createContact(input, 'stable-tool-call')).resolves.toEqual(contact);
    expect(ensureReady).toHaveBeenCalledTimes(1);
    expect(contextLookup).toHaveBeenCalledTimes(2);
    expect(authorizeWrite).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledWith(
      { tenantId: context.tenantId, riverUserId: context.riverUserId },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      input,
      expect.any(Function),
      expect.stringMatching(/^[0-9a-f]{64}$/),
      sourceImage,
    );
    expect(resolveSourceImage).toHaveBeenCalledTimes(1);
    expect(assertActive).toHaveBeenCalled();
  });

  test('Agent port rejects a changed authenticated session before write authorization', async () => {
    const client = {} as PoolClient;
    const store = {
      ...createStore(),
      create: jest.fn(
        async (
          _owner: LeafPersonalContactsOwner,
          _id: string,
          _input: PersonalContactCreateInput,
          authorize: LeafPersonalContactsAuthorize,
        ) => {
          await authorize(client as unknown as LeafPersonalContactsClient);
          await authorize(client as unknown as LeafPersonalContactsClient);
          return contact;
        },
      ),
    };
    const service = new PersonalContactsService(store as never);
    const authorizeWrite = jest.fn(async () => {});
    const port = createPersonalContactAssistantPort({
      service,
      owner: context,
      context: async () => ({ ...context, sessionId: 'replaced-session' }),
      authorizeWrite,
      ensureReady: async () => {},
      assertActive: () => {},
      resolveSourceImage: async () => ({ mimeType: 'image/jpeg', bytes: Buffer.from([1]) }),
    });
    await expect(
      port.createContact({ displayName: 'Lin', sourceKind: 'manual' }, 'stable-tool-call'),
    ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
    expect(authorizeWrite).not.toHaveBeenCalled();
    expect(store.create).toHaveBeenCalledTimes(1);
  });

  test('does not create a card-sourced contact when the original image cannot be recovered', async () => {
    const store = createStore();
    const service = new PersonalContactsService(store as never);
    const port = createPersonalContactAssistantPort({
      service,
      owner: context,
      context: async () => context,
      authorizeWrite: async () => {},
      ensureReady: async () => {},
      assertActive: () => {},
      resolveSourceImage: async () => null,
    });
    await expect(
      port.createContact({ displayName: 'Lin', sourceKind: 'business_card' }, 'stable-tool-call'),
    ).rejects.toMatchObject({ code: 'CONTACTS_PERSONAL_CARD_IMAGE_REQUIRED' });
    expect(store.create).not.toHaveBeenCalled();
  });
});
