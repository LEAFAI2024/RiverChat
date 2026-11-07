import express from 'express';
import request from 'supertest';
import type { WhatsAppAccount, WhatsAppMessage, WhatsAppPage } from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type {
  WhatsAppCompanyLineContact,
  WhatsAppCompanyLineDataScope,
} from '../whatsapp-company-lines/line-data';
import type { WhatsAppOwner } from './types';
import { WhatsAppCompanyLineError } from '../whatsapp-company-lines/types';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';

const tenantId = 'company-lines-http-test';
const assignedUser = 'new-line-assignee';
const formerUser = 'former-line-assignee';
const companyAdmin = 'company-line-admin';
const accountId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const chatId = '12025550123-123456@g.us';
const scope: WhatsAppCompanyLineDataScope = {
  tenantId,
  lineId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  identityGeneration: 2,
  providerAccountReference: accountId,
};
const companyAccount: WhatsAppAccount = {
  id: accountId,
  label: 'Facilities line',
  kind: 'company',
  phoneNumber: '+12025550123',
  assignedToCurrentUser: true,
  receivingEnabled: true,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'UTC',
  },
  revision: 0,
};
const page: WhatsAppPage<WhatsAppMessage> = {
  items: [
    {
      id: 'company-message-1',
      chatId,
      timestamp: '2026-10-12T01:00:00.000Z',
      fromMe: false,
      text: 'Synthetic company-line message',
    },
  ],
  nextCursor: null,
};
const contactPage: WhatsAppPage<WhatsAppCompanyLineContact> = {
  items: [
    {
      chatId,
      contactId: '12025550123@s.whatsapp.net',
      observedName: 'Facilities contact',
      chatTitle: 'Facilities group',
      firstSeenAt: '2026-10-12T00:00:00.000Z',
      lastSeenAt: '2026-10-12T01:00:00.000Z',
      lastSourceMessageId: 'company-message-1',
    },
  ],
  nextCursor: null,
};

describe('company-line WhatsApp reads', () => {
  const listChats = jest.fn(async () => ({
    items: [
      { id: chatId, title: 'Facilities group', lastMessageAt: page.items[0].timestamp, mode: null },
    ],
    nextCursor: null,
  }));
  const readChat = jest.fn(async () => ({
    id: chatId,
    title: 'Facilities group',
    lastMessageAt: page.items[0].timestamp,
    mode: null,
  }));
  const readMessages = jest.fn(async () => page);
  const readMessage = jest.fn(async () => page.items[0]);
  const listContacts = jest.fn(async () => contactPage);
  const syncResult = {
    captured: 1,
    reconciled: 0,
    sourceCursor: 7,
    source: 'local_wacli_store' as const,
  };
  const sync = jest.fn(
    async (
      _owner: WhatsAppOwner,
      _scope: WhatsAppCompanyLineDataScope,
      authorize: (client: PoolClient) => Promise<void>,
    ) => {
      await authorize({} as PoolClient);
      return syncResult;
    },
  );
  let rejectWrite = false;
  const reported: string[] = [];
  const app = express();

  beforeAll(() => {
    const router = createWhatsAppRouter({
      pool: {} as Pool,
      bindings: JSON.stringify([
        {
          tenantId,
          riverUserId: formerUser,
          accountId,
          label: 'Former personal binding',
          storePath: 'C:\\synthetic\\private-store',
          timeZone: 'UTC',
        },
      ]),
      companyLines: {
        sync,
        async listAccounts(owner, companyAdminRead) {
          return owner.riverUserId === assignedUser ||
            (owner.riverUserId === companyAdmin && companyAdminRead)
            ? [companyAccount]
            : [];
        },
        async listProviderAccountReferences() {
          return [accountId];
        },
        async isCompanyAccount(_owner, id) {
          return id === accountId;
        },
        async resolveReadScope(owner, id, companyAdminRead) {
          return (owner.riverUserId === assignedUser ||
            (owner.riverUserId === companyAdmin && companyAdminRead)) &&
            id === accountId
            ? scope
            : null;
        },
        listChats,
        readChat,
        readMessages,
        readMessage,
        listContacts,
      },
      publicOrigin: 'http://localhost',
      requireAuth(req, res, next) {
        if (!req.get('x-user')) {
          res.status(401).end();
          return;
        }
        next();
      },
      async authorizeCompanyAdminRead(_req, owner) {
        return owner.riverUserId === companyAdmin;
      },
      async context(req) {
        return { tenantId, riverUserId: req.get('x-user')! };
      },
      async authorizeWrite() {
        if (rejectWrite) throw new FoundationError('SESSION_INVALID');
      },
      reportFailure(code) {
        reported.push(code);
      },
    });
    app.use(express.json(), router);
  });

  beforeEach(() => {
    sync.mockClear();
    rejectWrite = false;
    listChats.mockClear();
    readChat.mockClear();
    readMessages.mockClear();
    readMessage.mockClear();
    listContacts.mockClear();
    reported.length = 0;
  });

  test('reads a quoted company message only for an authorized user', async () => {
    const url = `/accounts/${accountId}/chats/${encodeURIComponent(chatId)}/messages/company-message-1`;
    const response = await request(app).get(url).set('x-user', assignedUser).expect(200);
    expect(response.body).toEqual(page.items[0]);
    expect(readMessage).toHaveBeenCalledWith(
      scope,
      { platformUserId: assignedUser },
      chatId,
      'company-message-1',
    );
    readMessage.mockClear();
    await request(app).get(url).set('x-user', formerUser).expect(404);
    expect(readMessage).not.toHaveBeenCalled();
  });

  test('syncs the assigned company scope and returns the actual capture receipt', async () => {
    const response = await request(app)
      .post(`/accounts/${accountId}/sync`)
      .set('origin', 'http://localhost')
      .set('x-user', assignedUser)
      .send({})
      .expect(200);
    expect(response.body).toEqual(syncResult);
    expect(sync).toHaveBeenCalledWith(
      { tenantId, riverUserId: assignedUser },
      scope,
      expect.any(Function),
    );
  });

  test('does not sync a managed line using its former personal owner', async () => {
    await request(app)
      .post(`/accounts/${accountId}/sync`)
      .set('origin', 'http://localhost')
      .set('x-user', formerUser)
      .send({})
      .expect(404);
    expect(sync).not.toHaveBeenCalled();
  });

  test('keeps write authorization and capture failures visible', async () => {
    rejectWrite = true;
    const denied = await request(app)
      .post(`/accounts/${accountId}/sync`)
      .set('origin', 'http://localhost')
      .set('x-user', assignedUser)
      .send({})
      .expect(401);
    expect(denied.body).toMatchObject({
      success: false,
      error_code: 'SESSION_INVALID',
      write_allowed: false,
    });
    rejectWrite = false;
    sync.mockRejectedValueOnce(new FoundationError('WHATSAPP_SOURCE_READ_FAILED'));
    const failed = await request(app)
      .post(`/accounts/${accountId}/sync`)
      .set('origin', 'http://localhost')
      .set('x-user', assignedUser)
      .send({})
      .expect(503);
    expect(failed.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_SOURCE_READ_FAILED',
      write_allowed: false,
    });
  });

  test('exposes assigned company lines as account choices with AI features defaulted off', async () => {
    const response = await request(app).get('/accounts').set('x-user', assignedUser).expect(200);

    expect(response.body.accounts).toEqual([companyAccount]);
    expect(response.body.preferredAccountId).toBe(accountId);
    expect(response.body.accounts[0].settings).toMatchObject({
      mode: 'off',
      dailySummaryEnabled: false,
      voiceTranscriptionEnabled: false,
    });
  });

  test('routes chat and message reads through the assigned company phone data scope', async () => {
    const exactChat = await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}`)
      .set('x-user', assignedUser)
      .expect(200);
    expect(exactChat.body.id).toBe(chatId);
    expect(readChat).toHaveBeenCalledWith(scope, { platformUserId: assignedUser }, chatId);

    const chats = await request(app)
      .get(`/accounts/${accountId}/chats?search=Facilities&kind=group&sort=oldest`)
      .set('x-user', assignedUser)
      .expect(200);
    expect(chats.body.items[0].id).toBe(chatId);
    expect(listChats).toHaveBeenCalledWith(
      scope,
      { platformUserId: assignedUser },
      {
        search: 'Facilities',
        kind: 'group',
        oldestFirst: true,
        cursor: undefined,
        unreadOnly: false,
        includePreferences: false,
      },
    );

    const messages = await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}/messages?search=quote`)
      .set('x-user', assignedUser)
      .expect(200);
    expect(messages.body).toEqual(page);
    expect(readMessages).toHaveBeenCalledWith(
      scope,
      { platformUserId: assignedUser },
      chatId,
      undefined,
      { search: 'quote' },
    );
  });

  test('routes company-line contact search through the assigned line and chat scope', async () => {
    const response = await request(app)
      .get(`/accounts/${accountId}/contacts?query=Facilities&chatId=${encodeURIComponent(chatId)}`)
      .set('x-user', assignedUser)
      .expect(200);

    expect(response.body).toEqual(contactPage);
    expect(listContacts).toHaveBeenCalledWith(
      scope,
      { platformUserId: assignedUser },
      { chatId, search: 'Facilities', cursor: undefined },
    );
  });

  test('company-line admins can read unassigned company data without restoring staff access', async () => {
    const accounts = await request(app).get('/accounts').set('x-user', companyAdmin).expect(200);
    expect(accounts.body.accounts).toEqual([companyAccount]);

    await request(app).get(`/accounts/${accountId}/chats`).set('x-user', companyAdmin).expect(200);
    expect(listChats).toHaveBeenCalledWith(
      scope,
      { platformUserId: companyAdmin, companyAdminAuthorized: true },
      {
        search: '',
        kind: undefined,
        oldestFirst: false,
        cursor: undefined,
        unreadOnly: false,
        includePreferences: false,
      },
    );

    await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}/messages`)
      .set('x-user', companyAdmin)
      .expect(200);
    expect(readMessages).toHaveBeenCalledWith(
      scope,
      { platformUserId: companyAdmin, companyAdminAuthorized: true },
      chatId,
      undefined,
      {},
    );

    await request(app)
      .get(`/accounts/${accountId}/contacts?query=Facilities`)
      .set('x-user', companyAdmin)
      .expect(200);
    expect(listContacts).toHaveBeenCalledWith(
      scope,
      { platformUserId: companyAdmin, companyAdminAuthorized: true },
      { search: 'Facilities', cursor: undefined },
    );
  });

  test('rejects duplicate or unsupported contact query parameters before reading', async () => {
    await request(app)
      .get(`/accounts/${accountId}/contacts?query=Facilities&query=other`)
      .set('x-user', assignedUser)
      .expect(400);
    await request(app)
      .get(`/accounts/${accountId}/contacts?unexpected=value`)
      .set('x-user', assignedUser)
      .expect(400);
    expect(listContacts).not.toHaveBeenCalled();
  });

  test('maps company contact cursor failures to a client error', async () => {
    listContacts.mockRejectedValueOnce(new WhatsAppCompanyLineError('CURSOR_INVALID'));

    const response = await request(app)
      .get(`/accounts/${accountId}/contacts?cursor=invalid`)
      .set('x-user', assignedUser)
      .expect(400);

    expect(response.body.error_code).toBe('WHATSAPP_CURSOR_INVALID');
  });

  test('company preferred-chat requests preserve unread filtering and pin-preference sorting', async () => {
    await request(app)
      .get(`/accounts/${accountId}/chats/preferred?kind=group&unread=true`)
      .set('x-user', assignedUser)
      .expect(200);

    expect(listChats).toHaveBeenCalledWith(
      scope,
      { platformUserId: assignedUser },
      {
        search: '',
        kind: 'group',
        oldestFirst: false,
        cursor: undefined,
        unreadOnly: true,
        includePreferences: true,
      },
    );
  });

  test('former assignee cannot fall back to its old personal copy of a managed line', async () => {
    const exact = await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}`)
      .set('x-user', formerUser)
      .expect(404);
    expect(exact.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
    const response = await request(app)
      .get(`/accounts/${accountId}/chats`)
      .set('x-user', formerUser)
      .expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
    expect(listChats).not.toHaveBeenCalled();
    expect(readChat).not.toHaveBeenCalled();
    expect(readMessages).not.toHaveBeenCalled();
    expect(reported).toContain('WHATSAPP_ACCOUNT_NOT_FOUND');
  });

  test('maps company-line cursor and chat errors to client statuses', async () => {
    listChats.mockRejectedValueOnce(new WhatsAppCompanyLineError('CURSOR_INVALID'));
    const badCursor = await request(app)
      .get(`/accounts/${accountId}/chats?cursor=not-a-valid-cursor`)
      .set('x-user', assignedUser)
      .expect(400);
    expect(badCursor.body.error_code).toBe('WHATSAPP_CURSOR_INVALID');

    readMessages.mockRejectedValueOnce(new WhatsAppCompanyLineError('CHAT_NOT_FOUND'));
    const missingChat = await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}/messages`)
      .set('x-user', assignedUser)
      .expect(404);
    expect(missingChat.body.error_code).toBe('WHATSAPP_CHAT_NOT_FOUND');

    readChat.mockRejectedValueOnce(new WhatsAppCompanyLineError('CHAT_NOT_FOUND'));
    const missingExact = await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}`)
      .set('x-user', assignedUser)
      .expect(404);
    expect(missingExact.body.error_code).toBe('WHATSAPP_CHAT_NOT_FOUND');
  });

  test('rejects malformed exact-chat links before reading company data', async () => {
    await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(' leading@g.us')}`)
      .set('x-user', assignedUser)
      .expect(404);
    await request(app)
      .get(`/accounts/${accountId}/chats/${encodeURIComponent(chatId)}?cursor=other`)
      .set('x-user', assignedUser)
      .expect(404);
    expect(readChat).not.toHaveBeenCalled();
  });
});
