import { createAnswerForwarder } from './answer';

describe('verified cumulative voice answer suffix', () => {
  it('preserves the Malaysia reply across partial words without adding speech boundaries', async () => {
    const text =
      'Yes. Malaysia is a country in Southeast Asia, made up of Peninsular Malaysia and the states of Sabah and Sarawak on Borneo. Its capital is Kuala Lumpur. What would you like to know about Malaysia?';
    const delivered: string[] = [];
    const answer = createAnswerForwarder(async (delta) => {
      delivered.push(delta);
    });
    for (let index = 1; index <= text.length; index++) {
      await answer.append(text.slice(0, index));
    }
    await answer.drain();
    expect(delivered.join('')).toBe(text);
    expect(new TextEncoder().encode(delivered.join('')).length).toBe(196);
    expect(delivered).toHaveLength(text.length);
    expect(answer.hasDelivered()).toBe(true);
  });
  it('serializes snapshots and forwards only new text', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    await Promise.all([
      answer.append('Hello'),
      answer.append('Hello there'),
      answer.append('Hello there'),
    ]);
    expect(send.mock.calls).toEqual([['Hello'], [' there']]);
    await answer.drain();
  });
  it('preserves Unicode within 1024 byte chunks', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const text = '你好👋'.repeat(400);
    await answer.append(text);
    expect(send.mock.calls.map(([chunk]) => chunk).join('')).toBe(text);
    for (const [chunk] of send.mock.calls)
      expect(new TextEncoder().encode(chunk).length).toBeLessThanOrEqual(1024);
  });
  it('sends the first text immediately and coalesces a queued token burst without losing text', async () => {
    let release!: () => void;
    const send = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const first = answer.append('a');
    await Promise.resolve();
    expect(send).toHaveBeenCalledWith('a');
    const burst = Array.from({ length: 33 }, (_, index) => answer.append('a'.repeat(index + 2)));
    release();
    await Promise.all([first, ...burst]);
    expect(send.mock.calls.map(([text]) => text).join('')).toBe('a'.repeat(34));
    expect(send).toHaveBeenCalledTimes(2);
    await answer.drain();
  });
  it('rejects a revised intermediate snapshot even if a newer snapshot would hide it', async () => {
    const answer = createAnswerForwarder(jest.fn().mockResolvedValue(undefined));
    const first = answer.append('original');
    await expect(answer.append('changed')).rejects.toThrow('VOICE_ANSWER_REVISED');
    await expect(first).rejects.toThrow('VOICE_ANSWER_CLOSED');
  });
  it('fails permanently when already forwarded text changes', async () => {
    const answer = createAnswerForwarder(jest.fn().mockResolvedValue(undefined));
    await answer.append('original');
    await expect(answer.append('revised')).rejects.toThrow('VOICE_ANSWER_REVISED');
    await expect(answer.append('original again')).rejects.toThrow('VOICE_ANSWER_CLOSED');
  });
  it('rejects truncation rather than repeating old text', async () => {
    const answer = createAnswerForwarder(jest.fn().mockResolvedValue(undefined));
    await answer.append('long answer');
    await expect(answer.append('long')).rejects.toThrow('VOICE_ANSWER_REVISED');
  });
  it('blocks late output after close', async () => {
    const answer = createAnswerForwarder(jest.fn());
    answer.close();
    await expect(answer.append('late')).rejects.toThrow('VOICE_ANSWER_CLOSED');
  });
  it('never retries failed sends or sends queued text afterward', async () => {
    const send = jest.fn().mockRejectedValue(new Error('send failed'));
    const answer = createAnswerForwarder(send);
    const results = await Promise.allSettled([
      answer.append('first'),
      answer.append('first second'),
    ]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(answer.drain()).rejects.toThrow('send failed');
  });
  it('cancel during delivery prevents remaining chunks', async () => {
    let finish!: () => void;
    const send = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const answer = createAnswerForwarder(send);
    const results = Promise.allSettled([
      answer.append('a'.repeat(2000)),
      answer.append('a'.repeat(2001)),
    ]);
    await Promise.resolve();
    answer.close();
    finish();
    expect((await results).every((result) => result.status === 'rejected')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('coalesces 200 snapshots behind one ACK without rejecting the turn', async () => {
    let release!: () => void;
    const send = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const first = answer.append('a');
    await Promise.resolve();
    const burst = Array.from({ length: 200 }, (_, index) => answer.append('a'.repeat(index + 2)));
    expect(burst.every((pending) => pending === first)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await Promise.all(burst);
    expect(send.mock.calls.map(([chunk]) => chunk).join('')).toBe('a'.repeat(201));
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('still rejects an oversized answer and fences queued delivery', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const first = answer.append('a');
    await expect(answer.append('a'.repeat(65537))).rejects.toThrow('VOICE_ANSWER_LIMIT');
    await expect(first).rejects.toThrow('VOICE_ANSWER_CLOSED');
    expect(send).not.toHaveBeenCalled();
  });
  it('starts a new delivery when text arrives as the previous pump finishes', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const first = answer.append('a');
    await first;
    await answer.append('ab');
    expect(send.mock.calls).toEqual([['a'], ['b']]);
  });
  it('does not reject a valid answer because it arrived in more than 1024 deltas', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    for (let index = 1; index <= 1025; index++) await answer.append('a'.repeat(index));
    await answer.drain();
    expect(send.mock.calls.map(([chunk]) => chunk).join('')).toBe('a'.repeat(1025));
    expect(send).toHaveBeenCalledTimes(1025);
    expect(answer.hasDelivered()).toBe(true);
  });
});
