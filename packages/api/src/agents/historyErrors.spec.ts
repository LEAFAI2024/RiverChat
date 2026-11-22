import { formatAgentMessages, formatMessage } from '@librechat/agents';
import { selectModelHistory } from './historyErrors';

it('omits failed assistant responses only after preserving conversation ordering', () => {
  const messages = [
    { id: 'user-1', isCreatedByUser: true, error: false },
    { id: 'failed', isCreatedByUser: false, error: true },
    { id: 'user-2', isCreatedByUser: true, error: false },
    { id: 'answer', isCreatedByUser: false, error: false },
  ];
  expect(selectModelHistory(messages).map((message) => message.id)).toEqual([
    'user-1',
    'user-2',
    'answer',
  ]);
  expect(messages).toHaveLength(4);
});

it('retains user messages even if they have an error flag', () => {
  const messages = [{ id: 'user', isCreatedByUser: true, error: true }];
  expect(selectModelHistory(messages)).toEqual(messages);
});

it('keeps OpenIM send status rows out of future model input', () => {
  const messages = [
    { messageId: 'user-1', isCreatedByUser: true, text: 'Send the message' },
    {
      messageId: 'dm:status',
      isCreatedByUser: false,
      text: 'OpenIM accepted the message for sending.',
      socialDelivery: { kind: 'openim', state: 'accepted' },
    },
    { messageId: 'assistant-1', isCreatedByUser: false, text: 'Next answer' },
  ];
  expect(selectModelHistory(messages).map((message) => message.messageId)).toEqual([
    'user-1',
    'assistant-1',
  ]);
});

it('keeps failed assistant error text out of the SDK model input', () => {
  const history = [
    { sender: 'User', text: 'First question', isCreatedByUser: true },
    { sender: 'AI', text: 'TEST_FAILURE', isCreatedByUser: false, error: true },
    { sender: 'User', text: 'Next question', isCreatedByUser: true },
  ];
  const payload = selectModelHistory(history).map((message) => formatMessage({ message }));
  const { messages } = formatAgentMessages(payload as never);
  expect(JSON.stringify(messages)).not.toContain('TEST_FAILURE');
  expect(JSON.stringify(messages)).toContain('Next question');
});
