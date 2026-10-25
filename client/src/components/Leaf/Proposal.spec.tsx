import { fireEvent, render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import type { DraftTarget } from './draft';
import { WorkSelectionProvider } from '~/components/Chat/Selection/context';
import { workDraftMessage } from '../../../test/workDraft';
import Proposal from './Proposal';

jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
const target: DraftTarget = { kind: 'task', groupId: '764', id: 2032 };
const request: TMessage = {
  messageId: 'request',
  conversationId: 'chat',
  parentMessageId: null,
  isCreatedByUser: true,
  text: 'Change description',
};
const answer = (messageId: string, description: string) =>
  workDraftMessage(target, { description }, messageId);

test('only shows the proposal on the active branch, not the last sibling in storage', () => {
  const apply = jest.fn();
  render(
    <WorkSelectionProvider
      messages={[request, answer('active', 'Visible branch'), answer('other', 'Other branch')]}
      draftMessageId="active"
    >
      <Proposal target={target} onApply={apply} />
    </WorkSelectionProvider>,
  );
  expect(screen.getByText('Visible branch')).toBeVisible();
  expect(screen.queryByText('Other branch')).not.toBeInTheDocument();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
  expect(apply).toHaveBeenCalledWith({ description: 'Visible branch' });
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test('missing active branch fails closed even with a valid stored proposal', () => {
  render(
    <WorkSelectionProvider messages={[request, answer('answer', 'Change')]}>
      <Proposal target={target} onApply={jest.fn()} />
    </WorkSelectionProvider>,
  );
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test('field clearing is explicit and a blocked form cannot apply the proposal', () => {
  const apply = jest.fn();
  render(
    <WorkSelectionProvider messages={[request, answer('answer', '')]} draftMessageId="answer">
      <Proposal target={target} onApply={apply} disabled />
    </WorkSelectionProvider>,
  );
  expect(screen.getByText('com_ui_leaf_work_draft_clear')).toBeVisible();
  expect(screen.getByRole('button')).toBeDisabled();
  fireEvent.click(screen.getByRole('button'));
  expect(apply).not.toHaveBeenCalled();
});
