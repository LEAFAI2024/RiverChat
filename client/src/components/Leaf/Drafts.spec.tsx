import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { LeafDraft, LeafRoom } from 'librechat-data-provider';
import Drafts from './Drafts';

/** Synthetic hook results and DOM primitives test rendering only, not native authentication. */
const mockDrafts = jest.fn();
const mockSave = jest.fn();
const mockUpload = jest.fn();
jest.mock('~/data-provider/Leaf', () => ({
  useLeafDrafts: (accountId: string, ready: boolean) => mockDrafts(accountId, ready),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('@librechat/client', () => {
  const dialog = jest.requireActual('@radix-ui/react-dialog');
  return {
    Dialog: dialog.Root,
    DialogContent: dialog.Content,
    DialogTitle: dialog.Title,
    Button: ({
      variant: _variant,
      size: _size,
      asChild,
      ...props
    }: ComponentProps<'button'> & { variant?: string; size?: string; asChild?: boolean }) =>
      asChild ? <>{props.children}</> : <button {...props} />,
    Label: (props: ComponentProps<'label'>) => <label {...props} />,
    Textarea: (props: ComponentProps<'textarea'>) => <textarea {...props} />,
  };
});

function room(groupIds: string[], state: LeafRoom['state'] = 'READY'): LeafRoom {
  return {
    type: groupIds.length === 1 ? 'single' : 'all-group',
    groupIds,
    state,
    updatedAt: '2026-09-28T00:00:00Z',
  };
}

function draft(index: number, groupIds: string[], text: string): LeafDraft {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    room: { type: groupIds.length === 1 ? 'single' : 'all-group', groupIds },
    text,
    updatedAt: '2026-09-28T00:00:00Z',
  };
}

const syntheticSaved = [
  draft(1, ['1'], 'synthetic saved group 1'),
  draft(2, ['2'], 'synthetic saved group 2'),
  draft(3, ['3'], 'synthetic saved group 3'),
  draft(4, ['1', '2'], 'synthetic saved selected pair'),
  draft(5, ['1', '3'], 'synthetic saved mixed scope'),
];
const syntheticPending = [
  draft(11, ['1'], 'synthetic pending group 1'),
  draft(12, ['2'], 'synthetic pending group 2'),
  draft(13, ['3'], 'synthetic pending group 3'),
  draft(14, ['1', '2'], 'synthetic pending selected pair'),
  draft(15, ['1', '3'], 'synthetic pending mixed scope'),
].map((entry) => ({ requestId: entry.id, draft: entry }));

describe('Drafts scope-bound rendering with synthetic fixtures', () => {
  beforeEach(() => {
    mockDrafts.mockReturnValue({
      saved: { data: syntheticSaved, error: null },
      pending: { data: syntheticPending, error: null },
      save: { mutateAsync: mockSave, isLoading: false, error: null },
      upload: { mutateAsync: mockUpload, isLoading: false, error: null },
    });
  });

  test.each(['STALE', 'REVOKED', 'SYNC_REQUIRED'] as const)(
    '%s room renders no saved or pending text, editor or actions',
    (state) => {
      const { container } = render(
        <Drafts accountId="synthetic-A" room={room(['1'], state)} ready />,
      );
      expect(screen.getByRole('status').textContent).toBe('com_ui_leaf_incomplete');
      expect(container.querySelector('details')).toBeNull();
      expect(screen.queryByText(/synthetic (saved|pending)/)).toBeNull();
      expect(screen.queryByLabelText('com_ui_leaf_draft_text')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
      expect(mockSave).not.toHaveBeenCalled();
      expect(mockUpload).not.toHaveBeenCalled();
    },
  );

  test('missing room cannot inherit a scope from loaded saved or pending drafts', () => {
    render(<Drafts accountId="synthetic-A" room={null} ready />);
    expect(screen.getByRole('status').textContent).toBe('com_ui_leaf_choose_group');
    expect(screen.queryByText('com_ui_leaf_incomplete')).toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending)/)).toBeNull();
    expect(screen.queryByLabelText('com_ui_leaf_draft_text')).toBeNull();
  });

  test('not-ready account hides all draft content even when room and fixtures are READY', () => {
    render(<Drafts accountId="synthetic-A" room={room(['1', '2'])} ready={false} />);
    expect(mockDrafts).toHaveBeenCalledWith('synthetic-A', false);
    expect(screen.getByRole('status').textContent).toBe('com_ui_leaf_incomplete');
    expect(screen.queryByText(/synthetic (saved|pending)/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('READY single Group renders only drafts completely contained in that Group', () => {
    render(<Drafts accountId="synthetic-A" room={room(['1'])} ready />);
    fireEvent.click(screen.getByText(/com_ui_leaf_drafts/));
    expect(mockDrafts).toHaveBeenCalledWith('synthetic-A', true);
    expect(screen.getByText(/synthetic saved group 1/)).not.toBeNull();
    expect(screen.getByText(/synthetic pending group 1/)).not.toBeNull();
    expect(screen.getByLabelText('com_ui_leaf_draft_text')).not.toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending) group [23]/)).toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending) selected pair/)).toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending) mixed scope/)).toBeNull();
  });

  test('READY selectable All Group renders subsets but never outside or mixed scopes', () => {
    render(<Drafts accountId="synthetic-A" room={room(['1', '2'])} ready />);
    fireEvent.click(screen.getByText(/com_ui_leaf_drafts/));
    expect(screen.getByText(/synthetic saved group 1/)).not.toBeNull();
    expect(screen.getByText(/synthetic saved group 2/)).not.toBeNull();
    expect(screen.getByText(/synthetic pending group 1/)).not.toBeNull();
    expect(screen.getByText(/synthetic pending group 2/)).not.toBeNull();
    expect(screen.getByText(/synthetic saved selected pair/)).not.toBeNull();
    expect(screen.getByText(/synthetic pending selected pair/)).not.toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending) group 3/)).toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending) mixed scope/)).toBeNull();
  });

  test('scope narrowing and then revocation hide previously rendered text without discarding fixtures', () => {
    const view = render(<Drafts accountId="synthetic-A" room={room(['1', '2'])} ready />);
    expect(screen.getByText(/synthetic saved selected pair/)).not.toBeNull();
    view.rerender(<Drafts accountId="synthetic-A" room={room(['1'])} ready />);
    expect(screen.queryByText(/synthetic (saved|pending) group 2/)).toBeNull();
    expect(screen.queryByText(/synthetic (saved|pending) selected pair/)).toBeNull();
    expect(screen.getByText(/synthetic saved group 1/)).not.toBeNull();
    view.rerender(<Drafts accountId="synthetic-A" room={room(['1'], 'REVOKED')} ready={false} />);
    expect(screen.queryByText(/synthetic (saved|pending)/)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('com_ui_leaf_incomplete');
  });
  test('draft failures stay visible outside the closed disclosure', () => {
    mockDrafts.mockReturnValue({
      saved: { data: [], error: new Error('failed') },
      pending: { data: [], error: null },
      save: { mutateAsync: mockSave, isLoading: false, error: null },
      upload: { mutateAsync: mockUpload, isLoading: false, error: null },
    });
    const { container } = render(<Drafts accountId="synthetic-A" room={room(['1'])} ready />);
    expect(container.querySelector('details')).not.toHaveAttribute('open');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('com_ui_leaf_draft_failed');
    expect(alert.closest('details')).toBeNull();
    expect(alert).toBeVisible();
  });
  test('menu mode keeps pending and failure status visible while the draft editor is closed', () => {
    mockDrafts.mockReturnValue({
      saved: { data: syntheticSaved, error: null },
      pending: { data: syntheticPending, error: null },
      save: { mutateAsync: mockSave, isLoading: false, error: new Error('failed') },
      upload: { mutateAsync: mockUpload, isLoading: false, error: null },
    });
    render(
      <Drafts
        accountId="synthetic-A"
        room={room(['1'])}
        ready
        open={false}
        onOpenChange={jest.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText('com_ui_leaf_draft_text')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_pending');
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_draft_failed');
    expect(screen.getByRole('alert')).toBeVisible();
  });
});
