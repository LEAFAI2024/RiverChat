import type { SqlValue } from './types';
import { LeafFoundation } from './service';
import { FoundationError } from './types';
import { accessFixture } from './fixtures';

const scope = {
  tenantId: 'tenant-a',
  userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  leafUserId: 'leaf-user-a',
  groupId: '764',
};

function setup(input: { member?: boolean; accessError?: Error } = {}) {
  const statements: string[] = [];
  const payload = accessFixture(scope.leafUserId, scope.groupId);
  const getUserAccess = jest.fn(async () => {
    if (input.accessError) throw input.accessError;
    return payload;
  });
  const connection = {
    query: jest.fn(async (sql: string, values?: SqlValue[]) => {
      statements.push(sql);
      if (sql.includes('SELECT i.leaf_user_id')) {
        expect(values).toEqual([scope.tenantId, scope.userId, scope.leafUserId, scope.groupId]);
        return { rows: input.member === false ? [] : [{ leaf_user_id: scope.leafUserId }] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const foundation = new LeafFoundation({
    pool: { connect: jest.fn(async () => connection) } as never,
    accessClient: { getUserAccess },
  });
  return { foundation, connection, statements, getUserAccess };
}

describe('Project Assistant assignment membership verification', () => {
  it('requires exact tenant, RiverChat User, LEAF User, Project, active membership, and live AccessRight', async () => {
    const { foundation, connection, statements, getUserAccess } = setup();

    await expect(
      foundation.verifyUserGroupAccessReadOnly(
        { tenantId: scope.tenantId, userId: scope.userId, leafUserId: scope.leafUserId },
        scope.groupId,
      ),
    ).resolves.toBe(true);

    expect(getUserAccess).toHaveBeenCalledWith(scope.leafUserId, scope.groupId);
    expect(statements[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(statements.filter((sql) => sql.includes('SELECT i.leaf_user_id'))).toHaveLength(2);
    expect(statements.some((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
    expect(connection.release).toHaveBeenCalledTimes(2);
  });

  it('denies missing membership without calling AccessRight', async () => {
    const { foundation, getUserAccess, statements } = setup({ member: false });

    await expect(
      foundation.verifyUserGroupAccessReadOnly(
        { tenantId: scope.tenantId, userId: scope.userId, leafUserId: scope.leafUserId },
        scope.groupId,
      ),
    ).resolves.toBe(false);

    expect(getUserAccess).not.toHaveBeenCalled();
    expect(statements.some((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
  });

  it('denies missing live AccessRight without revoking or rewriting membership data', async () => {
    const { foundation, getUserAccess, statements } = setup({
      accessError: new FoundationError('ACCESS_NO_GROUP_ACCESS'),
    });

    await expect(
      foundation.verifyUserGroupAccessReadOnly(
        { tenantId: scope.tenantId, userId: scope.userId, leafUserId: scope.leafUserId },
        scope.groupId,
      ),
    ).resolves.toBe(false);

    expect(getUserAccess).toHaveBeenCalledWith(scope.leafUserId, scope.groupId);
    expect(statements.some((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
  });

  it('fails closed when live AccessRight is unavailable', async () => {
    const { foundation } = setup({ accessError: new Error('AccessRight unavailable') });

    await expect(
      foundation.verifyUserGroupAccessReadOnly(
        { tenantId: scope.tenantId, userId: scope.userId, leafUserId: scope.leafUserId },
        scope.groupId,
      ),
    ).rejects.toThrow('AccessRight unavailable');
  });
});
