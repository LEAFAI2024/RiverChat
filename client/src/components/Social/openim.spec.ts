import { getSDK } from '@openim/wasm-client-sdk';
import type { SocialIMSession } from 'librechat-data-provider';
import { acquireSocialRoomConnection } from './openim';

jest.mock('@openim/wasm-client-sdk', () => ({
  CbEvents: { OnRecvNewMessages: 'OnRecvNewMessages' },
  getSDK: jest.fn(),
  MessageViewType: { History: 1 },
  Platform: { Web: 5 },
  SessionType: { Group: 3 },
}));

function createSdk() {
  return {
    on: jest.fn(),
    off: jest.fn(),
    login: jest.fn().mockResolvedValue({ errCode: 0 }),
    logout: jest.fn().mockResolvedValue({ errCode: 0 }),
    getOneConversation: jest
      .fn()
      .mockResolvedValue({ errCode: 0, data: { conversationID: 'group-conversation' } }),
  };
}

const session: SocialIMSession = {
  principalId: 'user-1',
  hubAddress: 'https://hub.example.test',
  userID: 'openim-user-1',
  token: 'session-token',
  expiresInSeconds: 60,
  apiAddr: 'https://im.example.test',
  wsAddr: 'wss://im.example.test',
};

describe('acquireSocialRoomConnection', () => {
  it('retries a failed logout before creating a fresh SDK session', async () => {
    const previousSdk = createSdk();
    previousSdk.logout
      .mockResolvedValueOnce({ errCode: 500 })
      .mockResolvedValueOnce({ errCode: 0 });
    const nextSdk = createSdk();
    jest
      .mocked(getSDK)
      .mockReturnValueOnce(previousSdk as never)
      .mockReturnValueOnce(nextSdk as never);

    const connection = await acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await expect(connection.release()).rejects.toThrow('SOCIAL_IM_LOGOUT_FAILED');

    const recovered = await acquireSocialRoomConnection(session, 'group-1', jest.fn());

    expect(previousSdk.logout).toHaveBeenCalledTimes(2);
    expect(nextSdk.login).toHaveBeenCalledTimes(1);
    expect(nextSdk.getOneConversation).toHaveBeenCalledTimes(1);
    await recovered.release();
    expect(nextSdk.logout).toHaveBeenCalledTimes(1);
  });
});
