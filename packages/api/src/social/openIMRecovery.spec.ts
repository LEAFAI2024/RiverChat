import { createOpenIMRecoveryWorker } from './openIMRecovery';

const record = (cursor: string) => ({
  cursor,
  tenantId: 'tenant',
  ownerUserId: 'owner',
  recipientAgentId: 'staff',
  senderAgentId: 'master',
  reservationId: `reservation-${cursor}`,
  clientMsgID: `client-${cursor}`,
});

it('continues past unconfirmed messages and only completes after verified receive', async () => {
  const rows = [record('1'), record('2')];
  const list = jest.fn(async (after: string | undefined) =>
    rows.filter((row) => !after || row.cursor > after).slice(0, 1),
  );
  const lookup = jest.fn(async (row: (typeof rows)[number]) =>
    row.cursor === '1' ? null : 'found',
  );
  const receive = jest.fn(async () => {});
  const complete = jest.fn(async () => true);
  const onUnconfirmed = jest.fn();
  const worker = createOpenIMRecoveryWorker({
    tenantId: 'tenant',
    recipientAgentId: 'staff',
    pageSize: 1,
    list,
    lookup,
    receive,
    complete,
    onUnconfirmed,
  });
  await worker.scan();
  expect(receive).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledWith(rows[1]);
  expect(onUnconfirmed).toHaveBeenCalledTimes(1);
});

it('leaves a message pending when reauthorization or scheduling fails', async () => {
  const row = record('1');
  const complete = jest.fn(async () => true);
  const worker = createOpenIMRecoveryWorker({
    tenantId: 'tenant',
    recipientAgentId: 'staff',
    pageSize: 10,
    list: async () => [row],
    lookup: async () => 'found',
    receive: async () => {
      throw new Error('authorization failed');
    },
    complete,
    onUnconfirmed: jest.fn(),
  });
  await worker.scan();
  expect(complete).not.toHaveBeenCalled();
});

it('reports an unconfirmed record once while allowing later scans to retry', async () => {
  const row = record('1');
  const lookup = jest.fn().mockResolvedValue(null);
  const onUnconfirmed = jest.fn();
  const worker = createOpenIMRecoveryWorker({
    tenantId: 'tenant',
    recipientAgentId: 'staff',
    pageSize: 10,
    list: async () => [row],
    lookup,
    receive: async () => {},
    complete: async () => true,
    onUnconfirmed,
  });
  await worker.scan();
  await worker.scan();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(onUnconfirmed).toHaveBeenCalledTimes(1);
});

it('can process the same record when a later SDK lookup finally finds it', async () => {
  const row = record('1');
  const lookup = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('found');
  const receive = jest.fn(async () => {});
  const complete = jest.fn(async () => true);
  const worker = createOpenIMRecoveryWorker({
    tenantId: 'tenant',
    recipientAgentId: 'staff',
    pageSize: 10,
    list: async () => [row],
    lookup,
    receive,
    complete,
    onUnconfirmed: jest.fn(),
  });
  await worker.scan();
  expect(complete).not.toHaveBeenCalled();
  await worker.scan();
  expect(receive).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledWith(row);
});

it('rejects a page from a different receiver', async () => {
  const row = { ...record('1'), recipientAgentId: 'other' };
  const receive = jest.fn(async () => {});
  const worker = createOpenIMRecoveryWorker({
    tenantId: 'tenant',
    recipientAgentId: 'staff',
    pageSize: 10,
    list: async () => [row],
    lookup: async () => 'found',
    receive,
    complete: async () => true,
    onUnconfirmed: jest.fn(),
  });
  await expect(worker.scan()).rejects.toThrow('OPENIM_RECOVERY_INVALID_PAGE');
  expect(receive).not.toHaveBeenCalled();
});
