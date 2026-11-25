jest.mock(
  'librechat-data-provider',
  () => ({
    apiBaseUrl: () => '',
    request: { post: jest.fn() },
  }),
  { virtual: true },
);

import { request } from 'librechat-data-provider';
import {
  recordWhatsAppStatusFailure,
  resolveWhatsAppStatusFailure,
} from './whatsappStatusDiagnostics';

const userId = 'diagnostic-user';
const accountId = 'diagnostic-account';

describe('WhatsApp status diagnostic queue', () => {
  const values = new Map<string, string>();

  beforeEach(() => {
    values.clear();
    jest
      .mocked(request.post)
      .mockReset()
      .mockResolvedValue({ data: { accepted: true } });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => values.get(key) ?? null,
          setItem: (key: string, value: string) => values.set(key, value),
        },
      },
    });
  });

  test('queues an HTTP failure then records recovery after a successful status read', async () => {
    const failure = Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      response: {
        status: 503,
        data: { error_code: 'WHATSAPP_CONNECTION_FAILED' },
      },
    });

    recordWhatsAppStatusFailure(userId, 'connection', accountId, failure);
    await new Promise<void>((resolve) => setImmediate(resolve));
    resolveWhatsAppStatusFailure(userId, 'connection', accountId);
    await new Promise<void>((resolve) => setImmediate(resolve));

    const events = jest.mocked(request.post).mock.calls.map(([, body]) => body);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      surface: 'connection',
      status: 'unavailable',
      failureClass: 'http',
      httpStatus: 503,
      errorCode: 'WHATSAPP_CONNECTION_FAILED',
      accountId,
    });
    expect(events[1]).toMatchObject({
      surface: 'connection',
      status: 'recovered',
      accountId,
    });
  });
});
