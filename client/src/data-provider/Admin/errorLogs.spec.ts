import { validateAdminErrorLogPage } from './errorLogs';

const page = {
  records: [
    {
      timestamp: '2026-11-09T09:30:00.000Z',
      source: 'api',
      errorName: 'ProviderError',
      errorCode: 'PROVIDER_UNAVAILABLE',
      requestId: 'req-123',
    },
  ],
  total: 1,
  limit: 50,
  offset: 0,
  retentionDays: 14,
  rawDetailsExposed: false,
} as const;

describe('admin error log response validation', () => {
  it('accepts the safe metadata contract', () => {
    expect(validateAdminErrorLogPage(page)).toEqual(page);
  });

  it('rejects raw message and stack fields', () => {
    expect(() =>
      validateAdminErrorLogPage({
        ...page,
        records: [{ ...page.records[0], message: 'submitted text', stack: 'private stack' }],
      }),
    ).toThrow();
  });
});
