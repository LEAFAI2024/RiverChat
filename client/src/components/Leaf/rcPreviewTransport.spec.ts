import { requestRcPreview } from './rcPreviewTransport';

it('posts to the same origin and accepts an empty 204 response', async () => {
  const fetcher = jest.fn().mockResolvedValue({ status: 204 });
  const signal = new AbortController().signal;
  await expect(
    requestRcPreview('/api/auth/leaf/rc/accounts/ensure', 'token', signal, fetcher, 'POST'),
  ).resolves.toEqual({ status: 204, body: null });
  expect(fetcher).toHaveBeenCalledWith(
    expect.stringContaining('/api/auth/leaf/rc/accounts/ensure'),
    expect.objectContaining({ method: 'POST', credentials: 'same-origin', signal }),
  );
});
it('does not send credentials to a different origin', async () => {
  const fetcher = jest.fn();
  await expect(
    requestRcPreview(
      'https://example.invalid/',
      'token',
      new AbortController().signal,
      fetcher,
      'POST',
    ),
  ).rejects.toThrow('RC_PREVIEW_CROSS_ORIGIN');
  expect(fetcher).not.toHaveBeenCalled();
});
