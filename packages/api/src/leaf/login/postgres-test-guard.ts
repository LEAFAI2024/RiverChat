const isolatedDatabase = {
  protocols: ['postgres:', 'postgresql:'],
  hosts: ['localhost', '127.0.0.1'],
  port: '55439',
  database: '/leaf_foundation_test',
  username: 'leaf_test',
};

export function getIsolatedPostgresTestDatabaseURL(
  value?: string,
  port = isolatedDatabase.port,
): string | undefined {
  if (!value) return;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');
  }

  if (
    !isolatedDatabase.protocols.includes(url.protocol) ||
    !isolatedDatabase.hosts.includes(url.hostname) ||
    url.port !== port ||
    url.pathname !== isolatedDatabase.database ||
    url.username !== isolatedDatabase.username ||
    url.search !== '' ||
    url.hash !== ''
  )
    throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');

  return value;
}
