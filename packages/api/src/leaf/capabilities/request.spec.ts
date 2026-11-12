import type { CapabilityResolutionContext } from './catalog';
import type { CapabilityRequestLocals } from './request';
import { installRequestCapabilityScope, requireRequestCapabilityScope } from './request';
import { registerOutboundCapability } from './outbound';
import { FoundationError } from '../foundation/types';

const id = 'rc.email.message.send';
const descriptor = { id, revision: 1, source: 'test' };
const validateGroup = (groupId: string) => {
  if (groupId !== 'group') throw new FoundationError('GROUP_NOT_AUTHORIZED');
};

it('shares late request registration between discovery and outbound checks, and rechecks permission', async () => {
  const locals: CapabilityRequestLocals = {};
  const scope = installRequestCapabilityScope(locals, validateGroup);
  const check = requireRequestCapabilityScope(locals).outbound(id);
  const resolver = jest.fn(async () => descriptor);
  registerOutboundCapability(scope.resolvers, id, resolver);
  expect(await scope.hub('group', id)).toEqual(descriptor);
  await expect(check('group')).resolves.toBeUndefined();
  resolver.mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'));
  await expect(check('group')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(resolver).toHaveBeenCalledTimes(3);
});

it('isolates requests and fails closed for missing registry and mismatched group', async () => {
  const first: CapabilityRequestLocals = {};
  const second: CapabilityRequestLocals = {};
  const firstScope = installRequestCapabilityScope(first, validateGroup);
  const secondScope = installRequestCapabilityScope(second, validateGroup);
  registerOutboundCapability(firstScope.resolvers, id, async () => descriptor);
  await expect(secondScope.outbound(id)('group')).rejects.toMatchObject({
    code: 'CAPABILITY_HUB_NOT_AVAILABLE',
  });
  await expect(firstScope.outbound(id)('other')).rejects.toMatchObject({
    code: 'GROUP_NOT_AUTHORIZED',
  });
  expect(() => requireRequestCapabilityScope({})).toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
});

it('refuses to replace legacy fields or permit a changed map or Hub', () => {
  const legacyMap = new Map();
  const legacy: CapabilityRequestLocals = { leafCapabilityResolvers: legacyMap };
  expect(() => installRequestCapabilityScope(legacy, validateGroup)).toThrow(
    'CAPABILITY_HUB_ALREADY_INSTALLED',
  );
  expect(legacy.leafCapabilityResolvers).toBe(legacyMap);
  const locals: CapabilityRequestLocals = {};
  const scope = installRequestCapabilityScope(locals, validateGroup);
  expect(() => installRequestCapabilityScope(locals, validateGroup)).toThrow(
    'CAPABILITY_HUB_ALREADY_INSTALLED',
  );
  locals.leafCapabilityResolvers = new Map();
  expect(() => requireRequestCapabilityScope(locals)).toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
  locals.leafCapabilityResolvers = scope.resolvers;
  locals.leafCapabilityHubPort = async () => ({});
  expect(() => requireRequestCapabilityScope(locals)).toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
});

it('rejects an already-created outbound check after the request registry is replaced', async () => {
  const locals: CapabilityRequestLocals = {};
  const scope = installRequestCapabilityScope(locals, validateGroup);
  registerOutboundCapability(scope.resolvers, id, async () => descriptor);
  const check = scope.outbound(id);
  await expect(check('group')).resolves.toBeUndefined();
  locals.leafCapabilityResolvers = new Map();
  await expect(check('group')).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
});

it.each(['before', 'during'] as const)(
  'rejects discovery if its request scope changes %s resolution',
  async (change) => {
    const locals: CapabilityRequestLocals = {};
    const scope = installRequestCapabilityScope(locals, validateGroup);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    registerOutboundCapability(scope.resolvers, id, async () => {
      await pending;
      return descriptor;
    });
    if (change === 'before') locals.leafCapabilityResolvers = new Map();
    const discovery = scope.hub('group', id);
    if (change === 'during') locals.leafCapabilityResolvers = new Map();
    release();
    await expect(discovery).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
  },
);

it('does not return a capability list after the request scope changes during discovery', async () => {
  const locals: CapabilityRequestLocals = {};
  const scope = installRequestCapabilityScope(locals, validateGroup);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  registerOutboundCapability(scope.resolvers, id, async () => {
    await pending;
    return descriptor;
  });
  const discovery = scope.hub('group', 'list');
  locals.leafCapabilityScope = undefined;
  release();
  await expect(discovery).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
});

it.each(['resolver', 'scope'] as const)(
  'rejects when the %s changes while capability authorization is pending',
  async (changed) => {
    const locals: CapabilityRequestLocals = {};
    const scope = installRequestCapabilityScope(locals, validateGroup);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    registerOutboundCapability(scope.resolvers, id, async () => {
      await pending;
      return descriptor;
    });
    const checking = scope.outbound(id)('group');
    if (changed === 'resolver') {
      scope.resolvers.set(id, async () => descriptor);
    } else {
      locals.leafCapabilityResolvers = new Map();
    }
    release();
    await expect(checking).rejects.toMatchObject({ code: 'CAPABILITY_HUB_NOT_AVAILABLE' });
  },
);

it('passes the current transaction authorization callback on each check without caching it', async () => {
  const locals: CapabilityRequestLocals = {};
  const scope = installRequestCapabilityScope(locals, validateGroup);
  const owner = {
    tenantId: 'tenant',
    riverUserId: 'user',
    leafUserId: 'leaf',
    sessionId: 'session',
  };
  const fresh = jest.fn().mockResolvedValue(owner);
  const revoked = jest.fn().mockRejectedValue(new FoundationError('SESSION_INVALID'));
  const resolver = jest.fn(async (_groupId: string, context?: CapabilityResolutionContext) => {
    if (!context?.authorize) throw new FoundationError('PERMISSION_DENIED');
    await context.authorize();
    return descriptor;
  });
  registerOutboundCapability(scope.resolvers, id, resolver);
  const check = scope.outbound(id);
  await expect(check('group', { authorize: fresh })).resolves.toBeUndefined();
  await expect(check('group', { authorize: revoked })).rejects.toMatchObject({
    code: 'SESSION_INVALID',
  });
  await expect(check('group')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(fresh).toHaveBeenCalledTimes(1);
  expect(revoked).toHaveBeenCalledTimes(1);
});
