import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { getSavedMessageText } from '../officeAssistant';

describe('saved office assistant message text', () => {
  it('skips null content parts and keeps the saved text', () => {
    const message = {
      text: '',
      content: [null, { type: ContentTypes.TEXT, text: 'Saved reply' }],
    } as TMessage;

    expect(getSavedMessageText(message)).toBe('Saved reply');
  });
});
