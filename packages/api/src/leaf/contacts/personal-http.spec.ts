import express from 'express';
import request from 'supertest';
import type { LeafPersonalContactsAuthorize } from '@librechat/data-schemas';
import type { PersonalContact } from 'librechat-data-provider';
import type { PoolClient } from 'pg';
import type { Pool } from 'pg';
import type { AuthContext } from '../foundation/types';
import { createPersonalContactsRouter, type PersonalContactsPermission } from './personal-http';
import { FoundationError } from '../foundation/types';
import { PersonalContactsService } from './personal';

const origin = 'http://localhost:33090';
const owner: AuthContext = {
  tenantId: 'contacts-test-tenant',
  riverUserId: 'synthetic-owner',
  leafUserId: '42',
  sessionId: 'synthetic-session',
};
const contact: PersonalContact = {
  id: 'fd6d2a73-7758-4a46-a87f-c41f7b276f83',
  displayName: 'Lin Shih Wei',
  organization: 'Lian Shun Technology',
  phones: [{ label: 'Mobile', value: '+60 16 415 4938' }],
  emails: [{ value: 'linsw@example.test' }],
  addresses: [],
  websites: [],
  sourceKind: 'business_card',
  relationshipRoles: ['customer'],
  createdAt: '2026-11-17T01:02:03.123Z',
  updatedAt: '2026-11-17T01:02:03.123Z',
};

function appFor(options?: {
  authenticated?: boolean;
  context?: jest.Mock;
  service?: PersonalContactsService;
  authorize?: jest.Mock;
}) {
  const context =
    options?.context ??
    jest.fn(async () => ({
      tenantId: 'contacts-test-tenant',
      riverUserId: 'synthetic-owner',
      leafUserId: '42',
      sessionId: 'synthetic-session',
    }));
  const reportFailure = jest.fn();
  const authorize = options?.authorize ?? jest.fn(async () => {});
  const app = express();
  app.use(express.json());
  app.use(
    '/contacts',
    createPersonalContactsRouter({
      pool: {} as Pool,
      publicOrigin: origin,
      requireAuth(_req, res, next) {
        if (options?.authenticated === false) {
          res.status(401).end();
          return;
        }
        next();
      },
      context,
      authorize,
      reportFailure,
      ...(options?.service ? { service: options.service } : {}),
    }),
  );
  return { app, context, authorize, reportFailure };
}

function serviceStub() {
  const client = {} as PoolClient;
  const authorizeTwice = async (authorize: LeafPersonalContactsAuthorize) => {
    await authorize(client);
    await authorize(client);
  };
  return {
    bootstrap: jest.fn(async () => {}),
    list: jest.fn(async (...args: Parameters<PersonalContactsService['list']>) => {
      await authorizeTwice(args[4]);
      return { items: [contact], nextCursor: 'next-page' };
    }),
    get: jest.fn(async (...args: Parameters<PersonalContactsService['get']>) => {
      await authorizeTwice(args[2]);
      return contact;
    }),
    getSourceImage: jest.fn(
      async (...args: Parameters<PersonalContactsService['getSourceImage']>) => {
        await authorizeTwice(args[2]);
        return { mimeType: 'image/jpeg' as const, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) };
      },
    ),
    create: jest.fn(async (...args: Parameters<PersonalContactsService['create']>) => {
      await authorizeTwice(args[2]);
      return contact;
    }),
    update: jest.fn(async (...args: Parameters<PersonalContactsService['update']>) => {
      await authorizeTwice(args[3]);
      return { ...contact, organization: 'Updated Company' };
    }),
    delete: jest.fn(async (...args: Parameters<PersonalContactsService['delete']>) => {
      await authorizeTwice(args[2]);
    }),
    duplicateCheck: jest.fn(
      async (...args: Parameters<PersonalContactsService['duplicateCheck']>) => {
        await authorizeTwice(args[2]);
        return [
          { id: contact.id, displayName: contact.displayName, matchedFields: ['email'] as const },
        ];
      },
    ),
  };
}

describe('Personal Contacts HTTP boundary', () => {
  test('sets no-store before unauthenticated response and does not resolve an owner', async () => {
    const { app, context } = appFor({ authenticated: false });
    const response = await request(app).get('/contacts/personal').expect(401);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(context).not.toHaveBeenCalled();
  });

  test('rejects cross-origin and request-supplied owner query before resolving context', async () => {
    const { app, context, reportFailure } = appFor();
    await request(app)
      .post('/contacts/personal')
      .set('Origin', 'https://attacker.example')
      .send({ displayName: 'Injected', sourceKind: 'manual' })
      .expect(403);
    await request(app).get('/contacts/personal?tenantId=attacker').expect(400);
    expect(context).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith('ORIGIN_REJECTED');
  });

  test('rejects body-supplied owner query parameters before storage initialization', async () => {
    const context = jest.fn(async () => ({
      tenantId: 'contacts-test-tenant',
      riverUserId: 'synthetic-owner',
      leafUserId: '42',
      sessionId: 'synthetic-session',
    }));
    const { app, reportFailure } = appFor({ context });
    await request(app)
      .post('/contacts/personal/duplicate-check?tenantId=attacker')
      .set('Origin', origin)
      .send({ phones: [{ value: '+60123456789' }] })
      .expect(400);
    expect(context).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith('CONTACTS_PERSONAL_REQUEST_INVALID');
  });

  test('lists, reads and suggests duplicates using only the authenticated owner scope', async () => {
    const service = serviceStub();
    const { app, context, authorize, reportFailure } = appFor({ service: service as never });
    await request(app)
      .get('/contacts/personal?search=Lin&limit=1')
      .expect(200, { items: [contact], nextCursor: 'next-page' });
    await request(app).get(`/contacts/personal/${contact.id}`).expect(200, contact);
    await request(app)
      .post('/contacts/personal/duplicate-check')
      .set('Origin', origin)
      .send({ emails: [{ value: 'linsw@example.test' }] })
      .expect(200, {
        matches: [{ id: contact.id, displayName: contact.displayName, matchedFields: ['email'] }],
      });
    expect(service.list).toHaveBeenCalledWith(owner, 'Lin', 1, undefined, expect.any(Function));
    expect(service.get).toHaveBeenCalledWith(owner, contact.id, expect.any(Function));
    expect(service.duplicateCheck).toHaveBeenCalledWith(
      owner,
      { emails: [{ value: 'linsw@example.test' }] },
      expect.any(Function),
    );
    expect(authorize).toHaveBeenCalledTimes(6);
    expect(authorize.mock.calls.map((call) => call[3])).toEqual(Array(6).fill('read'));
    expect(context).toHaveBeenCalledTimes(9);
  });

  test('serves the stored card photo through the authenticated, owner-authorized no-store route', async () => {
    const service = serviceStub();
    const { app, context, authorize } = appFor({ service: service as never });
    const response = await request(app)
      .get(`/contacts/personal/${contact.id}/source-image`)
      .expect(200);

    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.body).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    expect(service.getSourceImage).toHaveBeenCalledWith(owner, contact.id, expect.any(Function));
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(authorize.mock.calls.map((call) => call[3])).toEqual(['read', 'read']);
    expect(context).toHaveBeenCalledTimes(3);
  });

  test('creates, updates and deletes with owner-scoped write authorization rechecked around the transaction', async () => {
    const service = serviceStub();
    const { app, context, authorize } = appFor({ service: service as never });
    const input = {
      displayName: contact.displayName,
      sourceKind: 'business_card',
      relationshipRoles: ['customer'],
    };
    await request(app)
      .post('/contacts/personal')
      .set('Origin', origin)
      .send(input)
      .expect(200, contact);
    await request(app)
      .patch(`/contacts/personal/${contact.id}`)
      .set('Origin', origin)
      .send({ organization: 'Updated Company' })
      .expect(200, { ...contact, organization: 'Updated Company' });
    await request(app)
      .delete(`/contacts/personal/${contact.id}`)
      .set('Origin', origin)
      .expect(200, { deleted: true });
    expect(service.create).toHaveBeenCalledWith(owner, input, expect.any(Function));
    expect(service.update).toHaveBeenCalledWith(
      owner,
      contact.id,
      { organization: 'Updated Company' },
      expect.any(Function),
    );
    expect(service.delete).toHaveBeenCalledWith(owner, contact.id, expect.any(Function));
    expect(authorize).toHaveBeenCalledTimes(6);
    expect(authorize.mock.calls.map((call) => call[3])).toEqual([
      'create',
      'create',
      'update',
      'update',
      'delete',
      'delete',
    ] satisfies PersonalContactsPermission[]);
    expect(context).toHaveBeenCalledTimes(9);
  });

  test('enforces feature permissions again inside the transaction boundary', async () => {
    const service = serviceStub();
    const authorize = jest.fn(
      async (_req: unknown, _owner: unknown, _client: unknown, permission: string) => {
        if (permission === 'create') throw new FoundationError('LEAF_FEATURE_DENIED');
      },
    );
    const { app, reportFailure } = appFor({ service: service as never, authorize });
    await request(app)
      .post('/contacts/personal')
      .set('Origin', origin)
      .send({ displayName: 'Denied', sourceKind: 'manual' })
      .expect(403, { success: false, error_code: 'LEAF_FEATURE_DENIED', write_allowed: false });
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledWith('LEAF_FEATURE_DENIED');
  });
});
