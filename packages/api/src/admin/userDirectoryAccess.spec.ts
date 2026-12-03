import { createUserDirectoryAccess } from './userDirectoryAccess';
import type { AdministrationAccess } from '@librechat/data-schemas';

const actor = '507f1f77bcf86cd799439011';
const member = '507f1f77bcf86cd799439012';
const companyMember = '507f1f77bcf86cd799439014';
const project = {
  tenantId: 'business-a',
  scopeType: 'project' as const,
  scopeId: 'native-project',
  active: true,
  revision: 1,
};
const access: AdministrationAccess = {
  userId: actor,
  ownerUserId: '507f1f77bcf86cd799439013',
  policyRevision: 1,
  isOwner: false,
  assignments: [project],
};
const setup = (authority = access) => {
  const readAdministrationAccess = jest.fn().mockResolvedValue(authority);
  const listProjectMemberUserIds = jest.fn().mockResolvedValue([member, actor, member]);
  const listCompanyMemberUserIds = jest.fn().mockResolvedValue([companyMember]);
  return {
    readAdministrationAccess,
    listProjectMemberUserIds,
    listCompanyMemberUserIds,
    resolve: createUserDirectoryAccess({
      readAdministrationAccess,
      listProjectMemberUserIds,
      listCompanyMemberUserIds,
    }),
  };
};

it('uses fresh authority and exact native User IDs, without making a member an administrator', async () => {
  const test = setup();
  expect(await test.resolve(actor)).toEqual([actor, member]);
  expect(test.readAdministrationAccess).toHaveBeenCalledWith(actor);
  expect(test.listProjectMemberUserIds).toHaveBeenCalledWith([project]);
});
it('reserves unbounded directory access for the DB Owner', async () => {
  const test = setup({ ...access, isOwner: true });
  expect(await test.resolve(actor)).toBeNull();
  expect(test.listProjectMemberUserIds).not.toHaveBeenCalled();
});
it('refuses a revoked or missing administration assignment', async () => {
  const test = setup({ ...access, assignments: [{ ...project, active: false }] });
  await expect(test.resolve(actor)).rejects.toThrow('USER_DIRECTORY_SCOPE_REQUIRED');
  expect(test.listProjectMemberUserIds).not.toHaveBeenCalled();
});
it('reads company affiliates separately from management assignments and native Project membership', async () => {
  const test = setup({ ...access, assignments: [{ ...project, scopeType: 'company' }] });
  expect(await test.resolve(actor)).toEqual([actor, companyMember]);
  expect(test.listProjectMemberUserIds).not.toHaveBeenCalled();
  expect(test.listCompanyMemberUserIds).toHaveBeenCalledWith([
    { ...project, scopeType: 'company' },
  ]);
  test.listCompanyMemberUserIds.mockResolvedValueOnce([]);
  expect(await test.resolve(actor)).toEqual([actor]);
});
it('unions only verified Company and Project memberships for a mixed administrator', async () => {
  const test = setup({ ...access, assignments: [project, { ...project, scopeType: 'company' }] });
  expect(await test.resolve(actor)).toEqual([actor, member, companyMember]);
});
it('fails closed if the company affiliation store is unavailable', async () => {
  const test = setup({ ...access, assignments: [{ ...project, scopeType: 'company' }] });
  test.listCompanyMemberUserIds.mockRejectedValueOnce(new Error('company SQL unavailable'));
  await expect(test.resolve(actor)).rejects.toThrow('company SQL unavailable');
});
it('fails closed when membership authority is unavailable or returns a non-User ID', async () => {
  const test = setup();
  test.listProjectMemberUserIds.mockRejectedValueOnce(new Error('native SQL unavailable'));
  await expect(test.resolve(actor)).rejects.toThrow('native SQL unavailable');
  test.listProjectMemberUserIds.mockResolvedValueOnce(['whatsapp:123']);
  await expect(test.resolve(actor)).rejects.toThrow('USER_DIRECTORY_ID_INVALID');
});
