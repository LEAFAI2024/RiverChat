import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { PermissionTypes } from 'librechat-data-provider';
import type { LeafContext } from 'librechat-data-provider';
import type { ReactNode, ComponentProps } from 'react';
import { RefreshFailure } from '~/data-provider/Leaf/lifecycle';
import GroupSwitchComponent from './GroupSwitch';

const mockNavigate = jest.fn();
const mockSelect = jest.fn();
const mockRefresh = jest.fn();
const mockAuth = jest.fn();
const mockCanReadTasks = jest.fn((_permission: PermissionTypes, _leafOnly: boolean) => true);
const mockContext = jest.fn();
const mockMutation = jest.fn();
const mockRefreshHook = jest.fn();
const mockParams = jest.fn();
const mockBoundRoom = jest.fn();
const mockAvailableProjects = jest.fn();
const mockLocalize = jest.fn(
  (key: string, _values?: { groups?: string; total?: string; id?: string; count?: number }) => key,
);
const GroupSwitch = () => <GroupSwitchComponent />;
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => mockParams(),
}));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/components/Leaf/FeatureAccess', () => ({
  useFeatureAccess: (permission: PermissionTypes, leafOnly: boolean) =>
    mockCanReadTasks(permission, leafOnly),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => mockLocalize }));
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: () => ({ context: mockContext(), refresh: mockRefreshHook() }),
  useSelectLeafRoom: () => mockMutation(),
  useLeafConversationRoom: () => mockBoundRoom(),
}));
jest.mock('~/data-provider/Leaf/availableProjects', () => ({
  useAvailableRiverChatProjects: (...args: unknown[]) => mockAvailableProjects(...args),
}));
jest.mock('./Drafts', () => ({ __esModule: true, default: () => null }));
jest.mock('~/data-provider/Leaf/composer-provider', () => ({ LeafComposerStatus: () => null }));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => <button aria-label="Sidebar" />);
jest.mock('@ariakit/react', () => {
  const React: typeof import('react') = jest.requireActual('react');
  return {
    MenuButton: ({
      children,
      render,
      onKeyDown,
      ...props
    }: {
      children?: React.ReactNode;
      render: React.ReactElement;
      onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>;
      [key: string]: unknown;
    }) =>
      React.cloneElement(render, {
        ...props,
        children,
        onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
          onKeyDown?.(event);
          if (!event.defaultPrevented && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            event.currentTarget.click();
          }
        },
      } as ComponentProps<'button'>),
  };
});
jest.mock('@librechat/client', () => {
  const React: typeof import('react') = jest.requireActual('react');
  const dialog = jest.requireActual('@radix-ui/react-dialog');
  return {
    DropdownPopup: ({
      trigger,
      items,
      isOpen,
      setIsOpen,
    }: {
      trigger: React.ReactElement;
      items: Array<{
        id: string;
        label?: string;
        show?: boolean;
        disabled?: boolean;
        onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
      }>;
      isOpen: boolean;
      setIsOpen: (open: boolean) => void;
    }) => (
      <>
        {React.cloneElement(trigger, { onClick: () => setIsOpen(!isOpen) })}
        {isOpen && (
          <div role="menu">
            {items
              .filter((item) => item.show !== false)
              .map((item) => (
                <button
                  key={item.id}
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={(event) => {
                    item.onClick?.(event);
                    setIsOpen(false);
                  }}
                >
                  {item.label}
                </button>
              ))}
          </div>
        )}
      </>
    ),
    Dialog: dialog.Root,
    DialogContent: dialog.Content,
    DialogTitle: dialog.Title,
    Button: React.forwardRef<
      HTMLButtonElement,
      ComponentProps<'button'> & { variant?: string; size?: string; asChild?: boolean }
    >(({ variant: _variant, size: _size, asChild, ...props }, ref) =>
      asChild ? <>{props.children}</> : <button ref={ref} {...props} />,
    ),
    Label: (props: ComponentProps<'label'>) => <label {...props} />,
    Select: ({
      children,
      value,
      disabled,
      onValueChange,
    }: {
      children: ReactNode;
      value: string;
      disabled?: boolean;
      onValueChange: (value: string) => void;
    }) => (
      <select
        aria-label="group-select"
        value={value}
        disabled={disabled}
        onChange={(event) => onValueChange(event.target.value)}
      >
        <option value="" />
        {children}
      </select>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
    SelectItem: (props: ComponentProps<'option'>) => <option {...props} />,
    Checkbox: ({
      checked,
      disabled,
      onCheckedChange,
      'aria-label': label,
    }: {
      checked: boolean;
      disabled: boolean;
      onCheckedChange: (checked: boolean) => void;
      'aria-label': string;
    }) => (
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.target.checked)}
      />
    ),
  };
});

function openWorkspaceMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'com_ui_leaf_workspace_actions' }), {
    key: 'Enter',
  });
}

function context(): Omit<LeafContext, 'cacheKey'> {
  return {
    accountId: 'A',
    room: null,
    cacheMaxAgeMs: 72 * 3600000,
    sessionExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    servedAt: new Date().toISOString(),
    groups: ['1', '2'].map((groupId) => ({
      groupId,
      name: groupId === '1' ? 'KL' : 'Penang',
      roles: ['ROLE_MANAGER'],
      state: 'FRESH',
      lastError: null,
      snapshot: {
        version: 'AR-test',
        payloadHash: 'test',
        payload: '{}',
        capturedAt: new Date().toISOString(),
      },
    })),
  };
}
describe('GroupSwitch shell', () => {
  beforeEach(() => {
    mockCanReadTasks.mockReturnValue(true);
    mockParams.mockReturnValue({ conversationId: 'new' });
    mockBoundRoom.mockReturnValue({ data: null, error: null });
    mockAuth.mockReturnValue({ user: { id: 'A', provider: 'leaf' } });
    mockContext.mockReturnValue({ data: context(), locked: false, error: null });
    mockSelect.mockResolvedValue({ state: 'READY' });
    mockMutation.mockReturnValue({ mutateAsync: mockSelect, isLoading: false, error: null });
    mockRefresh.mockResolvedValue({ success: true });
    mockRefreshHook.mockReturnValue({ refresh: mockRefresh, error: null, isRefreshing: false });
    mockAvailableProjects.mockReturnValue({
      data: ['1', '2', '3', 'A1', 'A2', 'beta', 'g10', 'g2', 'z'].map((groupId) => ({
        groupId,
        name: groupId,
      })),
      isLoading: false,
      error: null,
    });
  });
  test('saved chat does not show the removed Related work control', () => {
    mockParams.mockReturnValue({ conversationId: 'existing' });
    render(<GroupSwitchComponent />);
    expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_title' })).toBeNull();
  });
  test('new chat has no Related work control before it is saved', () => {
    render(<GroupSwitch />);
    expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_title' })).toBeNull();
  });
  test('shows the workspace picker before a new user selects a group', async () => {
    render(<GroupSwitch />);
    expect(screen.getByText('com_ui_rc_auto_workspace_label')).toBeInTheDocument();
    const picker = screen.getByLabelText('group-select');
    expect(picker.parentElement).not.toHaveClass('md:hidden');

    fireEvent.change(picker, { target: { value: 'group:1' } });

    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['1'] }),
    );
  });
  test('explains first-login access setup when no workspace is available', () => {
    const value = context();
    value.groups = [];
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_access_no_group');
    expect(screen.getByLabelText('group-select')).toBeDisabled();
  });
  test('shows an in-progress check instead of declaring no workspace on first login', () => {
    const value = context();
    value.groups = [];
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockRefreshHook.mockReturnValue({ refresh: mockRefresh, error: null, isRefreshing: true });

    render(<GroupSwitch />);

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_first_access_checking');
    expect(screen.queryByText('com_ui_leaf_access_no_group')).toBeNull();
    expect(screen.getByLabelText('group-select')).toBeDisabled();
  });
  test('offers a retry in the first-login workspace picker when access verification fails', async () => {
    const value = context();
    value.groups = [];
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new Error('sync failed'),
      isRefreshing: false,
    });

    render(<GroupSwitch />);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_first_access_failed');
    expect(screen.queryByText('com_ui_leaf_access_no_group')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledWith('manual'));
  });
  test('places the mobile assistant alongside the group and workspace menu', () => {
    render(<GroupSwitchComponent headerAction={<button type="button" aria-label="Assistant" />} />);
    const assistant = screen.getByRole('button', { name: 'Assistant' });
    expect(assistant.parentElement).toHaveClass('ms-auto', 'md:hidden');
    expect(assistant.parentElement?.parentElement).toContainElement(screen.getByRole('combobox'));
    expect(screen.queryByRole('button', { name: 'com_ui_leaf_workspace_actions' })).toBeNull();
  });
  test('does not offer Related work without Task read access', () => {
    mockParams.mockReturnValue({ conversationId: 'existing' });
    mockCanReadTasks.mockReturnValue(false);
    mockCanReadTasks.mockClear();
    render(<GroupSwitch />);
    expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_title' })).toBeNull();
  });
  test('lists only verified groups in natural English order and preserves selected IDs', async () => {
    const value = context();
    value.groups = [
      { ...value.groups[0], groupId: 'z', name: 'zeta' },
      { ...value.groups[0], groupId: 'g10', name: 'villa 10' },
      { ...value.groups[0], groupId: 'g2', name: 'Villa 2' },
      { ...value.groups[0], groupId: 'A1', name: 'alpha' },
      { ...value.groups[0], groupId: 'A2', name: 'Alpha' },
      { ...value.groups[1], groupId: 'beta', name: 'Beta', state: 'STALE' },
    ];
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      '',
      'alpha',
      'Alpha',
      'Villa 2',
      'villa 10',
      'zeta',
      'com_ui_leaf_all_groups',
    ]);
    expect(screen.queryByRole('option', { name: 'Beta' })).toBeNull();

    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'group:g10' } });
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['g10'] }),
    );
  });
  test('existing unbound conversation never inherits saved account room', () => {
    const value = context();
    value.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockParams.mockReturnValue({ conversationId: 'existing' });
    render(<GroupSwitch />);
    expect((screen.getByLabelText('group-select') as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('alert').textContent).toBe('com_ui_leaf_unscoped');
  });
  test.each(['isLoading', 'isFetching'])(
    'hides unresolved workspace controls while the binding is %s',
    (pendingFlag) => {
      mockParams.mockReturnValue({ conversationId: 'existing' });
      mockBoundRoom.mockReturnValue({ data: undefined, error: null, [pendingFlag]: true });
      const { rerender } = render(<GroupSwitchComponent />);
      expect(screen.queryByText('com_ui_rc_auto_workspace_label')).toBeNull();
      expect(screen.queryByText('com_ui_leaf_unavailable_groups_hidden')).toBeNull();
      expect(screen.queryByText('com_ui_leaf_unscoped')).toBeNull();
      expect(screen.queryByText('com_ui_leaf_incomplete')).toBeNull();
      expect(screen.queryByLabelText('group-select')).toBeNull();
      expect(screen.queryByRole('button', { name: 'com_ui_leaf_workspace_actions' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_title' })).toBeNull();
      expect(mockSelect).not.toHaveBeenCalled();
      mockBoundRoom.mockReturnValue({
        data: {
          type: 'single',
          groupIds: ['1'],
          state: 'READY',
          updatedAt: new Date().toISOString(),
        },
        error: null,
        isLoading: false,
        isFetching: false,
      });
      rerender(<GroupSwitchComponent />);
      expect(screen.queryByText('com_ui_loading')).toBeNull();
      expect(screen.getByLabelText('group-select')).toBeEnabled();
      expect(screen.getByLabelText('group-select')).toHaveValue('group:1');
      expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_title' })).toBeNull();
    },
  );
  test('does not label groups inaccessible while project access is still loading', () => {
    mockAvailableProjects.mockReturnValue({ data: undefined, isLoading: true, error: null });
    render(<GroupSwitch />);
    expect(screen.queryByText('com_ui_leaf_unavailable_groups_hidden')).toBeNull();
    expect(screen.queryByText('com_ui_leaf_access_no_group')).toBeNull();
  });
  test.each(['missing', 'failed', 'revoked'])(
    'pending binding resolves to a definitive %s state without inheriting the account room',
    (outcome) => {
      mockParams.mockReturnValue({ conversationId: 'existing' });
      mockBoundRoom.mockReturnValue({ data: undefined, error: null, isLoading: true });
      const { rerender } = render(<GroupSwitch />);
      expect(screen.queryByRole('alert')).toBeNull();
      mockBoundRoom.mockReturnValue({
        data:
          outcome === 'revoked'
            ? {
                type: 'single',
                groupIds: ['1'],
                state: 'REVOKED',
                updatedAt: new Date().toISOString(),
              }
            : null,
        error: outcome === 'failed' ? new Error('room denied') : null,
        isLoading: false,
        isFetching: false,
      });
      rerender(<GroupSwitch />);
      expect(screen.queryByText('com_ui_loading')).toBeNull();
      expect(
        screen.getByText(outcome === 'revoked' ? 'com_ui_leaf_incomplete' : 'com_ui_leaf_unscoped'),
      ).toBeVisible();
      if (outcome === 'failed')
        expect(screen.getByText('com_ui_leaf_operation_failed')).toBeVisible();
    },
  );
  test('account switch waits for the new binding rather than reporting it absent', () => {
    mockParams.mockReturnValue({ conversationId: 'existing' });
    const binding = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockBoundRoom.mockReturnValue({ data: binding, error: null, isLoading: false });
    const { rerender } = render(<GroupSwitch />);
    expect(screen.getByLabelText('group-select')).toHaveValue('group:1');
    mockAuth.mockReturnValue({ user: { id: 'B', provider: 'leaf' } });
    mockContext.mockReturnValue({
      data: { ...context(), accountId: 'B' },
      locked: false,
      error: null,
    });
    mockBoundRoom.mockReturnValue({ data: undefined, error: null, isLoading: true });
    rerender(<GroupSwitch />);
    expect(screen.queryByText('com_ui_rc_auto_workspace_label')).toBeNull();
    expect(screen.queryByText('com_ui_leaf_unscoped')).toBeNull();
    expect(screen.queryByLabelText('group-select')).toBeNull();
    mockBoundRoom.mockReturnValue({
      data: { ...binding, groupIds: ['2'] },
      error: null,
      isLoading: false,
    });
    rerender(<GroupSwitch />);
    expect(screen.getByLabelText('group-select')).toHaveValue('group:2');
    expect(screen.getByLabelText('group-select')).toBeEnabled();
    expect(mockSelect).not.toHaveBeenCalled();
  });
  test('an errored conversation query cannot reuse retained READY data', () => {
    mockParams.mockReturnValue({ conversationId: 'existing' });
    mockBoundRoom.mockReturnValue({
      data: {
        type: 'single',
        groupIds: ['1'],
        state: 'READY',
        updatedAt: new Date().toISOString(),
      },
      error: new Error('room denied'),
    });
    render(<GroupSwitch />);
    expect((screen.getByLabelText('group-select') as HTMLSelectElement).value).toBe('');
    expect(screen.getAllByRole('alert').map((element) => element.textContent)).toContain(
      'com_ui_leaf_unscoped',
    );
    expect(screen.queryByText(/com_ui_leaf_state_ready/)).toBeNull();
  });
  test('existing conversation shows its immutable room rather than account preference', () => {
    const value = context();
    value.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockParams.mockReturnValue({ conversationId: 'existing' });
    mockBoundRoom.mockReturnValue({
      data: {
        type: 'single',
        groupIds: ['2'],
        state: 'READY',
        updatedAt: new Date().toISOString(),
      },
      error: null,
    });
    render(<GroupSwitch />);
    expect((screen.getByLabelText('group-select') as HTMLSelectElement).value).toBe('group:2');
  });
  test('new conversation uses account preference rather than an existing conversation binding', () => {
    const value = context();
    value.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockBoundRoom.mockReturnValue({
      data: { ...value.room, groupIds: ['2'] },
      error: null,
    });
    render(<GroupSwitch />);
    expect((screen.getByLabelText('group-select') as HTMLSelectElement).value).toBe('group:1');
  });
  test('selection from an existing conversation opens new chat without replacing its displayed binding', async () => {
    const binding = {
      type: 'single',
      groupIds: ['2'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockParams.mockReturnValue({ conversationId: 'existing' });
    mockBoundRoom.mockReturnValue({ data: binding, error: null });
    render(<GroupSwitch />);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'group:1' } });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/c/new'));
    expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['1'] });
    expect((screen.getByLabelText('group-select') as HTMLSelectElement).value).toBe('group:2');
    expect(binding.groupIds).toEqual(['2']);
  });
  test('non-LEAF native accounts do not render or mount LEAF hooks', () => {
    mockAuth.mockReturnValue({ user: { id: 'B', provider: 'local' } });
    render(<GroupSwitch />);
    expect(screen.queryByRole('region')).toBeNull();
    expect(mockContext).not.toHaveBeenCalled();
  });
  test('does not guess initial group, navigates only after confirmed selection', async () => {
    render(<GroupSwitch />);
    expect((screen.getByLabelText('group-select') as HTMLSelectElement).value).toBe('');
    expect(mockSelect).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'group:2' } });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/c/new'));
    expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['2'] });
  });
  test('allows a snapshot-backed Group with empty Login role codes', async () => {
    const value = context();
    value.groups[0].roles = [];
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    expect((screen.getByRole('option', { name: /KL/ }) as HTMLOptionElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'group:1' } });
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['1'] }),
    );
  });
  test('All Group submits every selected source id and permits selective subsets', async () => {
    render(<GroupSwitch />);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Penang' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_apply' }));
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'all-group', groupIds: ['1'] }),
    );
  });
  test('All Group can clear a large default selection and apply only chosen verified Groups', async () => {
    const value = context();
    value.groups[1].state = 'INVALID';
    value.groups[1].snapshot = undefined;
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'all' } });
    expect(mockLocalize).toHaveBeenCalledWith('com_ui_leaf_selected_group');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_clear_selection' }));
    expect(screen.getByRole('button', { name: 'com_ui_leaf_apply' })).toBeDisabled();
    expect(mockSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_select_available' }));
    expect(screen.getByRole('checkbox', { name: 'KL' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Penang' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_apply' }));
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'all-group', groupIds: ['1'] }),
    );
  });
  test('failed selection never navigates and error state is explicit', async () => {
    mockSelect.mockRejectedValue(new Error('server denied'));
    mockMutation.mockReturnValue({
      mutateAsync: mockSelect,
      isLoading: false,
      error: new Error('server denied'),
    });
    render(<GroupSwitch />);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'group:1' } });
    await waitFor(() => expect(mockSelect).toHaveBeenCalled());
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('com_ui_leaf_operation_failed');
  });
  test('an unavailable selected Group is hidden and can be removed from the saved scope', async () => {
    const value = context();
    value.groups[0].state = 'INVALID';
    value.room = {
      type: 'all-group',
      groupIds: ['1', '2'],
      state: 'SYNC_REQUIRED',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    openWorkspaceMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'com_ui_leaf_edit_scope' }));
    expect(screen.queryByRole('checkbox', { name: 'KL' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_remove_unavailable_group' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_apply' }));
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'all-group', groupIds: ['2'] }),
    );
    expect(value.room.groupIds).toEqual(['1', '2']);
  });
  test('a removed Group remains explicit until the user removes it from the proposed scope', async () => {
    const value = context();
    value.room = {
      type: 'all-group',
      groupIds: ['1', 'removed-source-id'],
      state: 'REVOKED',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    openWorkspaceMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'com_ui_leaf_edit_scope' }));
    const apply = screen.getByRole('button', { name: 'com_ui_leaf_apply' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(mockSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_remove_unavailable_group' }));
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ type: 'all-group', groupIds: ['1'] }),
    );
    expect(value.room.groupIds).toEqual(['1', 'removed-source-id']);
  });
  test('an empty aggregate selection cannot be applied', () => {
    render(<GroupSwitch />);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'KL' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Penang' }));
    expect(
      (screen.getByRole('button', { name: 'com_ui_leaf_apply' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(mockSelect).not.toHaveBeenCalled();
  });
  test('incomplete restored scope stays visible without the old refresh action', () => {
    const value = context();
    value.groups[0].state = 'INVALID';
    value.room = {
      type: 'all-group',
      groupIds: ['1', '2'],
      state: 'SYNC_REQUIRED',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new Error('failed'),
      isRefreshing: false,
    });
    render(<GroupSwitch />);
    expect(screen.getAllByRole('alert').map((element) => element.textContent)).toContain(
      'com_ui_leaf_incomplete',
    );
    openWorkspaceMenu();
    expect(screen.queryByRole('menuitem', { name: 'com_ui_leaf_refresh' })).toBeNull();
  });
  test('structured sync failures stay out of the chat controls while unavailable Groups remain disabled', () => {
    const value = context();
    value.groups[1].state = 'INVALID';
    value.groups[1].snapshot = undefined;
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new RefreshFailure({
        success: false,
        requestId: 'test-refresh',
        reason: 'open',
        groups: [
          { groupId: '1', success: true, version: 'AR-test' },
          { groupId: '2', success: false, errorCode: 'ACCESS_NO_GROUP_ACCESS' },
          { groupId: '3', success: false, errorCode: 'ACCESS_TRANSPORT_FAILED' },
        ],
      }),
      isRefreshing: false,
    });
    render(<GroupSwitch />);
    expect(screen.queryByText('com_ui_leaf_groups_sync_failed')).toBeNull();
    expect(screen.queryByText(/com_ui_leaf_access_no_group/)).toBeNull();
    expect(screen.queryByText(/com_ui_leaf_access_transport/)).toBeNull();
    expect(screen.queryByRole('option', { name: 'Penang' })).toBeNull();
    expect(screen.getByRole('option', { name: 'KL' })).not.toBeDisabled();
  });
  test('unknown Group failure details stay out of the chat controls', () => {
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new RefreshFailure({
        success: false,
        requestId: 'test-refresh',
        reason: 'manual',
        groups: [{ groupId: '2', success: false, errorCode: 'UNCLASSIFIED_BACKEND_ERROR' }],
      }),
      isRefreshing: false,
    });
    render(<GroupSwitch />);
    expect(screen.queryByText('com_ui_leaf_groups_sync_failed')).toBeNull();
    expect(screen.queryByText(/com_ui_leaf_access_other/)).toBeNull();
    expect(screen.queryByText(/com_ui_leaf_access_transport/)).toBeNull();
  });
  test('selection errors remain visible while sync diagnostics are kept out of chat', () => {
    mockMutation.mockReturnValue({
      mutateAsync: mockSelect,
      isLoading: false,
      error: new Error('selection denied'),
    });
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new RefreshFailure({
        success: false,
        requestId: 'test-refresh',
        reason: 'open',
        groups: [{ groupId: '2', success: false, errorCode: 'ACCESS_NO_GROUP_ACCESS' }],
      }),
      isRefreshing: false,
    });
    render(<GroupSwitch />);
    expect(screen.getByText('com_ui_leaf_operation_failed')).toBeVisible();
    expect(screen.queryByText('com_ui_leaf_groups_sync_failed')).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
  test('a sync failure without failed Group results stays out of the chat controls', () => {
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new RefreshFailure({
        success: false,
        requestId: 'test-refresh',
        reason: 'open',
        groups: [],
      }),
      isRefreshing: false,
    });
    render(<GroupSwitch />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  test('All Group keeps every source checkbox in a bounded scrolling list', () => {
    const value = context();
    value.groups = Array.from({ length: 80 }, (_, index) => ({
      ...value.groups[0],
      groupId: String(index + 1),
      name: `Source ${index + 1}`,
    }));
    mockAvailableProjects.mockReturnValue({
      data: value.groups.map(({ groupId, name }) => ({ groupId, name })),
      isLoading: false,
      error: null,
    });
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    fireEvent.change(screen.getByLabelText('group-select'), { target: { value: 'all' } });
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(80);
    expect(checkboxes[0].closest('.overflow-y-auto')).toHaveClass('max-h-48');
    expect(mockSelect).not.toHaveBeenCalled();
  });
  test('scope snapshots open from the menu while incomplete and refresh failures remain outside', () => {
    const value = context();
    value.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'STALE',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    mockRefreshHook.mockReturnValue({
      refresh: mockRefresh,
      error: new Error('failed'),
      isRefreshing: false,
    });
    render(<GroupSwitch />);
    expect(screen.getByText('com_ui_leaf_state_stale')).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'com_ui_leaf_workspace_actions' })).toBeNull();
  });
  test('normal toolbar has no routine online, ready, refresh or draft controls until the menu opens', () => {
    const value = context();
    value.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockContext.mockReturnValue({ data: value, locked: false, error: null });
    render(<GroupSwitch />);
    expect(screen.queryByText('com_ui_leaf_online')).toBeNull();
    expect(screen.queryByText('com_ui_leaf_state_ready')).toBeNull();
    expect(screen.queryByText('com_ui_leaf_refresh')).toBeNull();
    expect(screen.queryByText('com_ui_leaf_drafts')).toBeNull();
    expect(screen.queryByRole('button', { name: 'com_ui_leaf_workspace_actions' })).toBeNull();
  });
  test('offline cache status remains visible with the workspace menu closed', () => {
    mockContext.mockReturnValue({
      data: { ...context(), source: 'cache' },
      locked: false,
      error: null,
    });
    render(<GroupSwitch />);
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_offline_cache');
    expect(screen.getByRole('status')).toBeVisible();
  });
});
