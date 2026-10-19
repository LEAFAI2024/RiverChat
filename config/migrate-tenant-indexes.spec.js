const originalExitCode = process.exitCode;
const originalAutoIndex = process.env.MONGO_AUTO_INDEX;
const originalAutoCreate = process.env.MONGO_AUTO_CREATE;

function restoreEnvironmentValue(name, value) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

function runMigration({ result, failure, disconnectFailure }) {
  const events = [];
  let resolveExit;
  const exited = new Promise((resolve) => {
    resolveExit = resolve;
  });

  jest.doMock('./maintenance-dispatch', () => jest.fn(() => null));
  jest.doMock('dotenv', () => ({ config: jest.fn() }));
  jest.doMock('mongoose', () => ({
    connection: {},
    disconnect: jest.fn(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      events.push('disconnect');
      if (disconnectFailure) {
        throw disconnectFailure;
      }
    }),
  }));
  jest.doMock('@librechat/data-schemas', () => ({
    migrateTenantIndexes: jest.fn(async () => {
      events.push('migrate');
      if (failure) {
        throw failure;
      }
      return result;
    }),
  }));
  jest.doMock('./connect', () =>
    jest.fn(async () => {
      events.push('connect');
    }),
  );
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process, 'exit').mockImplementation((code) => {
    events.push(`exit:${code}`);
    resolveExit(code);
    return undefined;
  });

  jest.isolateModules(() => {
    require('./migrate-tenant-indexes');
  });

  return { events, exited, errorLog };
}

describe('tenant index migration process exit', () => {
  afterEach(() => {
    process.exitCode = originalExitCode;
    restoreEnvironmentValue('MONGO_AUTO_INDEX', originalAutoIndex);
    restoreEnvironmentValue('MONGO_AUTO_CREATE', originalAutoCreate);
    jest.dontMock('./maintenance-dispatch');
    jest.dontMock('dotenv');
    jest.dontMock('mongoose');
    jest.dontMock('@librechat/data-schemas');
    jest.dontMock('./connect');
    jest.restoreAllMocks();
  });

  test.each([
    ['successful migration exits zero', { errors: [] }, undefined, 0],
    ['reported migration errors exit nonzero', { errors: [{}] }, undefined, 1],
    ['migration failure exits nonzero', undefined, new Error('migration failed'), 1],
  ])('%s after disconnect completes', async (_name, result, failure, expectedExitCode) => {
    const { events, exited, errorLog } = runMigration({ result, failure });

    await expect(exited).resolves.toBe(expectedExitCode);
    expect(events).toEqual(['connect', 'migrate', 'disconnect', `exit:${expectedExitCode}`]);
    expect(process.exitCode).toBe(expectedExitCode);
    if (failure) {
      expect(errorLog).toHaveBeenCalledWith('Tenant index migration failed; details were omitted.');
      expect(errorLog.mock.calls.flat()).not.toContain(failure);
    }
  });

  test('exits nonzero and logs a safe error when disconnect fails', async () => {
    const disconnectFailure = new Error('sensitive database details');
    const { events, exited, errorLog } = runMigration({
      result: { errors: [] },
      disconnectFailure,
    });

    await expect(exited).resolves.toBe(1);
    expect(events).toEqual(['connect', 'migrate', 'disconnect', 'exit:1']);
    expect(errorLog).toHaveBeenCalledWith(
      'Tenant index migration cleanup failed: MongoDB disconnect did not complete.',
    );
    expect(errorLog).not.toHaveBeenCalledWith(expect.anything(), disconnectFailure);
    expect(process.exitCode).toBe(1);
  });

  test('exits nonzero without exposing errors when migration and disconnect both fail', async () => {
    const migrationFailure = new Error('sensitive migration details');
    const disconnectFailure = new Error('sensitive disconnect details');
    const { events, exited, errorLog } = runMigration({
      failure: migrationFailure,
      disconnectFailure,
    });

    await expect(exited).resolves.toBe(1);
    expect(events).toEqual(['connect', 'migrate', 'disconnect', 'exit:1']);
    expect(errorLog).toHaveBeenNthCalledWith(
      1,
      'Tenant index migration failed; details were omitted.',
    );
    expect(errorLog).toHaveBeenNthCalledWith(
      2,
      'Tenant index migration cleanup failed: MongoDB disconnect did not complete.',
    );
    expect(errorLog.mock.calls.flat()).not.toContain(migrationFailure);
    expect(errorLog.mock.calls.flat()).not.toContain(disconnectFailure);
    expect(process.exitCode).toBe(1);
  });
});
