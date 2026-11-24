import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import translation from '~/locales/en/translation.json';
import ProjectContacts from './ProjectContacts';

const mockContacts = {
  data: {
    pages: [
      {
        groupId: '764',
        items: [
          { userId: 'aaaaaaaaaaaaaaaaaaaaaaaa', displayName: 'Ee Lin', email: 'elin@example.test' },
          { userId: 'bbbbbbbbbbbbbbbbbbbbbbbb', displayName: 'Lin SW' },
        ],
        coverage: 'complete' as const,
        hasMore: false,
        nextCursor: null,
      },
    ],
  },
  isLoading: false,
  isError: false,
  error: null,
  hasNextPage: false,
  isFetchingNextPage: false,
  assertCurrent: jest.fn(),
  refetch: jest.fn(),
  fetchNextPage: jest.fn(),
};
jest.mock('~/data-provider/Leaf/projectContacts', () => ({
  useProjectContacts: () => mockContacts,
}));
jest.mock('~/data-provider/Leaf/hooks', () => ({
  useLeafContext: () => ({
    locked: false,
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
    data: {
      accountId: 'current-user',
      groups: [
        {
          groupId: '764',
          name: 'Hillcrest',
          roles: [],
          state: 'FRESH',
          lastError: null,
          snapshot: {
            version: 'v1',
            payloadHash: 'hash',
            capturedAt: new Date().toISOString(),
            payload: 'verified',
          },
        },
      ],
      room: null,
      cacheKey: 'cache',
      cacheMaxAgeMs: 72 * 60 * 60 * 1000,
      sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
      servedAt: new Date().toISOString(),
    },
  }),
}));
jest.mock('~/data-provider/Agents', () => ({
  useListAgentsQuery: () => ({
    data: {
      data: [
        {
          id: 'agent/elin',
          author: 'cccccccccccccccccccccccc',
          owner_contact: { name: 'Ee Lin', userId: 'aaaaaaaaaaaaaaaaaaaaaaaa' },
          name: 'Elin Assistant',
          description: 'Project assistant',
        },
        {
          id: 'agent/private',
          author: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          owner_contact: { name: 'Former Creator', userId: 'cccccccccccccccccccccccc' },
          name: 'Private Assistant',
          description: 'Not Ee Lin',
        },
      ],
    },
    isError: false,
  }),
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('~/utils/agents', () => ({
  getAgentAvatarUrl: () => undefined,
  renderAgentAvatar: () => null,
}));
jest.mock(
  '@librechat/client',
  () => ({
    ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
    ...jest.requireActual('../../../../../packages/client/src/components/Button'),
    ...jest.requireActual('../../../../../packages/client/src/components/Input'),
    ...jest.requireActual('../../../../../packages/client/src/components/Label'),
    ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  }),
  { virtual: true },
);

beforeAll(async () => {
  await i18next.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

test('associates visible assistants by current owner, not by the original creator', () => {
  render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter>
        <ProjectContacts userId="current-user" />
      </MemoryRouter>
    </I18nextProvider>,
  );
  expect(screen.getByRole('combobox', { name: 'Select a project' })).toHaveTextContent('Hillcrest');
  expect(screen.getByRole('button', { name: /Ee Lin/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Ee Lin/ }));
  expect(screen.getByRole('heading', { name: 'Shared AI assistants' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Elin Assistant/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Private Assistant/ })).not.toBeInTheDocument();
});
