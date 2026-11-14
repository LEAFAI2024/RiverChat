import { getBrowserOpenIMAddresses } from './browserSession';

describe('browser OpenIM addresses', () => {
  it('allows explicitly configured loopback addresses for the local browser', () => {
    expect(
      getBrowserOpenIMAddresses({
        OPENIM_PUBLIC_API_URL: 'http://127.0.0.1:18002',
        OPENIM_PUBLIC_WS_URL: 'ws://127.0.0.1:18001',
      }),
    ).toEqual({ apiAddr: 'http://127.0.0.1:18002', wsAddr: 'ws://127.0.0.1:18001' });
  });

  it('allows explicit HTTPS and WSS public addresses', () => {
    expect(
      getBrowserOpenIMAddresses({
        OPENIM_PUBLIC_API_URL: 'https://chat.example.test',
        OPENIM_PUBLIC_WS_URL: 'wss://chat.example.test',
      }),
    ).toEqual({ apiAddr: 'https://chat.example.test', wsAddr: 'wss://chat.example.test' });
  });

  it.each([
    {},
    {
      OPENIM_PUBLIC_API_URL: 'http://openim-server:10002',
      OPENIM_PUBLIC_WS_URL: 'ws://openim-server:10001',
    },
    {
      OPENIM_PUBLIC_API_URL: 'https://chat.example.test',
      OPENIM_PUBLIC_WS_URL: 'ws://chat.example.test',
    },
    {
      OPENIM_PUBLIC_API_URL: 'https://chat.example.test',
      OPENIM_PUBLIC_WS_URL: 'ws://127.0.0.1:18001',
    },
    {
      OPENIM_PUBLIC_API_URL: 'https://user:password@chat.example.test',
      OPENIM_PUBLIC_WS_URL: 'wss://chat.example.test',
    },
    {
      OPENIM_PUBLIC_API_URL: 'https://chat.example.test/path',
      OPENIM_PUBLIC_WS_URL: 'wss://chat.example.test',
    },
  ])('rejects missing, internal insecure, or unsafe browser address configuration', (env) => {
    expect(getBrowserOpenIMAddresses(env)).toBeNull();
  });
});
