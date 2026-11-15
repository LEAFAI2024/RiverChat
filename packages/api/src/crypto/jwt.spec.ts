import {
  AGENT_TRIGGER_SCOPE,
  generateAgentTriggerToken,
  generateShortLivedToken,
  isAgentTriggerRequest,
  getSocialAgentTriggerId,
  generateSocialContinuationToken,
  getSocialContinuationClaim,
} from './jwt';

function request(token: string, marker = true) {
  return {
    headers: {
      ...(marker && { 'x-lc-agent-trigger': '1' }),
      authorization: `Bearer ${token}`,
    },
  };
}

describe('agent trigger identity', () => {
  const original = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
  });

  afterAll(() => {
    if (original == null) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = original;
    }
  });

  it('recognizes only a signed trigger scope with its transport marker', () => {
    const trigger = generateAgentTriggerToken('user-1');
    const ordinary = generateShortLivedToken('user-1');

    expect(isAgentTriggerRequest(request(trigger))).toBe(true);
    expect(isAgentTriggerRequest(request(trigger, false))).toBe(false);
    expect(isAgentTriggerRequest(request(ordinary))).toBe(false);
    expect(isAgentTriggerRequest(request('invalid'))).toBe(false);
  });

  it('reads the signed Social target independently of request input', () => {
    const trigger = generateAgentTriggerToken('user-1', '60s', 'saved-agent-a');
    expect(getSocialAgentTriggerId(request(trigger))).toBe('saved-agent-a');
    expect(getSocialAgentTriggerId(request(trigger, false))).toBeUndefined();
    expect(getSocialAgentTriggerId(request(generateAgentTriggerToken('user-1')))).toBeUndefined();
    expect(getSocialAgentTriggerId(request('invalid'))).toBeUndefined();
  });

  it('binds the Social continuation to its server-signed queue lease', () => {
    const claim = { agentId: 'staff', deliveryKey: 'delivery', claimToken: 'lease' };
    const token = generateSocialContinuationToken('user-1', claim);
    expect(getSocialContinuationClaim(request(token))).toEqual({ userId: 'user-1', ...claim });
    expect(isAgentTriggerRequest(request(token))).toBe(true);
    expect(getSocialAgentTriggerId(request(token))).toBe('staff');
    expect(getSocialContinuationClaim(request(token, false))).toBeUndefined();
    expect(
      getSocialContinuationClaim(request(generateAgentTriggerToken('user-1'))),
    ).toBeUndefined();
    expect(getSocialContinuationClaim(request(`${token}bad`))).toBeUndefined();
    expect(() => generateSocialContinuationToken('user-1', { ...claim, claimToken: '' })).toThrow(
      'SOCIAL_CONTINUATION_TOKEN_INVALID',
    );
  });

  it('uses the dedicated trigger scope without changing ordinary tokens', () => {
    const trigger = generateAgentTriggerToken('user-1');
    const payload = JSON.parse(Buffer.from(trigger.split('.')[1], 'base64url').toString()) as {
      id: string;
      scope: string;
    };

    expect(payload).toMatchObject({ id: 'user-1', scope: AGENT_TRIGGER_SCOPE });
    expect(generateShortLivedToken('user-1')).not.toBe(trigger);
  });
});
