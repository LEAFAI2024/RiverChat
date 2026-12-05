import { tenantStorage } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createNativeNamespaceTenantMiddleware } from '../../middleware/native';
import { createLeafNamespaceResolverBinding } from './namespaceBinding';

describe('registered LEAF namespace resolver binding', () => {
  it('fails closed before binding and preserves the reader result and failure', async () => {
    const principal = { nativeUserId: 'user', provider: 'leaf' };
    const binding = createLeafNamespaceResolverBinding();
    await expect(binding.resolve(principal)).rejects.toThrow('NATIVE_SCOPE_RESOLVER_UNAVAILABLE');
    const reader = jest.fn().mockResolvedValue({ kind: 'tenant', tenantId: 'scope' });
    binding.bind(reader);
    await expect(binding.resolve(principal)).resolves.toEqual({
      kind: 'tenant',
      tenantId: 'scope',
    });
    expect(reader).toHaveBeenCalledWith(principal);
    reader.mockRejectedValue(new Error('DB_UNAVAILABLE'));
    await expect(binding.resolve(principal)).rejects.toThrow('DB_UNAVAILABLE');
  });

  it('passes the bound DB scope through the real tenant middleware and rejects reader failure', async () => {
    const principal = {
      id: 'a'.repeat(24),
      provider: 'leaf',
      idOnTheSource: 'subject',
      tenantId: 'identity-tenant',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    const reader = jest.fn().mockResolvedValue({ kind: 'tenant', tenantId: 'content-tenant' });
    const binding = createLeafNamespaceResolverBinding();
    binding.bind(reader);
    const middleware = createNativeNamespaceTenantMiddleware({
      businessTenantId: 'business',
      loadConfig: async () => ({}),
      readAuthority: async () => new Uint8Array(),
      resolveRegisteredNamespace: binding.resolve,
    });
    const request = { headers: {}, user: principal } as unknown as Request;
    const run = () =>
      new Promise<{ status: number; context?: unknown }>((resolve, reject) => {
        const response = {
          headersSent: false,
          status: (status: number) => ({ json: () => resolve({ status }) }),
        } as unknown as Response;
        middleware(request, response, (error?: unknown) => {
          if (error) return reject(error);
          resolve({ status: 200, context: tenantStorage.getStore() });
        });
      });
    const result = await run();
    expect(result.status).toBe(200);
    expect(result.context).toEqual(
      expect.objectContaining({ nativeDataScope: { kind: 'tenant', tenantId: 'content-tenant' } }),
    );
    expect(reader).toHaveBeenCalledWith(expect.objectContaining({ provider: 'leaf' }));
    reader.mockRejectedValue(new Error('DB_UNAVAILABLE'));
    expect((await run()).status).toBe(503);
  });
});
