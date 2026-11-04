const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { assertTargetHost, parseOptions } = require('./company-mailbox-migration-options');

describe('company mailbox migration options', () => {
  it('requires an explicit dry-run or execute mode', () => {
    assert.throws(() => parseOptions([]), { message: 'MIGRATION_ACTION_REQUIRED' });
    assert.throws(() => parseOptions(['--dry-run', '--execute', '--target-db', 'demo', '--target-host', 'mongo']), {
      message: 'MIGRATION_ACTION_REQUIRED',
    });
  });

  it('requires database and host confirmation for dry-run and execute', () => {
    assert.throws(() => parseOptions(['--dry-run']), {
      message: 'MIGRATION_TARGET_REQUIRED',
    });
    assert.throws(() => parseOptions(['--execute', '--target-db', 'demo']), {
      message: 'MIGRATION_TARGET_HOST_REQUIRED',
    });
    assert.throws(() => parseOptions(['--dry-run', '--target-host', 'mongo.internal']), {
      message: 'MIGRATION_TARGET_REQUIRED',
    });
  });

  it('parses explicit dry-run and execute targets', () => {
    assert.deepEqual(
      parseOptions(['--dry-run', '--target-db', 'demo', '--target-host', 'MONGO.INTERNAL.']),
      {
        mode: 'dry-run',
        targetDatabaseName: 'demo',
        targetHost: 'mongo.internal',
      },
    );
    assert.deepEqual(
      parseOptions(['--execute', '--target-db=demo', '--target-host=mongo.internal']),
      {
        mode: 'execute',
        targetDatabaseName: 'demo',
        targetHost: 'mongo.internal',
      },
    );
  });

  it('rejects duplicate or unknown target arguments', () => {
    assert.throws(
      () => parseOptions(['--dry-run', '--target-db', 'demo', '--target-db', 'other', '--target-host', 'mongo']),
      { message: 'MIGRATION_TARGET_REQUIRED' },
    );
    assert.throws(
      () => parseOptions(['--dry-run', '--target-db', 'demo', '--target-host', 'mongo', '--surprise']),
      { message: 'MIGRATION_OPTIONS_INVALID' },
    );
  });

  it('matches an explicit host against the configured MongoDB seeds', () => {
    const connection = {
      getClient: () => ({
        options: { hosts: [{ host: 'mongo.internal' }, { host: 'mongo-secondary.internal' }] },
      }),
    };
    assert.equal(assertTargetHost(connection, 'MONGO.INTERNAL.'), 'mongo.internal');
    assert.throws(() => assertTargetHost(connection, 'wrong.internal'), {
      message: 'MIGRATION_TARGET_HOST_MISMATCH',
    });
  });

  it('matches an SRV hostname against the configured MongoDB target', () => {
    const connection = {
      getClient: () => ({ options: { hosts: [], srvHost: 'cluster.example.net' } }),
    };
    assert.equal(assertTargetHost(connection, 'cluster.example.net'), 'cluster.example.net');
  });
});
