import { LeafWorkClient } from './client';

describe('LeafWorkClient input validation', () => {
  test('rejects an invalid Group identifier before making a request', async () => {
    const fetchImpl = jest.fn(async () => new Response(null, { status: 200 }));
    const client = new LeafWorkClient(
      'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
      fetchImpl,
    );

    await expect(client.listTaskIds('0', null)).rejects.toMatchObject({ code: 'INVALID_WORK_ID' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
