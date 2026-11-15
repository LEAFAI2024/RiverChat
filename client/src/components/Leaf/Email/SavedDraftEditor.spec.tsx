import { fireEvent, render, screen } from '@testing-library/react';
import SavedDraftEditor from './SavedDraftEditor';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
const draft = {
  to: 'first@example.test',
  cc: '',
  subject: 'Original',
  text: 'Original text',
  revision: 'a'.repeat(64),
  attachments: [{ filename: 'quote.pdf', contentType: 'application/pdf', size: 18 }],
};

test('lets the user edit a draft and decides explicitly whether to send', () => {
  const send = jest.fn();
  const cancel = jest.fn();
  render(<SavedDraftEditor draft={draft} busy={false} onCancel={cancel} onSend={send} />);
  expect(screen.getByText('quote.pdf')).toBeVisible();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_edit_message' }));
  fireEvent.change(screen.getByLabelText('com_ui_email_draft_to'), {
    target: { value: 'second@example.test' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_email_draft_body'), {
    target: { value: 'Edited' },
  });
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_send_message' }));
  expect(send).toHaveBeenCalledWith({
    to: ['second@example.test'],
    cc: [],
    subject: 'Original',
    text: 'Edited',
  });
  expect(cancel).not.toHaveBeenCalled();
});

test('cancel never sends and invalid addresses cannot be submitted', () => {
  const send = jest.fn();
  const cancel = jest.fn();
  render(<SavedDraftEditor draft={draft} busy={false} onCancel={cancel} onSend={send} />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_edit_message' }));
  fireEvent.change(screen.getByLabelText('com_ui_email_draft_to'), { target: { value: 'bad' } });
  expect(screen.getByRole('button', { name: 'com_ui_email_send_message' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_cancel_message' }));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it('disables send, edit and cancel while an operation is in progress', () => {
  const send = jest.fn();
  const cancel = jest.fn();
  render(<SavedDraftEditor draft={draft} busy onCancel={cancel} onSend={send} />);
  expect(screen.getByRole('button', { name: 'com_ui_email_send_message' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'com_ui_email_edit_message' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'com_ui_email_cancel_message' })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it('reports edits for a fresh review and keeps send disabled until that review is ready', () => {
  const onChange = jest.fn();
  const send = jest.fn();
  const { rerender } = render(
    <SavedDraftEditor
      draft={draft}
      busy={false}
      canSend={false}
      onChange={onChange}
      onCancel={jest.fn()}
      onSend={send}
    />,
  );
  expect(onChange).toHaveBeenLastCalledWith({
    to: ['first@example.test'],
    cc: [],
    subject: 'Original',
    text: 'Original text',
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_edit_message' }));
  fireEvent.change(screen.getByLabelText('com_ui_email_draft_body'), {
    target: { value: 'Changed' },
  });
  expect(onChange).toHaveBeenLastCalledWith({
    to: ['first@example.test'],
    cc: [],
    subject: 'Original',
    text: 'Changed',
  });
  expect(screen.getByRole('button', { name: 'com_ui_email_send_message' })).toBeDisabled();
  rerender(
    <SavedDraftEditor
      draft={draft}
      busy={false}
      canSend
      onChange={onChange}
      onCancel={jest.fn()}
      onSend={send}
    />,
  );
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_send_message' }));
  expect(send).toHaveBeenCalledWith({
    to: ['first@example.test'],
    cc: [],
    subject: 'Original',
    text: 'Changed',
  });
});
