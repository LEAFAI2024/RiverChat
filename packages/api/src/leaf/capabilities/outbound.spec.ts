import type { CapabilityResolver } from './catalog';
import {
  createOutboundCapabilityCheck,
  registerOutboundCapability,
  resolveOutboundLink,
} from './outbound';
import { FoundationError } from '../foundation/types';
import { createCapabilityHub } from './catalog';

const id = 'rc.email.message.send';
const descriptor = { id, revision: 1, source: 'test' };
function fixture() {
  const resolvers = new Map<string, CapabilityResolver>();
  const validateGroup = jest.fn((group: string) => {
    if (group !== 'group') throw new FoundationError('GROUP_NOT_AUTHORIZED');
  });
  const resolver = jest.fn(async () => descriptor);
  const check = createOutboundCapabilityCheck(resolvers, validateGroup, id);
  const hub = createCapabilityHub(resolvers, validateGroup);
  return { resolvers, resolver, validateGroup, check, hub };
}

it('shares the actual Hub registry and checks its request-bound resolver on every use', async () => {
  const { resolvers, resolver, check, hub } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  expect(await hub('group', id)).toEqual(descriptor);
  await expect(check('group')).resolves.toBeUndefined();
  resolver.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
  await expect(check('group')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
  expect(resolver).toHaveBeenCalledTimes(3);
});

it('fails closed when not registered, disabled, unauthorized or wrong group', async () => {
  const { resolvers, resolver, check } = fixture();
  await expect(check('group')).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
  registerOutboundCapability(resolvers, id, resolver);
  await expect(check('other')).rejects.toMatchObject({ code: 'GROUP_NOT_AUTHORIZED' });
  resolver.mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'));
  await expect(check('group')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  resolver.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
  await expect(check('group')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
});

it('does not replace an existing registration or accept a different returned identity', async () => {
  const { resolvers, resolver, check } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  expect(() => registerOutboundCapability(resolvers, id, resolver)).toThrow();
  resolver.mockResolvedValueOnce({ ...descriptor, id: 'other' });
  await expect(check('group')).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
});

it('propagates operational failure instead of treating it as authorization', async () => {
  const { resolvers, resolver, check } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  resolver.mockRejectedValueOnce(new Error('offline'));
  await expect(check('group')).rejects.toThrow('offline');
});

it('forwards server-owned fresh authorization context to the registered resolver', async () => {
  const { resolvers, check } = fixture();
  const context = { authorize: jest.fn(async () => ({}) as never) };
  const resolver = jest.fn(async () => descriptor);
  registerOutboundCapability(resolvers, id, resolver);

  await expect(check('group', context)).resolves.toBeUndefined();
  expect(resolver).toHaveBeenCalledWith('group', context);
});

it('resolves only real authorized draft and sent references', async () => {
  const resolve = jest.fn(
    async (
      _context: string,
      _kind: 'draft' | 'sent' | 'uncertain',
      _ref: string,
    ): Promise<string | null> => '/real',
  );
  const diagnostic = jest.fn();
  expect(
    await resolveOutboundLink({
      context: 'user',
      kind: 'draft',
      reference: 'draft-ref',
      resolve,
      diagnostic,
    }),
  ).toBe('/real');
  resolve.mockResolvedValueOnce(null);
  expect(
    await resolveOutboundLink({
      context: 'other',
      kind: 'sent',
      reference: 'sent-ref',
      resolve,
      diagnostic,
    }),
  ).toBeUndefined();
  expect(
    await resolveOutboundLink({ context: 'user', kind: 'sent', resolve, diagnostic }),
  ).toBeUndefined();
  expect(resolve).toHaveBeenCalledTimes(2);
});

it('records a safe diagnostic if link resolution fails without changing send outcome', async () => {
  const diagnostic = jest.fn();
  const resolve = async (): Promise<string | null> => {
    throw new Error('private content');
  };
  expect(
    await resolveOutboundLink({
      context: 'user',
      kind: 'sent',
      reference: 'ref',
      resolve,
      diagnostic,
    }),
  ).toBeUndefined();
  expect(diagnostic).toHaveBeenCalledWith('OUTBOUND_LINK_LOOKUP_FAILED');
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private content');
});
