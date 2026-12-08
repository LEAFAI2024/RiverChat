import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import translation from '~/locales/en/translation.json';
import RiverChatAssistants from './RiverChat';

const mockAgentQuery = {
  data: {
    data: [
      { id: 'assistant/a', name: 'Staff assistant', description: 'Helps the staff team' },
      { id: 'assistant/b', name: 'Operations assistant', description: 'Operations help' },
    ],
  },
  error: null,
  isError: false,
  isFetching: false,
  isLoading: false,
  refetch: jest.fn(),
};

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
}));
jest.mock('~/data-provider/Agents', () => ({
  useListAgentsQuery: () => mockAgentQuery,
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));

function Location() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

beforeAll(async () => {
  await i18next.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  mockAgentQuery.data = {
    data: [
      { id: 'assistant/a', name: 'Staff assistant', description: 'Helps the staff team' },
      { id: 'assistant/b', name: 'Operations assistant', description: 'Operations help' },
    ],
  };
  mockAgentQuery.isError = false;
  mockAgentQuery.isFetching = false;
  mockAgentQuery.isLoading = false;
  mockAgentQuery.refetch.mockReset();
});

test('keeps selected details beside the list and opens the selected assistant chat', async () => {
  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter initialEntries={['/contacts']}>
        <RiverChatAssistants />
        <Location />
      </MemoryRouter>
    </I18nextProvider>,
  );

  const assistantList = screen.getByRole('region', { name: 'AI assistants' });
  expect(assistantList).toHaveTextContent('Staff assistant');
  expect(screen.getByRole('list')).toHaveTextContent('Operations assistant');

  const assistantRow = screen.getByRole('button', { name: /Staff assistant/ });
  fireEvent.click(assistantRow);
  const heading = screen.getByRole('heading', { name: 'Staff assistant' });
  expect(heading).toBeInTheDocument();
  await waitFor(() => expect(heading).toHaveFocus());

  const layout = screen.getByTestId('assistant-layout');
  const detail = screen.getByRole('region', { name: 'Staff assistant' });
  expect(layout).toHaveClass('lg:grid-cols-[minmax(16rem,0.4fr)_minmax(0,1fr)]');
  expect(assistantList).toHaveClass('hidden', 'lg:block', 'overflow-y-auto');
  expect(detail).toHaveClass('overflow-y-auto');
  expect(assistantList.parentElement).toBe(layout);
  expect(detail.parentElement).toBe(layout);

  fireEvent.click(screen.getByRole('button', { name: 'Back to assistants' }));
  await waitFor(() => expect(assistantRow).toHaveFocus());

  fireEvent.click(assistantRow);
  fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }));
  expect(screen.getByTestId('location')).toHaveTextContent(
    '/c/new?endpoint=agents&agent_id=assistant%2Fa',
  );
});

test('search filters assistants and shows an empty result state', () => {
  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter>
        <RiverChatAssistants />
      </MemoryRouter>
    </I18nextProvider>,
  );

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search available assistants' }), {
    target: { value: 'unmatched' },
  });
  expect(screen.getByRole('status')).toHaveTextContent('No assistants match this search.');

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search available assistants' }), {
    target: { value: 'operations' },
  });
  expect(screen.getByRole('button', { name: /Operations assistant/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Staff assistant/ })).not.toBeInTheDocument();
});

test('shows an empty state when no VIEW-authorized assistants are available', () => {
  mockAgentQuery.data = { data: [] };

  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter>
        <RiverChatAssistants />
      </MemoryRouter>
    </I18nextProvider>,
  );

  expect(screen.getByRole('status')).toHaveTextContent(
    'No LEAF entries are available to this account.',
  );
});

test('shows the assistant load failure and retries the query', () => {
  mockAgentQuery.isError = true;

  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter>
        <RiverChatAssistants />
      </MemoryRouter>
    </I18nextProvider>,
  );

  expect(screen.getByText('Could not load assistants.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(mockAgentQuery.refetch).toHaveBeenCalledTimes(1);
});
