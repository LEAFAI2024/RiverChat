import { SystemMessage, HumanMessage } from '@librechat/agents/langchain/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import { createWhatsAppCrsScorer } from './whatsappCrsScoring';

const factors = {
  risk: 1,
  urgency: 0,
  importance: 1,
  sensitivity: 0,
  financialLevel: 0,
  exposure: 1,
  contact: 1,
  amount: 'A0',
  delayImpact: 0,
  legalReputation: 0,
};

describe('createWhatsAppCrsScorer', () => {
  it('asks only for CRS factors for general WhatsApp content', async () => {
    const invoke = jest.fn(async (_messages: BaseMessage[]) => ({
      content: JSON.stringify({ factors }),
    }));
    const score = createWhatsAppCrsScorer({ invoke, invalidResponse: 'INVALID_CRS_RESPONSE' });

    await expect(
      score({
        text: 'The repair is complete. Thank you for following up.',
        recipientType: 'group',
      }),
    ).resolves.toEqual({ factors });

    const [messages] = invoke.mock.calls[0];
    expect(messages[0]).toBeInstanceOf(SystemMessage);
    expect(messages[1]).toBeInstanceOf(HumanMessage);
    expect(messages[0].content).toContain('Do not create message categories');
    expect(messages[0].content).toContain('configured CRS weights');
  });

  it.each([
    { factors: { ...factors, amount: 'unknown' } },
    { factors: { ...factors, risk: -1 } },
    { category: 'quotation', risk: 0 },
    { factors: { ...factors, extra: true } },
  ])('rejects invalid or non-CRS output: %o', async (response) => {
    const score = createWhatsAppCrsScorer({
      invoke: async () => ({ content: JSON.stringify(response) }),
      invalidResponse: 'INVALID_CRS_RESPONSE',
    });
    await expect(score({ text: 'Any message' })).rejects.toThrow('INVALID_CRS_RESPONSE');
  });

  it('propagates cancellation and does not convert it to an assessment', async () => {
    const controller = new AbortController();
    const invoke = jest.fn(async (_messages: unknown, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return { content: JSON.stringify({ factors }) };
    });
    const score = createWhatsAppCrsScorer({ invoke, invalidResponse: 'INVALID_CRS_RESPONSE' });
    controller.abort();
    await expect(score({ text: 'Any message' }, controller.signal)).rejects.toThrow();
  });
});
