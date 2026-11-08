import {
  awaitPrivateEmailConversationPersistence,
  bindPrivateEmailConversationPersistence,
} from './persistence';

it('waits for the exact request conversation persistence without starting another write', async () => {
  const request = {};
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    finish = resolve;
  });
  bindPrivateEmailConversationPersistence(request, 'chat', ready);
  const continued = jest.fn();
  const waiting = awaitPrivateEmailConversationPersistence(request, 'chat').then(continued);
  await Promise.resolve();
  expect(continued).not.toHaveBeenCalled();
  finish();
  await waiting;
  expect(continued).toHaveBeenCalledTimes(1);
  await expect(awaitPrivateEmailConversationPersistence(request, 'another')).rejects.toThrow(
    'EMAIL_ACCESS_DENIED',
  );
  await expect(awaitPrivateEmailConversationPersistence({}, 'chat')).resolves.toBeUndefined();
});

it('does not treat persistence failure as a stored conversation', async () => {
  const request = {};
  const ready = Promise.reject(new Error('store failure'));
  bindPrivateEmailConversationPersistence(request, 'chat', ready);
  await expect(awaitPrivateEmailConversationPersistence(request, 'chat')).rejects.toThrow(
    'store failure',
  );
});
