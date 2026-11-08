import { companyDataQueryCapabilityId, createCompanyDataCapabilityResolver } from './capability';
import { FoundationError } from '../foundation/types';

describe('Company Data capability resolver', () => {
  test('requires a valid selected Group before authorizing access', async () => {
    const authorizeRead = jest.fn(async () => {});
    const resolve = createCompanyDataCapabilityResolver(authorizeRead);

    await expect(resolve('0')).rejects.toMatchObject<Partial<FoundationError>>({
      code: 'INVALID_WIKI_GROUP',
    });
    await expect(resolve('764x')).rejects.toMatchObject<Partial<FoundationError>>({
      code: 'INVALID_WIKI_GROUP',
    });
    expect(authorizeRead).not.toHaveBeenCalled();
  });

  test('revalidates the selected Group on every resolution', async () => {
    const authorizeRead = jest.fn(async (_groupId: string) => {});
    const resolve = createCompanyDataCapabilityResolver(authorizeRead);

    const first = await resolve('764');
    const second = await resolve('764');

    expect(authorizeRead).toHaveBeenNthCalledWith(1, '764');
    expect(authorizeRead).toHaveBeenNthCalledWith(2, '764');
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      id: companyDataQueryCapabilityId,
      query: {
        tool: 'leaf_query_local_work_sql',
        groupId: '764',
        sources: ['company_data'],
      },
      access: { permission: 'LEAF_WIKI READ', scope: 'selected_group' },
    });
    expect(first.tables.map(({ name }) => name)).toEqual([
      'application_form_catalog',
      'application_form_definitions',
      'application_form_submissions',
      'company_profiles',
      'vendor_contacts',
    ]);
  });

  test('does not return a capability when authorization fails', async () => {
    const denied = new FoundationError('LEAF_PERMISSION_DENIED');
    const authorizeRead = jest.fn(async () => {
      throw denied;
    });
    const resolve = createCompanyDataCapabilityResolver(authorizeRead);

    await expect(resolve('764')).rejects.toBe(denied);
    expect(authorizeRead).toHaveBeenCalledWith('764');
  });
});
