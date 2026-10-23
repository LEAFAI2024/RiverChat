import { EModelEndpoint, request } from 'librechat-data-provider';
import { bootstrapVoiceConversation } from './bootstrap';

describe('voice conversation bootstrap correlation', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends the bootstrap request ID as a request header', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const post = jest.spyOn(request, 'post').mockResolvedValue({
      conversationId,
      endpoint: EModelEndpoint.openAI,
      model: 'model',
    });
    const signal = new AbortController().signal;

    await bootstrapVoiceConversation(
      EModelEndpoint.openAI,
      undefined,
      'model',
      '764',
      'request-id-for-test',
      signal,
    );

    expect(post).toHaveBeenCalledWith(
      expect.stringContaining('/api/convos/voice-bootstrap'),
      {
        endpoint: EModelEndpoint.openAI,
        model: 'model',
        leafRoom: { type: 'single', groupIds: ['764'] },
      },
      {
        signal,
        timeout: 30000,
        headers: { 'X-Request-ID': 'request-id-for-test' },
      },
    );
  });
});
