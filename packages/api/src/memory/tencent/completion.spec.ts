import type { TencentMemoryRuntime } from './runtime';
import { captureCompletedTencentTurn } from './completion';

function setup() {
  const runtime: TencentMemoryRuntime = {
    reserveBudget: jest.fn(),
    recall: jest.fn(),
    capture: jest.fn().mockResolvedValue({ status: 'queued', captureId: 'capture-one' }),
    drain: jest.fn().mockResolvedValue({ delivered: 1, failed: 0 }),
  };
  return {
    runtime,
    report: jest.fn(),
    conversationId: 'chat-one',
    userMessageId: 'u-one',
    responseMessageId: 'a-one',
    temporary: false,
    unfinished: false,
    error: false,
    compaction: false,
  };
}

it.each(['temporary', 'unfinished', 'error', 'compaction'] as const)(
  'does not capture %s turns',
  async (flag) => {
    const input = setup();
    input[flag] = true;
    await captureCompletedTencentTurn(input);
    expect(input.runtime.capture).not.toHaveBeenCalled();
    expect(input.runtime.drain).not.toHaveBeenCalled();
  },
);

it('does not enqueue a turn that read private Email into the unclassified Memory sink', async () => {
  const input = setup();
  await captureCompletedTencentTurn({ ...input, privateEmailContentRead: true });
  expect(input.runtime.capture).not.toHaveBeenCalled();
  expect(input.runtime.drain).not.toHaveBeenCalled();
});

it('does not wait for remote delivery after the durable capture is queued', async () => {
  const input = setup();
  let completeDelivery: ((value: { delivered: number; failed: number }) => void) | undefined;
  jest.mocked(input.runtime.drain).mockReturnValue(
    new Promise((resolve) => {
      completeDelivery = resolve;
    }),
  );
  await captureCompletedTencentTurn(input);
  expect(input.report).toHaveBeenCalledWith({ state: 'queued', code: 'MEMORY_CAPTURE_QUEUED' });
  completeDelivery?.({ delivered: 0, failed: 1 });
  await Promise.resolve();
  expect(input.report).toHaveBeenCalledWith({
    state: 'failed',
    code: 'MEMORY_CAPTURE_DELIVERY_FAILED',
  });
});

it('reports failed capture instead of attempting remote delivery', async () => {
  const input = setup();
  jest
    .mocked(input.runtime.capture)
    .mockResolvedValue({ status: 'unavailable', code: 'MEMORY_SERVICE_UNAVAILABLE' });
  await captureCompletedTencentTurn(input);
  expect(input.runtime.drain).not.toHaveBeenCalled();
  expect(input.report).toHaveBeenCalledWith({
    state: 'failed',
    code: 'MEMORY_SERVICE_UNAVAILABLE',
  });
});
