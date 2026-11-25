import {
  Permissions,
  PermissionTypes,
  leafFeaturePermissionTypes,
  permissionsSchema,
} from './permissions';
import { roleDefaults, SystemRoles } from './roles';

describe('RiverChat feature role permissions', () => {
  it.each(leafFeaturePermissionTypes)('%s fails closed for a missing role block', (type) => {
    expect(permissionsSchema.shape[type].safeParse(undefined).success).toBe(false);
    expect(permissionsSchema.shape[type].parse({})).toEqual({
      USE: false,
      READ: false,
      CREATE: false,
      UPDATE: false,
      DELETE: false,
    });
  });
  it.each([
    PermissionTypes.LEAF_TASKS,
    PermissionTypes.LEAF_WORK_ORDERS,
    PermissionTypes.LEAF_TODOS,
    PermissionTypes.LEAF_NOTEBOOK,
    PermissionTypes.LEAF_WHATSAPP,
    PermissionTypes.LEAF_CONTACTS,
  ])('%s is manageable by ADMIN', (type) => {
    expect(Object.values(roleDefaults[SystemRoles.ADMIN].permissions[type])).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });
  it.each([PermissionTypes.LEAF_CALENDAR, PermissionTypes.LEAF_EMAIL, PermissionTypes.LEAF_MATTER])(
    '%s remains inactive',
    (type) => {
      expect(Object.values(roleDefaults[SystemRoles.ADMIN].permissions[type])).toEqual([
        false,
        false,
        false,
        false,
        false,
      ]);
    },
  );
  it.each(leafFeaturePermissionTypes)('%s preserves explicit role restrictions', (type) => {
    const readOnly = { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false };
    expect(permissionsSchema.shape[type].parse(readOnly)).toEqual(readOnly);
    expect(permissionsSchema.shape[type].safeParse({ [Permissions.READ]: 'true' }).success).toBe(
      false,
    );
  });
});
