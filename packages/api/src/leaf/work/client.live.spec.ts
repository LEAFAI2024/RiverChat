import { LeafWorkClient, taskSourceContractUnavailableCode } from './client';

describe('current LEAF Task source capability', () => {
  test('reports the missing Group-scoped inventory contract without making a live request', async () => {
    const fetchImpl = jest.fn(async () => new Response(null, { status: 200 }));
    const client = new LeafWorkClient(
      'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
      fetchImpl,
    );

    await expect(client.listTaskIds('764', null)).rejects.toMatchObject({
      code: taskSourceContractUnavailableCode,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
