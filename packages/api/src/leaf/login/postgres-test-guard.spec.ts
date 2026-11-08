import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

describe('isolated PostgreSQL test database guard', () => {
  it.each([undefined, ''])('disables database suites when no URL is configured', (value) => {
    expect(getIsolatedPostgresTestDatabaseURL(value)).toBeUndefined();
  });

  it('accepts only the existing task-owned loopback database identity', () => {
    const url = 'postgres://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test';

    expect(getIsolatedPostgresTestDatabaseURL(url)).toBe(url);
  });

  it('accepts the explicitly configured task-owned port', () => {
    const url = 'postgres://leaf_test:synthetic@127.0.0.1:55440/leaf_foundation_test';

    expect(getIsolatedPostgresTestDatabaseURL(url, '55440')).toBe(url);
  });

  it('rejects the default port when a different task-owned port is configured', () => {
    const url = 'postgres://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test';

    expect(() => getIsolatedPostgresTestDatabaseURL(url, '55440')).toThrow(
      'ONLY_OWNED_ISOLATED_DATABASE_ALLOWED',
    );
  });

  it.each([
    'postgres://leaf_test:synthetic@example.com:55439/leaf_foundation_test',
    'postgres://leaf_test:synthetic@127.0.0.1:5432/leaf_foundation_test',
    'postgres://leaf_test:synthetic@127.0.0.1:55439/production',
    'postgres://other:synthetic@127.0.0.1:55439/leaf_foundation_test',
    'postgres://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test?host=production.example',
    'postgres://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test?port=5432',
    'postgres://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test?user=postgres',
    'postgres://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test#production',
    'mysql://leaf_test:synthetic@127.0.0.1:55439/leaf_foundation_test',
    'not a URL',
  ])('rejects a database URL outside the task-owned identity', (url) => {
    expect(() => getIsolatedPostgresTestDatabaseURL(url)).toThrow(
      'ONLY_OWNED_ISOLATED_DATABASE_ALLOWED',
    );
  });
});
