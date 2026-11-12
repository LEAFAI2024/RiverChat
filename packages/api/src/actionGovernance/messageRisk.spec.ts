import { createOutboundMessageAssessor } from './messageRisk';

const assessment = {
  quotation: 'no',
  factors: {
    risk: 0,
    urgency: 0,
    importance: 0,
    sensitivity: 0,
    financialLevel: 0,
    exposure: 0,
    contact: 0,
    amount: 'A0',
    delayImpact: 0,
    legalReputation: 0,
  },
};
const json = JSON.stringify(assessment);
const invalidResponse = 'WHATSAPP_CRS_RESPONSE_INVALID';

function assess(content: unknown) {
  return createOutboundMessageAssessor({
    channel: 'WhatsApp message',
    invalidResponse,
    invoke: async () => ({ content }),
  });
}

it('reads the same CRS assessment from plain text and ordered Responses text blocks', async () => {
  const blocks = [
    { type: 'text', text: json.slice(0, 20) },
    { type: 'text', text: json.slice(20) },
  ];
  await expect(assess(json)({ text: 'Hello' }, 'Hello', false)).resolves.toEqual(assessment);
  await expect(assess(blocks)({ text: 'Hello' }, 'Hello', false)).resolves.toEqual(assessment);
});

it.each([
  ['malformed JSON', 'not JSON'],
  [
    'mixed content',
    [
      { type: 'text', text: json },
      { type: 'image_url', image_url: 'ignored' },
    ],
  ],
  [
    'oversized output',
    [
      { type: 'text', text: json },
      { type: 'text', text: ' '.repeat(8192) },
    ],
  ],
  [
    'invalid factors',
    JSON.stringify({ ...assessment, factors: { ...assessment.factors, risk: -1 } }),
  ],
])('rejects %s without producing a score', async (_name, content) => {
  await expect(assess(content)({ text: 'Hello' }, 'Hello', false)).rejects.toThrow(invalidResponse);
});
