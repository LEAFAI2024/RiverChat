import type { Request } from 'express';
import type { AuditLogMethods } from '@librechat/data-schemas';
import { SystemCapabilities } from '@librechat/data-schemas';
import type { AuthContext } from '../foundation/types';
import {
  createAdministrativeHandoffControls,
  createAdministrativeHandoffListControls,
} from './admin';

const actor: AuthContext = {
  tenantId: 'tenant-one',
  riverUserId: '507f1f77bcf86cd799439011',
  leafUserId: '11',
  sessionId: 'session-one',
};
const sourcePayload = JSON.stringify({
  item: {
    id_work_order: 1164,
    id_group: 764,
    title: 'Synthetic inspection',
    status: 'pending',
    priority: 'normal',
    created_by_name: 'System',
    content: 'Synthetic source only',
    entry_date: '2026-10-22 09:00:00',
  },
});

function fixture() {
  const hasCapability = jest.fn(async () => true);
  const readExactForSystem = jest.fn(async () => ({
    requestedGroupId: '764',
    requestedWorkOrderId: '1164',
    sourceGroupId: 764,
    sourceWorkOrderId: 1164,
    sourceIdentity: 'pms:764:1164',
    sourceTool: 'get_work_orders' as const,
    sourcePayload,
    sourceReadAt: new Date('2026-10-22T09:00:00.000Z'),
  }));
  const recordAuditEntry = jest.fn<
    ReturnType<AuditLogMethods['recordAuditEntry']>,
    Parameters<AuditLogMethods['recordAuditEntry']>
  >();
  const controls = createAdministrativeHandoffControls({
    tenantId: actor.tenantId,
    hasCapability,
    reader: { readExactForSystem },
    audit: { recordAuditEntry },
  })({
    user: { id: actor.riverUserId, role: 'ADMIN', tenantId: actor.tenantId, provider: 'leaf' },
  } as unknown as Request);
  return { controls, hasCapability, readExactForSystem, recordAuditEntry };
}

it('binds a tenant-wide admin grant to an exact official source read', async () => {
  const f = fixture();
  await expect(f.controls.authorize(actor, '764', '1164')).resolves.toBe(true);
  expect(f.hasCapability).toHaveBeenCalledWith(
    expect.objectContaining({ id: actor.riverUserId, tenantId: actor.tenantId }),
    SystemCapabilities.ACCESS_ADMIN,
  );
  const source = await f.controls.readSource(actor, '764', '1164');
  expect(source).toMatchObject({
    tenantId: actor.tenantId,
    detail: {
      groupId: '764',
      completeness: 'full',
      order: { id: 1164, groupId: '764', content: 'Synthetic source only' },
    },
  });
  expect(f.readExactForSystem).toHaveBeenCalledWith('764', 1164);
});

it('denies an actor from another tenant without querying the grant', async () => {
  const f = fixture();
  await expect(
    f.controls.authorize({ ...actor, tenantId: 'tenant-two' }, '764', '1164'),
  ).resolves.toBe(false);
  expect(f.hasCapability).not.toHaveBeenCalled();
  expect(f.readExactForSystem).not.toHaveBeenCalled();
});

it('allows a tenant administrator to inspect a Group without ordinary membership', async () => {
  const f = fixture();
  await expect(f.controls.authorize(actor, '772', '1164')).resolves.toBe(true);
  expect(f.readExactForSystem).not.toHaveBeenCalled();
});

it('denies a revoked grant on a later read', async () => {
  const f = fixture();
  await expect(f.controls.authorize(actor, '764', '1164')).resolves.toBe(true);
  f.hasCapability.mockResolvedValueOnce(false);
  await expect(f.controls.authorize(actor, '764', '1164')).resolves.toBe(false);
  expect(f.hasCapability).toHaveBeenCalledTimes(2);
  expect(f.readExactForSystem).not.toHaveBeenCalled();
});

it('does not check grants or source for a different authenticated user', async () => {
  const f = fixture();
  const controls = createAdministrativeHandoffControls({
    tenantId: actor.tenantId,
    hasCapability: f.hasCapability,
    reader: { readExactForSystem: f.readExactForSystem },
    audit: { recordAuditEntry: f.recordAuditEntry },
  })({
    user: {
      id: '507f1f77bcf86cd799439022',
      role: 'ADMIN',
      tenantId: actor.tenantId,
      provider: 'leaf',
    },
  } as unknown as Request);
  await expect(controls.authorize(actor, '764', '1164')).resolves.toBe(false);
  expect(f.hasCapability).not.toHaveBeenCalled();
  expect(f.readExactForSystem).not.toHaveBeenCalled();
});

it('rejects a source capture for another Group or Work Order', async () => {
  const f = fixture();
  f.readExactForSystem.mockResolvedValueOnce({
    requestedGroupId: '764',
    requestedWorkOrderId: '1164',
    sourceGroupId: 772,
    sourceWorkOrderId: 1164,
    sourceIdentity: 'pms:764:1164',
    sourceTool: 'get_work_orders' as const,
    sourcePayload,
    sourceReadAt: new Date('2026-10-22T09:00:00.000Z'),
  });
  f.readExactForSystem.mockClear();
  await expect(f.controls.readSource(actor, '764', '1164')).rejects.toThrow(
    'WORK_HANDOFF_SOURCE_UNAVAILABLE',
  );
  expect(f.recordAuditEntry).not.toHaveBeenCalled();
});

it('rechecks the tenant administrator grant for each discovery request', async () => {
  const f = fixture();
  const request = {
    user: { id: actor.riverUserId, role: 'ADMIN', tenantId: actor.tenantId, provider: 'leaf' },
  } as unknown as Request;
  const controls = createAdministrativeHandoffListControls({
    tenantId: actor.tenantId,
    hasCapability: f.hasCapability,
    audit: { recordAuditEntry: f.recordAuditEntry },
  })(request);
  await expect(controls.authorize(actor)).resolves.toBe(true);
  f.hasCapability.mockResolvedValueOnce(false);
  await expect(controls.authorize(actor)).resolves.toBe(false);
  await expect(controls.authorize({ ...actor, tenantId: 'tenant-two' })).resolves.toBe(false);
  expect(f.hasCapability).toHaveBeenCalledTimes(2);
  expect(f.readExactForSystem).not.toHaveBeenCalled();
});
