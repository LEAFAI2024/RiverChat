import { isNewAgentChatRequest } from './existingChatGuard';
import { allowLeafGeneration } from '../leaf/login/guards';

describe('new agent chat admission', () => {
  it.each([undefined, null, '', 'new'])(
    'skips only the existing-conversation lookup for new placeholder %p',
    (conversationId) => {
      expect(isNewAgentChatRequest('agents', conversationId)).toBe(true);
    },
  );

  it('preserves the existing lookup for saved IDs, invalid inputs and resume', () => {
    expect(isNewAgentChatRequest('agents', '75cceee3-dbf4-4784-b563-276259be63bb')).toBe(false);
    expect(isNewAgentChatRequest('agents', 0)).toBe(false);
    expect(isNewAgentChatRequest('resume', undefined)).toBe(false);
    expect(isNewAgentChatRequest('resume', 'new')).toBe(false);
    expect(isNewAgentChatRequest('RESUME', 'new')).toBe(false);
  });

  it('still rejects generation for a disabled LEAF principal', () => {
    const status = jest.fn().mockReturnThis();
    const json = jest.fn();
    const req = { user: { provider: 'leaf' } } as unknown as Parameters<
      typeof allowLeafGeneration
    >[0];
    const res = { status, json } as unknown as Parameters<typeof allowLeafGeneration>[1];
    expect(allowLeafGeneration(req, res, undefined, { LEAF_LOGIN_ENABLED: 'false' })).toBe(false);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'LEAF_LOGIN_DISABLED' }));
  });
});
