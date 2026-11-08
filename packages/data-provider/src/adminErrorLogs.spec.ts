import { adminErrorLogs } from './api-endpoints';

describe('admin error log endpoint', () => {
  it('encodes filters and pagination in the shared endpoint', () => {
    const endpoint = adminErrorLogs({
      from: '2026-11-01',
      to: '2026-11-07',
      source: 'api core',
      limit: 50,
      offset: 100,
    });

    expect(endpoint).toBe(
      '/api/admin/usage/errors?from=2026-11-01&to=2026-11-07&limit=50&offset=100&source=api+core',
    );
  });
});
