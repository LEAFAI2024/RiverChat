import { request } from 'librechat-data-provider';
import { bootstrapMasterConversation } from './masterBootstrap';

describe('Master conversation bootstrap', () => {
  afterEach(() => jest.restoreAllMocks());
  it('creates the Group-bound conversation using the configured model', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const post = jest
      .spyOn(request, 'post')
      .mockResolvedValue({ conversationId, endpoint: 'openAI', model: 'model' });
    const room = { type: 'all-group' as const, groupIds: ['1', '2'] };
    await expect(bootstrapMasterConversation(room, 'model')).resolves.toMatchObject({
      conversationId,
    });
    expect(post).toHaveBeenCalledWith(expect.stringContaining('/api/convos/master-bootstrap'), {
      endpoint: 'openAI',
      model: 'model',
      leafRoom: room,
    });
  });
  it('rejects an invalid or different model response', async () => {
    jest.spyOn(request, 'post').mockResolvedValue({
      conversationId: '22222222-2222-4222-8222-222222222222',
      endpoint: 'openAI',
      model: 'different',
    });
    await expect(
      bootstrapMasterConversation({ type: 'single', groupIds: ['1'] }, 'model'),
    ).rejects.toThrow('MASTER_BOOTSTRAP_RESPONSE_INVALID');
  });
});
