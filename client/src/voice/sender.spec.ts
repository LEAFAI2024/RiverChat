import { Room } from 'livekit-client';
import { VoiceTextBridge } from '../../../vendor/voice/text-bridge/leaf-voice';
import type { TextStreamHandler, TextStreamReader } from 'livekit-client';

it('preserves sender rejection when aborting the network reader rejects', async () => {
  const room = new Room();
  let handler!: TextStreamHandler;
  jest.spyOn(room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  const onReady = jest.fn();
  const onTurn = jest.fn();
  const onError = jest.fn();
  const bridge = new VoiceTextBridge(
    room,
    'session',
    'context',
    {
      onReady,
      onTurn,
      onCancel: jest.fn(),
      onError,
    },
    30000,
  );
  const aborted = new DOMException('The operation was aborted', 'AbortError');
  const readAll = jest.fn().mockRejectedValue(aborted);
  handler({ readAll } as unknown as TextStreamReader, { identity: 'unverified-peer' });
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError.mock.calls[0][0].message).toBe('UNAUTHORIZED_VOICE_SENDER');
  expect(onError.mock.calls[0][0].cause).toBe(aborted);
  expect(readAll.mock.calls[0][0].signal.aborted).toBe(true);
  expect(onReady).not.toHaveBeenCalled();
  expect(onTurn).not.toHaveBeenCalled();
  expect(bridge.getAgentIdentity()).toBeUndefined();
});
