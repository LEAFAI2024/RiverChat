import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SidebarGroupSwitch from './SidebarGroupSwitch';

const mockSelect = jest.fn();
const mockAvailableProjects = jest.fn();
const mockLifecycle = {
  accountId: 'user',
  context: {
    data: {
      sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
      cacheMaxAgeMs: 86400000,
      room: { type: 'single', groupIds: ['1'] },
      groups: [
        {
          groupId: '1',
          name: 'First',
          state: 'FRESH',
          snapshot: { capturedAt: new Date().toISOString() },
        },
        {
          groupId: '2',
          name: 'Second',
          state: 'FRESH',
          snapshot: { capturedAt: new Date().toISOString() },
        },
        { groupId: '3', name: 'Unavailable', state: 'REVOKED' },
      ],
    },
  },
};
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => mockLifecycle,
}));
jest.mock('~/data-provider/Leaf', () => ({
  useSelectLeafRoom: () => ({ mutateAsync: mockSelect }),
}));
jest.mock('~/data-provider/Leaf/availableProjects', () => ({
  useAvailableRiverChatProjects: (...args: unknown[]) => mockAvailableProjects(...args),
}));
jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);
jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Context = React.createContext((_value: string) => {});
  return {
    Select: ({
      children,
      onValueChange,
    }: {
      children: React.ReactNode;
      onValueChange: (value: string) => void;
    }) => <Context.Provider value={onValueChange}>{children}</Context.Provider>,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({
      children,
      value,
      disabled,
    }: {
      children: React.ReactNode;
      value: string;
      disabled?: boolean;
    }) => {
      const onValueChange = React.useContext(Context) as (value: string) => void;
      return (
        <button disabled={disabled} onClick={() => onValueChange(value)}>
          {children}
        </button>
      );
    },
    SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectValue: () => null,
  };
});

it('switches to an accessible Group before opening its assistant', async () => {
  const onRoomSelected = jest.fn();
  mockAvailableProjects.mockReturnValue({
    data: [
      { groupId: '1', name: 'First' },
      { groupId: '2', name: 'Second' },
    ],
    isLoading: false,
    error: null,
  });
  mockSelect.mockResolvedValueOnce({});
  render(<SidebarGroupSwitch onRoomSelected={onRoomSelected} />);
  expect(screen.getByText('First', { selector: 'span' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Unavailable' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Second' }));
  await waitFor(() => expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['2'] }));
  await waitFor(() => expect(onRoomSelected).toHaveBeenCalledTimes(1));
});

it('does not open an assistant when switching fails', async () => {
  const onRoomSelected = jest.fn();
  mockAvailableProjects.mockReturnValue({
    data: [
      { groupId: '1', name: 'First' },
      { groupId: '2', name: 'Second' },
    ],
    isLoading: false,
    error: null,
  });
  mockSelect.mockRejectedValueOnce(new Error('switch failed'));
  render(<SidebarGroupSwitch onRoomSelected={onRoomSelected} />);
  fireEvent.click(screen.getByRole('button', { name: 'Second' }));
  await waitFor(() => expect(mockSelect).toHaveBeenCalled());
  expect(onRoomSelected).not.toHaveBeenCalled();
});
