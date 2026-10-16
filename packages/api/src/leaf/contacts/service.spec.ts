import { Client, Pool } from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding } from '../whatsapp/types';
import { FoundationError } from '../foundation/types';
import { ContactsRegistry } from './registry';
import { ContactsReferenceService } from './service';
import type { ContactsReferenceContext } from './service';

describe('Contacts registry source verification with real SQLite', () => {
  const jid = '60111111111@s.whatsapp.net';
  const contactId = '942eab68-0cea-4117-9d14-b01be4358a56';
  let directory: string;
  let source: DatabaseSync;
  let sourceClosed = false;
  let binding: WhatsAppBinding;
  let context: ContactsReferenceContext;
  const verifySource = jest.fn<Promise<void>, [unknown, string, string]>();
  const registerWhatsApp = jest.fn();
  const readWhatsApp = jest.fn();
  const addWhatsAppInteraction = jest.fn();
  const listWhatsAppInteractions = jest.fn();
  const service = new ContactsReferenceService(
    { verifySource },
    { registerWhatsApp, readWhatsApp, addWhatsAppInteraction, listWhatsAppInteractions },
  );

  beforeEach(() => {
    jest.clearAllMocks();
    directory = mkdtempSync(join(tmpdir(), 'leaf-contacts-reference-'));
    source = new DatabaseSync(join(directory, 'wacli.db'));
    sourceClosed = false;
    source.exec(`CREATE TABLE contacts (jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
      full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
    source
      .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
      .run(jid, 'Synthetic name', 1791252000);
    binding = {
      tenantId: 'reference-test',
      riverUserId: 'synthetic-owner',
      accountId: 'synthetic-account',
      label: 'Fixture',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
    context = {
      owner: { tenantId: binding.tenantId, riverUserId: binding.riverUserId },
      binding,
      assertActive: jest.fn(),
      authorize: jest.fn(async () => undefined),
    };
    verifySource.mockResolvedValue(undefined);
    readWhatsApp.mockResolvedValue({ contactId });
    registerWhatsApp.mockResolvedValue({ contactId });
    addWhatsAppInteraction.mockResolvedValue({ interactionId: 'synthetic-interaction' });
    listWhatsAppInteractions.mockResolvedValue({ items: [], nextCursor: null });
  });

  afterEach(() => {
    if (!sourceClosed) source.close();
    rmSync(directory, { recursive: true, force: true });
  });

  test('registers only the contact actually read from the canonical owned source', async () => {
    await expect(service.register(context, jid)).resolves.toEqual({ contactId });
    expect(verifySource).toHaveBeenCalledWith(
      context.owner,
      binding.accountId,
      process.platform === 'win32'
        ? join(directory, 'wacli.db').toLowerCase()
        : join(directory, 'wacli.db'),
    );
    expect(registerWhatsApp).toHaveBeenCalledWith(
      context.owner,
      binding.accountId,
      expect.objectContaining({
        id: jid,
        accountId: binding.accountId,
        source: 'whatsapp',
        names: { full_name: 'Synthetic name' },
      }),
      expect.any(Function),
    );
    expect(source.prepare('SELECT COUNT(*) AS total FROM contacts').get()?.total).toBe(1);
  });

  test.each(['tenantId', 'riverUserId'] as const)(
    'rejects a foreign %s before source reads',
    async (key) => {
      context.owner = { ...context.owner, [key]: 'foreign' };
      await expect(service.register(context, jid)).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
      expect(verifySource).not.toHaveBeenCalled();
      expect(registerWhatsApp).not.toHaveBeenCalled();
    },
  );

  test.each(['', 'name', '123@g.us', ' 123@lid'])(
    'rejects invalid or nonperson ID %j',
    async (value) => {
      await expect(service.register(context, value)).rejects.toThrow('CONTACTS_INVALID_JID');
      expect(verifySource).not.toHaveBeenCalled();
      expect(registerWhatsApp).not.toHaveBeenCalled();
    },
  );

  test('does not accept a made-up contact merely because the account exists', async () => {
    await expect(service.register(context, '999@lid')).rejects.toThrow(
      'WHATSAPP_CONTACT_NOT_FOUND',
    );
    expect(registerWhatsApp).not.toHaveBeenCalled();
  });

  test('propagates ownership verification failures without registering a source', async () => {
    verifySource.mockRejectedValueOnce(new FoundationError('WHATSAPP_BINDING_CONFLICT'));
    await expect(service.register(context, jid)).rejects.toThrow('WHATSAPP_BINDING_CONFLICT');
    expect(registerWhatsApp).not.toHaveBeenCalled();
  });

  test('rejects a session that expires while awaiting source ownership', async () => {
    let active = true;
    context.assertActive = () => {
      if (!active) throw new FoundationError('SESSION_INVALID');
    };
    verifySource.mockImplementationOnce(async () => {
      active = false;
    });
    await expect(service.register(context, jid)).rejects.toThrow('SESSION_INVALID');
    expect(registerWhatsApp).not.toHaveBeenCalled();
  });

  test('source removal does not return a stale registered link', async () => {
    source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
    await expect(service.read(context, jid)).rejects.toThrow('WHATSAPP_CONTACT_NOT_FOUND');
    expect(readWhatsApp).not.toHaveBeenCalled();
  });

  test('fences registry authorization and does not swallow a late session error', async () => {
    let active = true;
    context.assertActive = () => {
      if (!active) throw new FoundationError('SESSION_INVALID');
    };
    context.authorize = async () => {
      active = false;
    };
    registerWhatsApp.mockImplementationOnce(
      async (_owner, _account, _contact, authorize: (client: PoolClient) => Promise<void>) => {
        await authorize({} as PoolClient);
      },
    );
    await expect(service.register(context, jid)).rejects.toThrow('SESSION_INVALID');
  });

  test('source disappearance before persistence fails explicitly', async () => {
    registerWhatsApp.mockImplementationOnce(
      async (_owner, _account, _contact, authorize: (client: PoolClient) => Promise<void>) => {
        source.close();
        sourceClosed = true;
        renameSync(join(directory, 'wacli.db'), join(directory, 'removed.db'));
        await authorize({} as PoolClient);
      },
    );
    await expect(service.register(context, jid)).rejects.toThrow('WHATSAPP_SOURCE_UNAVAILABLE');
  });

  test('records only the registered exact contact and supplied captured-message reference', async () => {
    await service.recordInteraction(context, jid, 'synthetic-message');
    expect(readWhatsApp).toHaveBeenCalledWith(
      context.owner,
      binding.accountId,
      jid,
      expect.any(Function),
    );
    expect(addWhatsAppInteraction).toHaveBeenCalledWith(
      context.owner,
      binding.accountId,
      contactId,
      jid,
      'synthetic-message',
      expect.any(Function),
    );
  });

  test('does not substitute another contact when the registered link is missing', async () => {
    readWhatsApp.mockRejectedValueOnce(new FoundationError('CONTACTS_SOURCE_LINK_NOT_FOUND'));
    await expect(service.recordInteraction(context, jid, 'synthetic-message')).rejects.toThrow(
      'CONTACTS_SOURCE_LINK_NOT_FOUND',
    );
    expect(addWhatsAppInteraction).not.toHaveBeenCalled();
  });

  test('lists references through the exact owned source and forwards the cursor and transaction fence', async () => {
    const cursor = 'synthetic-cursor-forwarding-only';
    await expect(service.listInteractions(context, jid, cursor)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(listWhatsAppInteractions).toHaveBeenCalledWith(
      context.owner,
      binding.accountId,
      jid,
      cursor,
      expect.any(Function),
    );
    expect(verifySource).toHaveBeenCalledTimes(1);
  });

  test('history fails on removed actual contact before requesting registered references', async () => {
    source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
    await expect(service.listInteractions(context, jid)).rejects.toThrow(
      'WHATSAPP_CONTACT_NOT_FOUND',
    );
    expect(listWhatsAppInteractions).not.toHaveBeenCalled();
  });

  test.each(['tenantId', 'riverUserId'] as const)(
    'history rejects foreign %s before touching source or registry',
    async (key) => {
      context.owner = { ...context.owner, [key]: 'foreign' };
      await expect(service.listInteractions(context, jid)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      expect(verifySource).not.toHaveBeenCalled();
      expect(listWhatsAppInteractions).not.toHaveBeenCalled();
    },
  );

  test.each([
    'CONTACTS_CURSOR_INVALID',
    'CONTACTS_SOURCE_LINK_NOT_FOUND',
    'CONTACTS_INTERACTION_SOURCE_INVALID',
  ])('history preserves registry failure %s', async (code) => {
    listWhatsAppInteractions.mockRejectedValueOnce(new FoundationError(code));
    await expect(service.listInteractions(context, jid)).rejects.toThrow(code);
  });

  test.each(['removed-contact', 'malformed-contact', 'late-session', 'changed-binding'])(
    'real SQLite and registry transaction reject %s at the final authorization fence',
    async (failure) => {
      const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
      const client = Object.assign(new Client({ host: '127.0.0.1', port: 1 }), {
        release: jest.fn(),
      });
      const query = jest.fn().mockResolvedValue({ rows: [] });
      jest.spyOn(client, 'query').mockImplementation(query);
      const connect: jest.SpyInstance = jest.spyOn(pool, 'connect');
      connect.mockResolvedValue(client);
      const path = join(directory, 'wacli.db');
      query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ canonical_source_ref: path }] })
        .mockResolvedValueOnce({
          rows: [{ contact_id: contactId, account_id: binding.accountId, source_jid: jid }],
        })
        .mockResolvedValueOnce({ rows: [] });
      let checks = 0;
      context.authorize = async () => {
        if (++checks !== 2) return;
        if (failure === 'removed-contact')
          source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
        if (failure === 'malformed-contact')
          source.prepare('UPDATE contacts SET updated_at=NULL WHERE jid=?').run(jid);
        if (failure === 'late-session') throw new FoundationError('SESSION_INVALID');
        if (failure === 'changed-binding') {
          binding.storePath = mkdtempSync(join(directory, 'changed-'));
          const changed = new DatabaseSync(join(binding.storePath, 'wacli.db'));
          changed.close();
        }
      };
      const actual = new ContactsReferenceService({ verifySource }, new ContactsRegistry(pool));
      try {
        await expect(actual.listInteractions(context, jid)).rejects.toThrow(
          {
            'removed-contact': 'WHATSAPP_CONTACT_NOT_FOUND',
            'malformed-contact': 'WHATSAPP_CONTACT_SOURCE_INVALID',
            'late-session': 'SESSION_INVALID',
            'changed-binding': 'WHATSAPP_BINDING_CONFLICT',
          }[failure],
        );
        expect(checks).toBe(2);
        expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
        expect(query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
        expect(client.release).toHaveBeenCalledWith(false);
      } finally {
        await pool.end();
      }
    },
  );
});
