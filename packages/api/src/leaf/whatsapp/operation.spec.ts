import type { WhatsAppOperationAccess } from './operation';
import type { WhatsAppBinding } from './types';
import { operationOwner, operationSource, sameOperationAccess } from './operation';

describe('WhatsApp operation identity', () => {
  const binding = {
    tenantId: 'tenant-a', riverUserId: 'storage-owner', accountId: 'account-a',
    storePath: '/test/whatsapp.sqlite',
  } as WhatsAppBinding;
  const access: WhatsAppOperationAccess = {
    actor: { tenantId: 'tenant-a', riverUserId: 'holder' },
    lineId: 'line-a', identityGeneration: 1, gui: true,
    assertAccount: async () => {}, assertChat: async () => {}, messageSender: async () => null,
  };

  it('retains the engine owner and records the assigned actor separately', () => {
    expect(operationOwner(binding, access).riverUserId).toBe('storage-owner');
    expect(JSON.parse(operationSource(binding, access))).toEqual([
      'company-gui-v1', binding.storePath, 'storage-owner', 'line-a', 1, 'holder',
    ]);
  });

  it('rejects a different tenant and invalid identity generation', () => {
    expect(() => operationOwner(binding, { ...access, actor: { ...access.actor, tenantId: 'other' } })).toThrow();
    expect(() => operationOwner(binding, { ...access, identityGeneration: 0 })).toThrow();
  });

  it('does not treat a changed holder or generation as the same access', () => {
    expect(sameOperationAccess(access, { ...access })).toBe(true);
    expect(sameOperationAccess(access, { ...access, actor: { ...access.actor, riverUserId: 'other' } })).toBe(false);
    expect(sameOperationAccess(access, { ...access, identityGeneration: 2 })).toBe(false);
  });
});
