import type { Request } from 'express';
import {
  createLeafPrivateEmailActorResolver,
  createLeafPrivateEmailSessionCheck,
} from './leafActor';
import { FoundationError } from '../foundation/types';
import { createPrivateEmailReader } from './private';
import { LEAF_SESSION_COOKIE } from '../login/http';

const sessionId = 'a'.repeat(64);
const principal = {
  _id: 'native-user',
  provider: 'leaf',
  tenantId: 'tenant-a',
  idOnTheSource: 'leaf-user',
};
const verified = {
  tenantId: 'tenant-a',
  riverUserId: 'native-user',
  leafUserId: 'leaf-user',
  sessionId,
};
const request = (user: Omit<typeof principal, 'tenantId'> & { tenantId?: string } = principal) =>
  ({ user: { ...user }, cookies: { [LEAF_SESSION_COOKIE]: sessionId } }) as unknown as Request;

it('binds human email identity to the native principal and verified LEAF session', async () => {
  const context = jest.fn().mockResolvedValue(verified);
  const actor = await createLeafPrivateEmailActorResolver({ context })(request());
  expect(actor).toEqual({
    userId: 'native-user',
    tenantId: 'tenant-a',
    sessionId,
    surface: 'human',
    projectId: null,
  });
  expect(context).toHaveBeenCalledWith('native-user', sessionId);
});

it('denies mismatched or changed principal and never trusts request body identity', async () => {
  const req = request();
  const context = jest.fn().mockImplementation(async () => {
    Object.assign(req.user ?? {}, { tenantId: 'other' });
    return verified;
  });
  await expect(createLeafPrivateEmailActorResolver({ context })(req)).rejects.toMatchObject({
    code: 'SESSION_INVALID',
  });
  const wrong = jest.fn().mockResolvedValue({ ...verified, leafUserId: 'other' });
  await expect(
    createLeafPrivateEmailActorResolver({ context: wrong })(request()),
  ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
});

it('uses the verified tenant for a legacy LEAF account without a native tenant field', async () => {
  const req = request({
    _id: principal._id,
    provider: principal.provider,
    idOnTheSource: principal.idOnTheSource,
  });
  const nativeUser = Object.freeze(req.user);
  await expect(
    createLeafPrivateEmailActorResolver({ context: async () => verified })(req),
  ).resolves.toMatchObject({ userId: 'native-user', tenantId: 'tenant-a' });
  expect(req.user).toBe(nativeUser);
  expect(req.user).not.toHaveProperty('tenantId');
});

it('denies missing sessions and non-LEAF principals', async () => {
  const context = jest.fn().mockResolvedValue(verified);
  const req = request();
  req.cookies = {};
  await expect(createLeafPrivateEmailActorResolver({ context })(req)).rejects.toMatchObject({
    code: 'SESSION_INVALID',
  });
  const other = request();
  Object.assign(other.user ?? {}, { provider: 'local' });
  await expect(createLeafPrivateEmailActorResolver({ context })(other)).rejects.toMatchObject({
    code: 'SESSION_INVALID',
  });
  expect(context).not.toHaveBeenCalled();
});

it('rechecks live session revocation and propagates database failure', async () => {
  const context = jest
    .fn()
    .mockResolvedValueOnce(verified)
    .mockRejectedValueOnce(new FoundationError('SESSION_INVALID'))
    .mockRejectedValueOnce(new Error('synthetic database outage'));
  const check = createLeafPrivateEmailSessionCheck({ context });
  const actor = {
    tenantId: 'tenant-a',
    userId: 'native-user',
    sessionId,
    surface: 'human' as const,
    projectId: null,
  };
  await expect(check(actor)).resolves.toBe(true);
  await expect(check(actor)).resolves.toBe(false);
  await expect(check(actor)).rejects.toThrow('synthetic database outage');
});

it('withholds a provider result if the LEAF session is revoked during the read', async () => {
  const context = jest
    .fn()
    .mockResolvedValueOnce(verified)
    .mockResolvedValueOnce(verified)
    .mockRejectedValueOnce(new FoundationError('SESSION_INVALID'));
  const actor = await createLeafPrivateEmailActorResolver({ context })(request());
  const readMailbox = jest.fn().mockResolvedValue({ folders: ['INBOX'] });
  const read = createPrivateEmailReader({
    isSessionValid: createLeafPrivateEmailSessionCheck({ context }),
    canReadEmail: async () => true,
    isProjectAllowed: async () => false,
    isPrivateContext: async () => false,
    findMailbox: async () => ({
      id: 'mailbox',
      tenantId: actor.tenantId,
      ownerUserId: actor.userId,
      active: true,
      revision: 1,
    }),
    readMailbox,
  });
  await expect(read(actor, 'mailbox', { operation: 'folders' })).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_ACCESS_DENIED' },
  });
  expect(readMailbox).toHaveBeenCalledTimes(1);
});
