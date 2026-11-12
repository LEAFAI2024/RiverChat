import { registerOutboundCapability, resolveOutboundLink } from './outbound';
import { installRequestCapabilityScope } from './request';
import { FoundationError } from '../foundation/types';

const id = 'rc.email.message.send';
const descriptor = { id, revision: 1, source: 'test' };
function fixture() {
  const validateGroup = jest.fn((group: string) => {
    if (group !== 'group') throw new FoundationError('GROUP_NOT_AUTHORIZED');
  });
  const resolver = jest.fn(async () => descriptor);
  const scope = installRequestCapabilityScope({}, validateGroup);
  const { resolvers, hub } = scope;
  const check = scope.outbound(id);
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
  const { resolvers, resolver, check, hub } = fixture();
  await expect(check('group')).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
  registerOutboundCapability(resolvers, id, resolver);
  await expect(hub('other', id)).rejects.toMatchObject({ code: 'GROUP_NOT_AUTHORIZED' });
  expect(resolver).not.toHaveBeenCalled();
  await expect(check('other')).rejects.toMatchObject({ code: 'GROUP_NOT_AUTHORIZED' });
  resolver.mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'));
  await expect(check('group')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  resolver.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
  await expect(check('group')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
});

it('does not replace an existing registration or accept a different returned identity', async () => {
  const { resolvers, resolver, check } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  const conflictingResolver = jest.fn(async () => ({ ...descriptor, source: 'conflict' }));
  expect(() => registerOutboundCapability(resolvers, id, conflictingResolver)).toThrow();
  expect(resolvers.get(id)).toBe(resolver);
  expect(conflictingResolver).not.toHaveBeenCalled();
  resolver.mockResolvedValueOnce({ ...descriptor, id: 'other' });
  await expect(check('group')).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
});

it('never advertises or resolves a capability under a different registration identity', async () => {
  const { resolvers, resolver, hub } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  resolver.mockResolvedValue({ ...descriptor, id: 'other' });
  await expect(hub('group', id)).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
  await expect(hub('group', 'list')).rejects.toMatchObject({
    code: 'CAPABILITY_HUB_NOT_AVAILABLE',
  });
});

it.each([
  { revision: 0, source: 'test' },
  { revision: -1, source: 'test' },
  { revision: 1.5, source: 'test' },
  { revision: Number.NaN, source: 'test' },
  { revision: 1, source: '' },
  { revision: 1, source: ' test ' },
])('rejects malformed registration metadata before discovery or operation: %j', async (invalid) => {
  const { resolvers, resolver, check, hub } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  resolver.mockResolvedValue({ ...descriptor, ...invalid });
  await expect(hub('group', id)).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
  await expect(check('group')).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
});

it('rejects a resolver replaced while its authorization is in progress', async () => {
  const { resolvers, hub } = fixture();
  let release!: (value: typeof descriptor) => void;
  registerOutboundCapability(
    resolvers,
    id,
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = hub('group', id);
  resolvers.set(id, async () => descriptor);
  release(descriptor);
  await expect(pending).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
});

it('propagates operational failure instead of treating it as authorization', async () => {
  const { resolvers, resolver, check } = fixture();
  registerOutboundCapability(resolvers, id, resolver);
  resolver.mockRejectedValueOnce(new Error('offline'));
  await expect(check('group')).rejects.toThrow('offline');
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
