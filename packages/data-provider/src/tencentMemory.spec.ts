import { tencentMemorySchema } from './config';

const connection = {
  enabled: true,
  endpoint: 'http://127.0.0.1:8420',
  apiKey: '${MEMORYCORE_API_KEY}',
  serviceId: 'riverchat-test',
};

it('defaults to disabled SQLite without configuring a second backend', () => {
  expect(tencentMemorySchema.parse({})).toMatchObject({
    enabled: false,
    backend: 'sqlite',
    maxResults: 3,
  });
});

it.each(['endpoint', 'apiKey', 'serviceId'])('rejects enabled memory without %s', (key) => {
  expect(tencentMemorySchema.safeParse({ ...connection, [key]: undefined }).success).toBe(false);
});

it('supports loopback development and explicit internal HTTP without weakening HTTPS defaults', () => {
  expect(tencentMemorySchema.safeParse(connection).success).toBe(true);
  expect(
    tencentMemorySchema.safeParse({ ...connection, endpoint: 'http://memorycore:8420' }).success,
  ).toBe(false);
  expect(
    tencentMemorySchema.safeParse({
      ...connection,
      endpoint: 'http://memorycore:8420',
      allowInsecureHttp: true,
    }).success,
  ).toBe(true);
});

it.each(['tcvdb', 'mongodb'])('rejects the unvalidated backend %s', (backend) => {
  expect(tencentMemorySchema.safeParse({ ...connection, backend }).success).toBe(false);
});

it.each([
  'http://user:secret@localhost:8420',
  'https://example.test/?key=secret',
  'https://example.test/#secret',
  'invalid-url',
])('rejects unsafe endpoint %s', (endpoint) => {
  expect(tencentMemorySchema.safeParse({ ...connection, endpoint }).success).toBe(false);
});
