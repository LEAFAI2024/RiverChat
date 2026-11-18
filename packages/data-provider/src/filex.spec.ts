import { resolveFilexOpenUrl } from './filex';
import { configSchema } from './config';

const resource = {
  id: 'hillcrest',
  revision: 1,
  tenantId: 'tenant',
  groupId: '764',
  serverUrl: 'https://files.example.test',
  realm: 'hillcrest',
  rootPath: 'Documents://764',
  displayName: 'Hillcrest',
};

it('uses the verified RiverChat email for proxy identity and needs no per-user FileX credentials', () => {
  const config = configSchema.shape.filex.parse({ resources: [resource] });
  expect(config.proxyAuthEmailHeader).toBe('X-Auth-Email');
});

it('ignores legacy per-user identity and token bindings without returning them', () => {
  const parsed = configSchema.shape.filex.parse({
    resources: [
      {
        ...resource,
        identities: [{ riverUserId: 'employee', filexUserId: 2, tokenEnv: 'FILEX_READ' }],
      },
    ],
  });
  expect(parsed.resources[0]).not.toHaveProperty('identities');
  expect(JSON.stringify(parsed)).not.toContain('FILEX_READ');
});

it('keeps distinct project endpoint conflicts available for runtime validation', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [
        resource,
        {
          ...resource,
          id: 'hillcrest-secondary',
          serverUrl: 'https://files-secondary.example.test/filex',
        },
      ],
    }).success,
  ).toBe(true);
});

it('rejects duplicate resource IDs and duplicate FileX company endpoints', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [resource, { ...resource, serverUrl: 'https://files-secondary.example.test' }],
    }).success,
  ).toBe(false);
  expect(
    configSchema.shape.filex.safeParse({
      resources: [resource, { ...resource, id: 'hillcrest-secondary' }],
    }).success,
  ).toBe(false);
});

describe('resolveFilexOpenUrl', () => {
  const openUrl =
    '/files/open?projectId=764&resourceId=hillcrest%3A2&path=Annual%20Report%2Freport.xlsx&fileName=report.xlsx';

  it('accepts the same-origin FileX route and prefixes an explicit app base path', () => {
    const rootUrl = resolveFilexOpenUrl(openUrl);
    const nestedUrl = resolveFilexOpenUrl(openUrl, '/chat/');
    const expectedParams = [...new URL(openUrl, 'https://riverchat.invalid').searchParams];

    expect(rootUrl).not.toBeNull();
    expect(new URL(rootUrl!, 'https://riverchat.invalid').pathname).toBe('/files/open');
    expect([...new URL(rootUrl!, 'https://riverchat.invalid').searchParams]).toEqual(
      expectedParams,
    );
    expect(new URL(nestedUrl!, 'https://riverchat.invalid').pathname).toBe('/chat/files/open');
    expect([...new URL(nestedUrl!, 'https://riverchat.invalid').searchParams]).toEqual(
      expectedParams,
    );
  });

  it('accepts verified folder links, including the assigned root', () => {
    const folderUrl =
      '/files/open?projectId=764&resourceId=hillcrest%3A2&path=Reports&fileName=Reports&kind=folder';
    const rootUrl =
      '/files/open?projectId=764&resourceId=hillcrest%3A2&path=&fileName=Hillcrest&kind=folder';

    expect(resolveFilexOpenUrl(folderUrl)).toBe(folderUrl);
    expect(resolveFilexOpenUrl(rootUrl)).toBe(rootUrl);
  });

  it.each([
    'https://attacker.example/files/open?projectId=764&resourceId=r1&path=a.txt&fileName=a.txt',
    '//attacker.example/files/open?projectId=764&resourceId=r1&path=a.txt&fileName=a.txt',
    '/files/open?projectId=764&resourceId=r1%3A1&path=../secret.txt&fileName=secret.txt',
    '/files/open?projectId=764&projectId=765&resourceId=r1%3A1&path=a.txt&fileName=a.txt',
    '/files/open?projectId=764&resourceId=r1%3A1&path=%2Fsecret.txt&fileName=secret.txt',
    '/files/open?projectId=764&resourceId=bad&path=a.txt&fileName=a.txt',
    '/files/open?projectId=764&resourceId=r1%3A1&path=reports%2Fa.txt&fileName=other.txt',
    '/files/open?projectId=764&resourceId=r1%3A1&path=a.txt&fileName=a.txt&token=secret',
    '/files/open?projectId=764&resourceId=r1%3A1&path=a.txt&fileName=a.txt&kind=file',
    '/files/open?projectId=764&resourceId=r1%3A1&path=&fileName=Documents',
    '/files/open?projectId=764&resourceId=r1%3A1&path=Reports&fileName=Reports&kind=folder&kind=folder',
    `/files/open?projectId=764&resourceId=r1%3A1&path=${'a'.repeat(1025)}&fileName=${'a'.repeat(1025)}`,
    '/other/open?projectId=764&resourceId=r1%3A1&path=a.txt&fileName=a.txt',
  ])('rejects invalid or non-local targets: %s', (target) => {
    expect(resolveFilexOpenUrl(target)).toBeNull();
  });

  it('rejects an invalid configured base path', () => {
    expect(resolveFilexOpenUrl(openUrl, 'https://attacker.example/chat')).toBeNull();
    expect(resolveFilexOpenUrl(openUrl, '/chat/../admin')).toBeNull();
  });
});
