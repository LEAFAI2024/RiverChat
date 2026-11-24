jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn() },
  runAsSystem: (callback) => callback(),
}));

jest.mock('@librechat/api', () => ({
  createOpenIMClient: jest.fn(),
  createSocialRoomRevocationWorker: jest.fn(() => ({ process: jest.fn() })),
  registerShutdownTask: jest.fn(),
}));

jest.mock('~/models', () => ({}));
jest.mock('~/server/services/socialOpenIM', () => ({ getOpenIMConfig: jest.fn() }));

const { createSocialRoomRevocationWorker, registerShutdownTask } = require('@librechat/api');
const { getOpenIMConfig } = require('~/server/services/socialOpenIM');
const { startSocialRoomRevocationWorker } = require('../socialRoomRevocations');

describe('startSocialRoomRevocationWorker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getOpenIMConfig.mockReturnValue(undefined);
  });

  it('starts with default room settings when no config is provided', async () => {
    const stop = startSocialRoomRevocationWorker(undefined, {
      socialRoomRevocationQueue: { claim: jest.fn() },
    });

    expect(createSocialRoomRevocationWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: expect.any(Object),
        getOpenIMClient: expect.any(Function),
      }),
    );
    expect(registerShutdownTask).toHaveBeenCalledWith(
      'Social room revocation worker',
      expect.any(Function),
      expect.objectContaining({ phase: 'pre-drain', priority: 15 }),
    );

    await stop();
  });
});
