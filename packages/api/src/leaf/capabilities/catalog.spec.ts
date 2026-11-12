import type { CapabilityResolutionContext, CapabilityResolver } from './catalog';
import { createCapabilityHub, resolveRegisteredCapability } from './catalog';

const descriptor = { id: 'rc.example.send', revision: 1, source: 'example' };

test('passes fresh host authorization to registered resolver for each call', async () => {
  const authorize = jest.fn();
  const context: CapabilityResolutionContext = { authorize };
  const resolver = jest.fn(async (_group: string, supplied?: CapabilityResolutionContext) => {
    await supplied?.authorize?.();
    return descriptor;
  });
  const registry = new Map<string, CapabilityResolver>([[descriptor.id, resolver]]);
  await resolveRegisteredCapability(registry, '764', descriptor.id, context);
  await resolveRegisteredCapability(registry, '764', descriptor.id, context);
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(resolver).toHaveBeenCalledWith('764', context);
});

test('rejects missing and mismatched registration and propagates authorization denial', async () => {
  const registry = new Map<string, CapabilityResolver>();
  await expect(resolveRegisteredCapability(registry, '764', descriptor.id)).rejects.toMatchObject({
    code: 'CAPABILITY_HUB_NOT_AVAILABLE',
  });
  registry.set(descriptor.id, async () => ({ ...descriptor, id: 'other' }));
  await expect(resolveRegisteredCapability(registry, '764', descriptor.id)).rejects.toMatchObject({
    code: 'CAPABILITY_HUB_NOT_AVAILABLE',
  });
  const denied = new Error('denied');
  registry.set(descriptor.id, async () => {
    throw denied;
  });
  await expect(resolveRegisteredCapability(registry, '764', descriptor.id)).rejects.toBe(denied);
});

test('rejects a resolver removed while authorization is pending', async () => {
  const registry = new Map<string, CapabilityResolver>();
  registry.set(descriptor.id, async () => {
    registry.delete(descriptor.id);
    return descriptor;
  });
  await expect(resolveRegisteredCapability(registry, '764', descriptor.id)).rejects.toMatchObject({
    code: 'CAPABILITY_HUB_NOT_AVAILABLE',
  });
});

test('existing discovery still returns the registered result', async () => {
  const validate = jest.fn();
  const registry = new Map<string, CapabilityResolver>([[descriptor.id, async () => descriptor]]);
  const hub = createCapabilityHub(registry, validate);
  await expect(hub('764', descriptor.id)).resolves.toEqual(descriptor);
  await expect(hub('764', 'list')).resolves.toEqual({
    capabilities: [{ id: descriptor.id, revision: 1 }],
  });
});
