import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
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
  mockAgentQuery.refetch.mockReset();
});

test('shows only VIEW-authorized assistants and opens the selected assistant chat from its details', () => {
  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter initialEntries={['/contacts']}>
        <RiverChatAssistants />
        <Location />
      </MemoryRouter>
    </I18nextProvider>,
  );

  expect(screen.getByRole('region', { name: 'AI assistants' })).toHaveTextContent(
    'Staff assistant',
  );
  expect(screen.getByRole('list')).toHaveTextContent('Operations assistant');
  fireEvent.click(screen.getByRole('button', { name: /Staff assistant/ }));
  expect(screen.getByRole('heading', { name: 'Staff assistant' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }));
  expect(screen.getByTestId('location')).toHaveTextContent(
    '/c/new?endpoint=agents&agent_id=assistant%2Fa',
  );
});

test('search filters the current accessible assistant list', () => {
  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter>
        <RiverChatAssistants />
      </MemoryRouter>
    </I18nextProvider>,
  );

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search available assistants' }), {
    target: { value: 'operations' },
  });
  expect(screen.getByRole('button', { name: /Operations assistant/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Staff assistant/ })).not.toBeInTheDocument();
});
