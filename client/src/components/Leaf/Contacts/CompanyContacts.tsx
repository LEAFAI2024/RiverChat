import { useState } from 'react';
import { Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Input } from '@librechat/client';
import {
  companyContactDisplayName,
  useWhatsAppCompanyContacts,
  whatsappCompanyContactPath,
} from '~/data-provider/Leaf/companyContacts';
import { useWhatsAppAvatars } from '~/data-provider/Leaf/whatsappAvatars';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';
import ContactAvatar from './ContactAvatar';

export default function CompanyContacts({
  userId,
  accountId,
}: {
  userId: string;
  accountId: string;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const contacts = useWhatsAppCompanyContacts(userId, accountId, search, !!accountId);
  const items = contacts.data?.pages.flatMap((page) => page.items);
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visible = items?.filter((contact) =>
    [contact.observedName, contact.contactId].some((value) =>
      value?.toLocaleLowerCase().includes(normalizedSearch),
    ),
  );
  const avatars = useWhatsAppAvatars(
    userId,
    accountId,
    visible?.map((contact) => contact.contactId) ?? [],
    Boolean(accountId && contacts.active),
  );
  const loading = contacts.isSearchPending || contacts.isLoading;

  return (
    <section
      aria-labelledby="company-contacts-title"
      aria-busy={contacts.isFetching}
      className="text-text-primary min-w-0 space-y-4 p-4 sm:p-6"
    >
      <h2 id="company-contacts-title" className="text-lg font-semibold">
        {localize('com_ui_contacts_company_title')}
      </h2>
      {!contacts.active && <p role="alert">{localize('com_ui_contacts_session_locked')}</p>}
      {contacts.error && (
        <Alert variant="error">
          <p>{localize('com_ui_contacts_company_error')}</p>
          <Button
            variant="outline"
            size="sm"
            disabled={contacts.isFetching}
            onClick={() => void contacts.refetch()}
          >
            {localize('com_ui_contacts_retry')}
          </Button>
        </Alert>
      )}
      {contacts.active && !contacts.error && (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <Search aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
            <Input
              role="searchbox"
              aria-label={localize('com_ui_contacts_company_search')}
              placeholder={localize('com_ui_contacts_company_search')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {loading ? (
            <p role="status">{localize('com_ui_contacts_company_loading')}</p>
          ) : (
            <>
              {visible?.length === 0 && (
                <p role="status">
                  {localize(
                    normalizedSearch
                      ? 'com_ui_contacts_company_no_results'
                      : 'com_ui_contacts_company_empty',
                  )}
                </p>
              )}
              <ul
                aria-label={localize('com_ui_contacts_company_title')}
                className="max-h-[min(60vh,40rem)] space-y-1 overflow-y-auto"
              >
                {visible?.map((contact) => (
                  <li key={`${contact.chatId}:${contact.contactId}`}>
                    <Button
                      variant="row-action"
                      size="row"
                      className="w-full justify-start text-left whitespace-normal"
                      onClick={() => {
                        contacts.assertCurrent();
                        navigate(whatsappCompanyContactPath(accountId, contact.chatId));
                      }}
                    >
                      <ContactAvatar src={avatars.data?.get(contact.contactId)} />
                      <span className="min-w-0 break-words">
                        <span className="block">{companyContactDisplayName(contact)}</span>
                        <span className="text-text-secondary block text-sm font-normal">
                          {contact.contactId}
                        </span>
                        <span className="text-text-secondary block text-sm font-normal">
                          {localize('com_ui_contacts_company_last_seen')}{' '}
                          {formatDisplayDateTime(new Date(contact.lastSeenAt))}
                        </span>
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
              {contacts.hasNextPage && (
                <Button
                  variant="outline"
                  disabled={contacts.isFetching}
                  onClick={() => void contacts.fetchNextPage()}
                >
                  {localize(
                    contacts.isFetchingNextPage
                      ? 'com_ui_contacts_company_loading'
                      : 'com_ui_contacts_company_more',
                  )}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
