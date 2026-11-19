import { privateEmailSendInputSchema } from './sendInput';

test('accepts a new email without optional recipients or attachments', () => {
  const input = {
    action: 'send',
    to: ['recipient@example.com'],
    subject: 'Meeting follow-up',
    text: 'Thank you for your time.',
  };
  expect(privateEmailSendInputSchema.parse(input)).toEqual({
    ...input,
    cc: [],
    bcc: [],
    attachments: [],
  });
});
