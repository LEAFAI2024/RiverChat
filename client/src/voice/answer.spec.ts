import { createAnswerForwarder } from './answer';

describe('verified cumulative voice answer suffix', () => {
  it('preserves text and sends speech chunks only at punctuation boundaries', async () => {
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
    expect(delivered).toEqual([
      'Yes.',
      ' Malaysia is a country in Southeast Asia,',
      ' made up of Peninsular Malaysia and the states of Sabah and Sarawak on Borneo.',
      ' Its capital is Kuala Lumpur.',
      ' What would you like to know about Malaysia?',
    ]);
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
    expect(send).not.toHaveBeenCalled();
    await answer.drain();
    expect(send.mock.calls).toEqual([['Hello there']]);
  });
  it('uses Chinese comma and full stop as clause boundaries', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    await answer.append('第一句，接著第二句。最後一段');
    await answer.drain();
    expect(send.mock.calls).toEqual([['第一句，'], ['接著第二句。'], ['最後一段']]);
  });
  it('preserves Unicode within 1024 byte chunks', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const text = '你好👋'.repeat(400);
    await answer.append(text);
    expect(send).toHaveBeenCalledTimes(3);
    await answer.drain();
    expect(send.mock.calls.map(([chunk]) => chunk).join('')).toBe(text);
    for (const [chunk] of send.mock.calls)
      expect(new TextEncoder().encode(chunk).length).toBeLessThanOrEqual(1024);
  });
  it('waits for a punctuation boundary before sending incremental speech', async () => {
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
    const first = answer.append('The first clause');
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    const burst = Array.from({ length: 33 }, (_, index) =>
      answer.append(`The first clause, followed by ${'a'.repeat(index + 1)}`),
    );
    await Promise.resolve();
    expect(send).toHaveBeenCalledWith('The first clause,');
    release();
    await Promise.all([first, ...burst]);
    await answer.drain();
    expect(send.mock.calls.map(([text]) => text).join('')).toBe(
      'The first clause, followed by ' + 'a'.repeat(33),
    );
    expect(send).toHaveBeenCalledTimes(2);
    await answer.drain();
  });
  it('rejects a revised intermediate snapshot even if a newer snapshot would hide it', async () => {
    const answer = createAnswerForwarder(jest.fn().mockResolvedValue(undefined));
    const first = answer.append('original');
    await expect(answer.append('changed')).rejects.toThrow('VOICE_ANSWER_REVISED');
    await first;
  });
  it('fails permanently when already forwarded text changes', async () => {
    const answer = createAnswerForwarder(jest.fn().mockResolvedValue(undefined));
    await answer.append('original.');
    expect(answer.hasDelivered()).toBe(true);
    await expect(answer.append('revised.')).rejects.toThrow('VOICE_ANSWER_REVISED');
    await expect(answer.append('original. again')).rejects.toThrow('VOICE_ANSWER_CLOSED');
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
      answer.append('first.'),
      answer.append('first. second.'),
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
    const firstText = 'a'.repeat(2000) + '.';
    const results = Promise.allSettled([
      answer.append(firstText),
      answer.append(`${firstText} next.`),
    ]);
    for (let index = 0; index < 5 && !finish; index++) await Promise.resolve();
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
    const first = answer.append('a'.repeat(1025));
    await Promise.resolve();
    const burst = Array.from({ length: 200 }, (_, index) =>
      answer.append('a'.repeat(index + 1026)),
    );
    expect(burst.every((pending) => pending === first)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await Promise.all(burst);
    await answer.drain();
    expect(send.mock.calls.map(([chunk]) => chunk).join('')).toBe('a'.repeat(1225));
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('still rejects an oversized answer and fences queued delivery', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const first = answer.append('a');
    await expect(answer.append('a'.repeat(65537))).rejects.toThrow('VOICE_ANSWER_LIMIT');
    await first;
    expect(send).not.toHaveBeenCalled();
  });
  it('starts a new delivery when text arrives as the previous pump finishes', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    const first = answer.append('a.');
    await first;
    await answer.append('a. b.');
    expect(send.mock.calls).toEqual([['a.'], [' b.']]);
  });
  it('does not reject a valid answer because it arrived in more than 1024 deltas', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const answer = createAnswerForwarder(send);
    for (let index = 1; index <= 1025; index++) await answer.append('a'.repeat(index));
    expect(send).toHaveBeenCalledTimes(1);
    await answer.drain();
    expect(send.mock.calls.map(([chunk]) => chunk).join('')).toBe('a'.repeat(1025));
    expect(send).toHaveBeenCalledTimes(2);
    expect(answer.hasDelivered()).toBe(true);
  });
});
