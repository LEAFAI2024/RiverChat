import type { ActionDeliveryDependencies } from './delivery';
import { ActionDelivery } from './delivery';
import { instructionEvent } from './events';

const event = instructionEvent({
  tenantId: 'synthetic-tenant',
  userId: '507f1f77bcf86cd799439011',
  conversationId: 'conversation-1',
  instructionMessageId: 'human-1',
  text: 'Original synthetic instruction',
  createdAt: '2026-10-25T01:00:00.000Z',
  projectId: '764',
});
const row = {
  id: '1',
  tenantId: 'synthetic-tenant',
  userId: '507f1f77bcf86cd799439011',
  event,
  leaseToken: '32d65cb1-e095-4267-aeef-063d5d279b54',
};
function setup() {
  const outbox = {
    claim: jest.fn(async () => [row]),
    ack: jest.fn(async () => {}),
    retry: jest.fn(async () => {}),
  };
  const append = jest.fn(async () => event);
  const options = jest.fn(async () => ({ batchSize: 20, leaseMs: 30000, retryDelayMs: 5000 }));
  const reportFailure = jest.fn();
  const dependencies: ActionDeliveryDependencies = { outbox, append, options, reportFailure };
  return { outbox, append, reportFailure, worker: new ActionDelivery(dependencies) };
}

it('delivers the same owner/source payload and acknowledges only a verified durable record', async () => {
  const { outbox, append, worker } = setup();
  await expect(worker.drain()).resolves.toEqual({ claimed: 1, delivered: 1, pending: 0 });
  expect(append).toHaveBeenCalledWith({
    tenantId: row.tenantId,
    userId: row.userId,
    event,
  });
  expect(outbox.ack).toHaveBeenCalledWith(row.id, row.leaseToken);
  expect(outbox.retry).not.toHaveBeenCalled();
  await worker.close();
});

it('keeps a failed Mongo append pending and never acknowledges it', async () => {
  const { outbox, append, reportFailure, worker } = setup();
  append.mockRejectedValueOnce(new Error('private database diagnostics'));
  await expect(worker.drain()).resolves.toEqual({ claimed: 1, delivered: 0, pending: 1 });
  expect(outbox.ack).not.toHaveBeenCalled();
  expect(outbox.retry).toHaveBeenCalledWith(
    row.id,
    row.leaseToken,
    'ACTION_LOG_DELIVERY_FAILED',
    5000,
  );
  expect(reportFailure).toHaveBeenCalledWith('ACTION_LOG_DELIVERY_FAILED');
  await worker.close();
});

it('does not accept a receipt for changed content as successful audit delivery', async () => {
  const { outbox, append, worker } = setup();
  append.mockResolvedValueOnce({ ...event, content: 'different original' });
  expect((await worker.drain()).pending).toBe(1);
  expect(outbox.ack).not.toHaveBeenCalled();
  await worker.close();
});

it('retries the exact event after acknowledgement storage fails', async () => {
  const { outbox, append, worker } = setup();
  outbox.ack.mockRejectedValueOnce(new Error('synthetic lost SQL acknowledgement'));
  expect((await worker.drain()).pending).toBe(1);
  expect((await worker.drain()).delivered).toBe(1);
  expect(append.mock.calls).toEqual([
    [{ tenantId: row.tenantId, userId: row.userId, event }],
    [{ tenantId: row.tenantId, userId: row.userId, event }],
  ]);
  await worker.close();
});

it('does not turn a queue outage into an empty successful pass', async () => {
  const { outbox, worker } = setup();
  const failure = new Error('queue unavailable');
  outbox.claim.mockRejectedValueOnce(failure);
  await expect(worker.drain()).rejects.toBe(failure);
  await worker.close();
});

it('shares one in-flight delivery and close waits for it', async () => {
  const { append, outbox, worker } = setup();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  append.mockImplementationOnce(async () => {
    await pending;
    return event;
  });
  const first = worker.drain();
  const second = worker.drain();
  expect(second).toBe(first);
  const closed = worker.close();
  finish();
  await closed;
  expect(outbox.claim).toHaveBeenCalledTimes(1);
  await expect(worker.drain()).rejects.toThrow('ACTION_DELIVERY_CLOSED');
});
