import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  useAdministrativeHandoffAccess,
  useAdministrativeHandoffDetail,
  useAdministrativeHandoffs,
} from '../../../../data-provider/Leaf/adminHandoffs';
import { isLeafSessionCurrent } from '../../../../data-provider/Leaf/session';
import AdministrativeHandoffs from '../AdministrativeHandoffs';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../../packages/client/src/components/Table'),
}));
jest.mock('~/utils', () => jest.requireActual('../../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../data-provider/Leaf/adminHandoffs', () => ({
  useAdministrativeHandoffAccess: jest.fn(),
  useAdministrativeHandoffDetail: jest.fn(),
  useAdministrativeHandoffs: jest.fn(),
}));
jest.mock('../../../../data-provider/Leaf/session', () => ({
  captureLeafSession: jest.fn(() => ({})),
  isLeafSessionCurrent: jest.fn(() => true),
}));
jest.mock('../../../../hooks/useLocalize', () => () => (key: string) => key);

const list = jest.mocked(useAdministrativeHandoffs);
const access = jest.mocked(useAdministrativeHandoffAccess);
const detail = jest.mocked(useAdministrativeHandoffDetail);
const sessionCurrent = jest.mocked(isLeafSessionCurrent);
const id = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const record = {
  id,
  revision: 2,
  senderUserId: '507f191e810c19729de860ea',
  recipientUserId: '507f1f77bcf86cd799439088',
  groupId: '764',
  workOrderId: '1164',
  status: 'waiting',
  createdAt: '2026-10-22T01:00:00.000Z',
  updatedAt: '2026-10-22T01:00:00.000Z',
};

function show() {
  return render(
    <MemoryRouter>
      <AdministrativeHandoffs accountId="current-user" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  sessionCurrent.mockReturnValue(true);
  access.mockReturnValue({
    data: { allowed: true },
    isFetching: false,
    isError: false,
  } as unknown as ReturnType<typeof useAdministrativeHandoffAccess>);
  list.mockReturnValue({
    data: { records: [record] },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useAdministrativeHandoffs>);
  detail.mockReturnValue({
    data: {
      ...record,
      senderAgentId: 'agent-a',
      recipientAgentId: 'agent-b',
      instruction: 'Report to supervisor only',
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useAdministrativeHandoffDetail>);
});

it('keeps the instruction closed until a manager explicitly opens the exact handoff', () => {
  show();
  expect(screen.queryByText('Report to supervisor only')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  expect(screen.queryByText('Report to supervisor only')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoff_view_for' }));
  expect(detail).toHaveBeenCalledWith('current-user', '764', {
    id,
    workOrderId: '1164',
    revision: 2,
  });
  expect(screen.getByText('Report to supervisor only')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  expect(screen.queryByText('Report to supervisor only')).not.toBeInTheDocument();
});

it('opens a handoff from another Group using the record scope', () => {
  list.mockReturnValue({
    data: { records: [{ ...record, groupId: '765' }] },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useAdministrativeHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  expect(screen.getByText('1164')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '1164' })).not.toBeInTheDocument();
  expect(screen.getByText('765')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoff_view_for' }));
  expect(detail).toHaveBeenCalledWith('current-user', '765', {
    id,
    workOrderId: '1164',
    revision: 2,
  });
});

it('navigates server pages without filtering the current page by Group', () => {
  const nextCursor = '507f191e810c19729de860ea';
  list.mockReturnValue({
    data: {
      records: [record, { ...record, id: '46fe7a43-d8ad-4ed6-a1a4-85be945a6d39', groupId: '765' }],
      nextCursor,
    },
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useAdministrativeHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  expect(screen.getAllByText('1164')).toHaveLength(2);
  expect(screen.queryByRole('link', { name: '1164' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));
  expect(list).toHaveBeenLastCalledWith('current-user', true, nextCursor);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_prev' }));
  expect(list).toHaveBeenLastCalledWith('current-user', true, undefined);
});

it('keeps the tenant-wide manager view open when the surrounding Group changes', () => {
  const page = (activeGroup: string) => (
    <MemoryRouter>
      <div data-active-group={activeGroup}>
        <AdministrativeHandoffs accountId="current-user" />
      </div>
    </MemoryRouter>
  );
  const view = render(page('764'));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  expect(list).toHaveBeenLastCalledWith('current-user', true, undefined);
  view.rerender(page('765'));
  expect(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(list).toHaveBeenLastCalledWith('current-user', true, undefined);
  expect(screen.getByText('1164')).toBeInTheDocument();
});

it('does not show an old detail while the list is revalidating', () => {
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoff_view_for' }));
  expect(screen.getByText('Report to supervisor only')).toBeInTheDocument();
  list.mockReturnValue({
    data: { records: [record] },
    isFetching: true,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useAdministrativeHandoffs>);
  view.rerender(
    <MemoryRouter>
      <AdministrativeHandoffs accountId="current-user" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Report to supervisor only')).not.toBeInTheDocument();
});

it('shows a non-success state without rendering list rows or instruction', () => {
  list.mockReturnValue({
    isFetching: false,
    isError: true,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useAdministrativeHandoffs>);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_admin_handoff_unavailable');
  expect(screen.queryByText(id)).not.toBeInTheDocument();
});

it('does not offer the manager control to an unprivileged user', () => {
  access.mockReturnValue({
    data: { allowed: false },
    isFetching: false,
    isError: false,
  } as unknown as ReturnType<typeof useAdministrativeHandoffAccess>);
  show();
  expect(
    screen.queryByRole('button', { name: 'com_ui_wo_admin_handoffs' }),
  ).not.toBeInTheDocument();
  expect(list).toHaveBeenCalledWith('current-user', false, undefined);
});

it('offers retry when the manager capability check fails without showing handoff data', () => {
  const refetch = jest.fn();
  access.mockReturnValue({
    isFetching: false,
    isError: true,
    refetch,
  } as unknown as ReturnType<typeof useAdministrativeHandoffAccess>);
  show();
  expect(
    screen.queryByRole('button', { name: 'com_ui_wo_admin_handoffs' }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_admin_handoff_unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Report to supervisor only')).not.toBeInTheDocument();
});

it('hides manager content and shows an error when the session is no longer current', () => {
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoffs' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_wo_admin_handoff_view_for' }));
  expect(screen.getByText('Report to supervisor only')).toBeInTheDocument();
  sessionCurrent.mockReturnValue(false);
  view.rerender(
    <MemoryRouter>
      <AdministrativeHandoffs accountId="current-user" />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Report to supervisor only')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_wo_admin_handoff_unavailable');
});
