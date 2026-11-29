import { request } from 'librechat-data-provider';
import { bootstrapMasterConversation } from './masterBootstrap';

describe('Master conversation bootstrap', () => {
  afterEach(() => jest.restoreAllMocks());
  it('sends the verified Group and tab RC selection with a server-resolved model', async () => {
    const conversationId = '22222222-2222-4222-8222-222222222222';
    const post = jest.spyOn(request, 'post').mockResolvedValue({
      conversationId,
      endpoint: 'openAI',
      model: 'model',
    });
    const room = {
      type: 'all-group' as const,
      groupIds: ['1', '2'],
      rcSelection: { id: 'assignment-1', version: 3 },
    };
    await expect(bootstrapMasterConversation(room)).resolves.toMatchObject({
      conversationId,
    });
    expect(post).toHaveBeenCalledWith(expect.stringContaining('/api/convos/master-bootstrap'), {
      leafRoom: room,
    });
  });
  it('accepts an authorized Agent Master response', async () => {
    jest.spyOn(request, 'post').mockResolvedValue({
      conversationId: '22222222-2222-4222-8222-222222222222',
      endpoint: 'agents',
      agent_id: 'master-agent',
      model: 'model',
    });
    await expect(
      bootstrapMasterConversation({ type: 'single', groupIds: ['1'] }),
    ).resolves.toMatchObject({
      endpoint: 'agents',
      agent_id: 'master-agent',
    });
  });
  it('rejects malformed server policy responses', async () => {
    jest.spyOn(request, 'post').mockResolvedValue({
      conversationId: '22222222-2222-4222-8222-222222222222',
      endpoint: 'agents',
      model: 'model',
    });
    await expect(bootstrapMasterConversation({ type: 'single', groupIds: ['1'] })).rejects.toThrow(
      'MASTER_BOOTSTRAP_RESPONSE_INVALID',
    );
  });
});
