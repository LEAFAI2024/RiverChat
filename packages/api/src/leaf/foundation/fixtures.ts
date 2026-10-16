import type { AccessPayload } from './permissions';

/** Synthetic transport fixtures mirror the verified hierarchy; never runtime authority. */
export function accessFixture(userId = '1', groupId = '1'): AccessPayload {
  return {
    user_id: userId,
    group_id: groupId,
    packages: [
      {
        package_id: 7,
        package_code: 'PKG_PMS',
        package_name: 'PMS',
        roles: [{ id: 66, role_code: 'ROLE_COMMUNITY_MANAGER', role_name: 'Community Manager' }],
        modules: [
          {
            id: 398,
            code: 'MODULE__PMS',
            name: 'PMS',
            actions: { disabled: ['submit'] },
            submodules: [
              {
                id: 403,
                code: 'SUBMODULE__PMS__MANAGE_ASSET',
                name: 'Manage Asset',
                actions: { disabled: ['submit'] },
                features: [
                  {
                    id: 493,
                    code: 'FEATURE_DIRECT',
                    name: 'Direct',
                    actions: { disabled: ['submit'] },
                  },
                ],
                categories: [
                  {
                    id: 405,
                    code: 'CATEGORY__PMS__MANAGE_ASSET__ALL_ASSET',
                    name: 'All Asset',
                    actions: { disabled: ['submit'] },
                    features: [
                      {
                        id: 406,
                        code: 'FEATURE__PMS__MANAGE_ASSET__ALL_ASSET__ALL_ASSET',
                        name: 'All Asset',
                        actions: { disabled: ['submit'] },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}
