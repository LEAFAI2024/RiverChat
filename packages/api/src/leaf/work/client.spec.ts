import { FoundationError } from '../foundation/types';
import { LeafWorkClient, taskSourceContractUnavailableCode } from './client';

const endpoint = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools';

function clientFor() {
  const fetchImpl = jest.fn(async () => new Response(null, { status: 200 }));
  return { client: new LeafWorkClient(endpoint, fetchImpl), fetchImpl };
}

describe('LeafWorkClient Task source contract', () => {
  test('does not call unscoped Task discovery when the catalog has no Group filter', async () => {
    const { client, fetchImpl } = clientFor();

    await expect(client.listTaskIds('764', null)).rejects.toMatchObject({
      code: taskSourceContractUnavailableCode,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('does not request details using unsupported Group or Subtask pagination arguments', async () => {
    const { client, fetchImpl } = clientFor();

    await expect(client.getTask('764', 2061)).rejects.toMatchObject({
      code: taskSourceContractUnavailableCode,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test.each([
    ['invalid Group ID', () => clientFor().client.listTaskIds('0', null)],
    ['empty cursor', () => clientFor().client.listTaskIds('764', '')],
    ['unsafe Task ID', () => clientFor().client.getTask('764', Number.MAX_SAFE_INTEGER + 1)],
  ])('validates %s before reporting source unavailability', async (_label, operation) => {
    await expect(operation()).rejects.toMatchObject({ code: 'INVALID_WORK_ID' });
  });

  test('uses a typed source-contract error', async () => {
    const { client } = clientFor();

    let error: unknown;
    try {
      await client.listTaskIds('764', null);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(FoundationError);
    expect(error).toMatchObject({ code: taskSourceContractUnavailableCode });
  });
});
