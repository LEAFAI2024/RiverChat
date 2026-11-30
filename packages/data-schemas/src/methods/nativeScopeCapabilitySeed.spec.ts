import { PrincipalType, SystemRoles } from 'librechat-data-provider';
import { NativeScopeImportCapabilities, SystemCapabilities } from '../admin/capabilities';
import { createSystemGrantMethods } from './systemGrant';
import { tenantSafeBulkWrite } from '../utils/tenantBulkWrite';

jest.mock('../utils/tenantBulkWrite', () => ({ tenantSafeBulkWrite: jest.fn() }));
jest.mock('../config/winston', () => ({ error: jest.fn(), warn: jest.fn() }));

it('does not seed either privileged migration capability to ADMIN', async () => {
  const model = { modelName: 'SystemGrant' };
  const mongoose = { models: { SystemGrant: model } } as never;
  jest.mocked(tenantSafeBulkWrite).mockResolvedValueOnce({} as never);
  await createSystemGrantMethods(mongoose).seedSystemGrants();
  expect(tenantSafeBulkWrite).toHaveBeenCalledTimes(1);
  const [, operations] = jest.mocked(tenantSafeBulkWrite).mock.calls[0];
  const seeded = operations.map((operation) => {
    const update = (operation as { updateOne?: { filter: { capability: string } } }).updateOne;
    expect(update?.filter).toMatchObject({
      principalType: PrincipalType.ROLE,
      principalId: SystemRoles.ADMIN,
    });
    return update?.filter.capability;
  });
  expect(seeded).toContain(SystemCapabilities.ACCESS_ADMIN);
  expect(seeded).not.toContain(NativeScopeImportCapabilities.REVIEW);
  expect(seeded).not.toContain(NativeScopeImportCapabilities.EXECUTE);
});
