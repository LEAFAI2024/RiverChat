import { createElement } from 'react';
import axios from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useCommunityResidents, validateCommunityResidentLookup } from './communityResidents';
import { beginLeafSession, lockActiveLeafSession } from './session';

const clients = new Set<QueryClient>();
function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  clients.add(client);
  return {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  };
}

beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

const snapshot = {
  groupId: '764',
  houseId: '123',
  unitId: 'A-1',
  sourceReadAt: '2026-10-08T01:00:00.000Z',
  sourceLimit: 50,
  coverage: 'bounded_source_response',
  items: [{ memberId: '456', houseId: '123', name: 'Resident', isOwner: true, isTenant: false }],
};

describe('resident response validation', () => {
  test('accepts the exact Group, unit and House relationship', () => {
    expect(validateCommunityResidentLookup(snapshot, '764', 'A-1')).toEqual(snapshot);
  });
  test.each([
    ['wrong Group', { ...snapshot, groupId: '765' }],
    ['wrong House', { ...snapshot, items: [{ ...snapshot.items[0], houseId: '999' }] }],
    ['duplicate member', { ...snapshot, items: [...snapshot.items, snapshot.items[0]] }],
    ['unsupported completeness', { ...snapshot, coverage: 'complete' }],
    [
      'too many members',
      {
        ...snapshot,
        items: Array.from({ length: 51 }, (_, index) => ({
          ...snapshot.items[0],
          memberId: String(index + 1),
        })),
      },
    ],
  ])('rejects %s', (_case, value) => {
    expect(() => validateCommunityResidentLookup(value, '764', 'A-1')).toThrow();
  });
  test('rejects a different requested unit even when the source result looks valid', () => {
    expect(() => validateCommunityResidentLookup(snapshot, '764', 'A-2')).toThrow();
  });
});

test('does not expose resident mutation results after switching Groups', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ groupId }: { groupId: string }) => useCommunityResidents('user-A', groupId),
    { initialProps: { groupId: '764' }, wrapper },
  );

  act(() => result.current.search('A-1'));
  await waitFor(() => expect(result.current.data).toEqual(snapshot));

  rerender({ groupId: '765' });
  expect(result.current.data).toBeUndefined();
  expect(result.current.error).toBeNull();
  expect(result.current.isSearching).toBe(false);
});
