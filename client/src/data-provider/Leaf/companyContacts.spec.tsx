import axios from 'axios';
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { WhatsAppCompanyContactsPage } from '../../../../packages/data-provider/src/whatsappCompanyContacts';
import {
  useWhatsAppCompanyContacts,
  validateWhatsAppCompanyContactsPage,
  whatsappCompanyContactPath,
} from './companyContacts';
import { beginLeafSession, lockActiveLeafSession } from './session';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const contact = {
  chatId: '12025550123-123456@g.us',
  contactId: '12025550123@s.whatsapp.net',
  observedName: 'Facilities group',
  firstSeenAt: '2026-10-11T12:00:00.000000Z',
  lastSeenAt: '2026-10-12T08:30:00.000000Z',
  lastSourceMessageId: 'message-7',
};
const page: WhatsAppCompanyContactsPage = { items: [contact], nextCursor: 'page/2' };

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('validates company contacts without coercing them into personal contact fields', () => {
  expect(validateWhatsAppCompanyContactsPage(page)).toEqual(page);
  const titledPage = { ...page, items: [{ ...contact, chatTitle: 'Building Committee' }] };
  expect(validateWhatsAppCompanyContactsPage(titledPage)).toEqual(titledPage);
  expect(whatsappCompanyContactPath('company/line', contact.chatId)).toBe(
    '/whatsapp?accountId=company%2Fline&chatId=12025550123-123456%40g.us',
  );
  expect(() =>
    validateWhatsAppCompanyContactsPage({ ...page, sourceReadAt: contact.lastSeenAt }),
  ).toThrow();
  expect(() => whatsappCompanyContactPath('company/line', ' ')).toThrow(
    'WHATSAPP_COMPANY_CONTACT_TARGET_INVALID',
  );
});

test('rejects duplicate chat/contact identities and a cursor that does not advance', () => {
  expect(() =>
    validateWhatsAppCompanyContactsPage({ items: [contact, contact], nextCursor: null }),
  ).toThrow('WHATSAPP_COMPANY_CONTACTS_PAGE_INVALID');
  expect(() => validateWhatsAppCompanyContactsPage(page, 'page/2')).toThrow(
    'WHATSAPP_COMPANY_CONTACTS_PAGE_INVALID',
  );
});

test('uses the company response contract and follows its opaque cursor', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: null } });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppCompanyContacts('user-A', 'company/line', 'Facilities & 60'),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const first = new URL(String(get.mock.calls[0][0]), 'https://local.test');
  expect(first.pathname).toBe('/api/auth/leaf/whatsapp/accounts/company%2Fline/contacts');
  expect(first.searchParams.get('query')).toBe('Facilities & 60');
  expect(first.searchParams.has('cursor')).toBe(false);
  expect(result.current.data?.pages[0].items[0]).toEqual(contact);
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  const second = new URL(String(get.mock.calls[1][0]), 'https://local.test');
  expect(second.searchParams.get('cursor')).toBe('page/2');
  expect(get).toHaveBeenCalledTimes(2);
});

test('does not expose cached company contacts after the LEAF session locks', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper, client } = setup();
  const query = renderHook(() => useWhatsAppCompanyContacts('user-A', 'company/line'), { wrapper });
  await waitFor(() => expect(query.result.current.data?.pages[0]).toEqual(page));
  act(() => lockActiveLeafSession());
  expect(query.result.current.data).toBeUndefined();
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-whatsapp-company-contacts'])
      .every((cachedQuery) => cachedQuery.state.data === undefined),
  ).toBe(true);
});
