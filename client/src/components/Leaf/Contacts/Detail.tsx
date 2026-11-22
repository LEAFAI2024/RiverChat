import { useEffect, useRef } from 'react';
import { Alert, Button } from '@librechat/client';
import { ArrowLeft, MessageCircle } from 'lucide-react';
import type {
  ContactNameSource,
  WhatsAppContact,
} from '../../../../../packages/data-provider/src/contacts';
import { contactHumanName, contactPhoneLabel } from '~/data-provider/Leaf/contacts';
import { useContactReferences } from '~/data-provider/Leaf/contactReferences';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';
import ContactAvatar from './ContactAvatar';

export const nameLabels = {
  alias: 'com_ui_contacts_name_alias',
  system_name: 'com_ui_contacts_name_system',
  full_name: 'com_ui_contacts_name_full',
  push_name: 'com_ui_contacts_name_push',
  business_name: 'com_ui_contacts_name_business',
  first_name: 'com_ui_contacts_name_first',
} as const;

export default function Detail({
  contact,
  userId,
  title,
  avatarUrl,
  back,
  openChat,
}: {
  contact: WhatsAppContact;
  userId: string;
  title: string;
  avatarUrl?: string;
  back: () => void;
  openChat: () => void;
}) {
  const localize = useLocalize();
  const name = contactHumanName(contact);
  const history = useContactReferences(userId, contact.accountId, contact.id);
  const interactions = history.data?.pages.flatMap((page) => page.items);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [contact.id]);
  return (
    <section aria-labelledby="contacts-detail-title" className="min-w-0 space-y-5 p-4 sm:p-6">
      <Button variant="ghost" onClick={back}>
        <ArrowLeft aria-hidden="true" className="size-4" />
        {localize('com_ui_contacts_back')}
      </Button>
      <div className="flex items-center gap-3">
        <ContactAvatar src={avatarUrl} size="lg" />
        <h2
          id="contacts-detail-title"
          ref={heading}
          tabIndex={-1}
          className="text-xl font-semibold break-words"
        >
          {title}
        </h2>
      </div>
      <Button onClick={openChat}>
        <MessageCircle aria-hidden="true" className="size-4" />
        {localize('com_ui_contacts_open_whatsapp')}
      </Button>
      <dl className="space-y-4 text-sm break-words">
        <div>
          <dt className="text-text-secondary">{localize('com_ui_contacts_source')}</dt>
          <dd>{localize('com_ui_contacts_source_whatsapp')}</dd>
        </div>
        <div>
          <dt className="text-text-secondary">{localize('com_ui_contacts_phone')}</dt>
          <dd>{contactPhoneLabel(contact) ?? localize('com_ui_contacts_phone_unavailable')}</dd>
        </div>
        <div>
          <dt className="text-text-secondary">{localize('com_ui_contacts_updated')}</dt>
          <dd>
            <time dateTime={contact.updatedAt}>
              {formatDisplayDateTime(new Date(contact.updatedAt))}
            </time>
          </dd>
        </div>
      </dl>
      <section
        aria-labelledby="contacts-interactions-title"
        className="border-border-light space-y-3 border-t pt-4"
      >
        <h3 id="contacts-interactions-title" className="font-semibold">
          {localize('com_ui_contacts_interactions_title')}
        </h3>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_contacts_interactions_help')}
        </p>
        {!history.active && <p role="alert">{localize('com_ui_contacts_session_locked')}</p>}
        {history.active && history.error && (
          <Alert variant="error">
            <p>
              {localize(
                history.referenceError
                  ? 'com_ui_contacts_interactions_source_error'
                  : 'com_ui_contacts_interactions_error',
              )}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              disabled={history.isFetching}
              onClick={() => void history.retry()}
            >
              {localize('com_ui_contacts_retry')}
            </Button>
          </Alert>
        )}
        {history.isLoading && (
          <p role="status" className="text-text-secondary text-sm">
            {localize('com_ui_contacts_interactions_loading')}
          </p>
        )}
        {interactions?.length === 0 && !history.isLoading && (
          <p role="status" className="text-text-secondary text-sm">
            {localize('com_ui_contacts_interactions_empty')}
          </p>
        )}
        <ul
          aria-label={localize('com_ui_contacts_interactions_title')}
          className="space-y-3 text-sm"
        >
          {interactions?.map((item) => (
            <li
              key={`${contact.accountId}:${contact.id}:${item.interactionId}`}
              className="space-y-2"
            >
              <div className="flex flex-wrap items-center gap-3">
                <time dateTime={item.timestamp}>
                  {formatDisplayDateTime(new Date(item.timestamp))}
                </time>
                <span className="text-text-secondary">
                  {localize('com_ui_contacts_source_whatsapp')}
                </span>
                <Button variant="link" size="sm" onClick={openChat}>
                  <MessageCircle aria-hidden="true" className="size-4" />
                  {localize('com_ui_contacts_open_whatsapp')}
                </Button>
              </div>
              <details>
                <summary className="text-text-secondary cursor-pointer">
                  {localize('com_ui_contacts_recorded_source_reference')}
                </summary>
                <dl className="text-text-secondary space-y-2 pt-2 text-xs break-all">
                  <div>
                    <dt>{localize('com_ui_contacts_interactions_message_id')}</dt>
                    <dd>{item.messageId}</dd>
                  </div>
                  <div>
                    <dt>{localize('com_ui_contacts_interactions_chat_id')}</dt>
                    <dd>{item.chatId}</dd>
                  </div>
                </dl>
              </details>
            </li>
          ))}
        </ul>
        {history.hasNextPage && (
          <Button
            variant="outline"
            disabled={history.isFetching}
            onClick={() => void history.fetchNextPage()}
          >
            {localize(
              history.isFetchingNextPage
                ? 'com_ui_contacts_interactions_loading'
                : 'com_ui_contacts_more',
            )}
          </Button>
        )}
      </section>
      <details
        key={`${contact.accountId}:${contact.id}`}
        className="border-border-light space-y-3 border-t pt-4"
      >
        <summary className="text-text-secondary cursor-pointer font-semibold">
          {localize('com_ui_contacts_source_details')}
        </summary>
        <dl className="space-y-3 text-sm break-words">
          <div>
            <dt className="text-text-secondary">{localize('com_ui_contacts_identifier')}</dt>
            <dd className="break-all">{contact.id}</dd>
          </div>
          {name.nameSource !== undefined && (
            <div>
              <dt className="text-text-secondary">{localize('com_ui_contacts_name_source')}</dt>
              <dd>{localize(nameLabels[name.nameSource])}</dd>
            </div>
          )}
        </dl>
        <h3 id="contacts-raw-names" className="font-semibold">
          {localize('com_ui_contacts_raw_names')}
        </h3>
        <p className="text-text-secondary text-sm">{localize('com_ui_contacts_raw_names_help')}</p>
        {Object.keys(contact.names).length === 0 ? (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_contacts_name_unavailable')}
          </p>
        ) : (
          <dl className="space-y-3 text-sm break-words">
            {(Object.keys(nameLabels) as ContactNameSource[]).map((source) => {
              const value = contact.names[source];
              if (value === undefined) return null;
              return (
                <div key={source}>
                  <dt className="text-text-secondary">{localize(nameLabels[source])}</dt>
                  <dd className="whitespace-pre-wrap">{value}</dd>
                </div>
              );
            })}
          </dl>
        )}
      </details>
    </section>
  );
}
