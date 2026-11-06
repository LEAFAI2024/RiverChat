import { useState } from 'react';
import { FileText, Search } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from '@librechat/client';
import type { RefObject } from 'react';
import type { WhatsAppMessageQuery } from '../../../../../packages/data-provider/src/whatsappSearch';
import {
  WHATSAPP_SEARCH_MAX_LENGTH,
  useWhatsAppMessageSearch,
} from '~/data-provider/Leaf/whatsappSearch';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';

type Kind = NonNullable<WhatsAppMessageQuery['type']>;
const kinds: Kind[] = ['all', 'image', 'video', 'audio', 'document', 'link'];

function validLocalDate(value: string, date: Date): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(
    value,
  );
  if (!parts || !Number.isFinite(date.getTime())) return false;
  return (
    date.getFullYear() === Number(parts[1]) &&
    date.getMonth() + 1 === Number(parts[2]) &&
    date.getDate() === Number(parts[3]) &&
    date.getHours() === Number(parts[4]) &&
    date.getMinutes() === Number(parts[5]) &&
    date.getSeconds() === Number(parts[6] ?? '0') &&
    date.getMilliseconds() === Number((parts[7] ?? '').padEnd(3, '0'))
  );
}

function SearchPanel({
  userId,
  accountId,
  chatId,
  onSelect,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  onSelect: (messageId: string) => void;
}) {
  const localize = useLocalize();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<Kind>('all');
  const [selectedType, setSelectedType] = useState<Kind>('all');
  const [sender, setSender] = useState('');
  const [after, setAfter] = useState('');
  const [before, setBefore] = useState('');
  const [filters, setFilters] = useState<WhatsAppMessageQuery>({});
  const [invalid, setInvalid] = useState(false);
  const query = useWhatsAppMessageSearch(
    userId,
    accountId,
    chatId,
    { ...filters, search, type },
    !invalid,
  );
  const seen = new Set<string>();
  const messages = invalid
    ? undefined
    : query.data?.pages
        .flatMap((page) => page.items)
        .filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        });
  if (!query.active) return null;
  return (
    <>
      <form
        className="flex shrink-0 items-center gap-2 px-6"
        onSubmit={(event) => {
          event.preventDefault();
          const start = after ? new Date(after) : undefined;
          const end = before ? new Date(before) : undefined;
          if (
            (start && !validLocalDate(after, start)) ||
            (end && !validLocalDate(before, end)) ||
            (start && end && start >= end)
          ) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          setSearch(input.trim());
          setType(selectedType);
          setFilters({
            ...(sender.trim() ? { senderId: sender.trim() } : {}),
            ...(start ? { after: start.toISOString() } : {}),
            ...(end ? { before: end.toISOString() } : {}),
          });
        }}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Input
            type="search"
            value={input}
            maxLength={WHATSAPP_SEARCH_MAX_LENGTH}
            className="min-w-0 flex-1"
            aria-label={localize('com_ui_whatsapp_message_search_placeholder')}
            placeholder={localize('com_ui_whatsapp_message_search_placeholder')}
            onChange={(event) => setInput(event.target.value.slice(0, WHATSAPP_SEARCH_MAX_LENGTH))}
          />
          <Button
            type="submit"
            variant="outline"
            size="icon"
            aria-label={localize('com_ui_whatsapp_message_search_submit')}
          >
            <Search aria-hidden="true" className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setInput('');
              setSearch('');
              setType('all');
              setSelectedType('all');
              setSender('');
              setAfter('');
              setBefore('');
              setFilters({});
              setInvalid(false);
            }}
          >
            {localize('com_ui_reset')}
          </Button>
          {input.length === WHATSAPP_SEARCH_MAX_LENGTH && (
            <p role="status" className="text-text-secondary w-full text-xs">
              {localize('com_ui_whatsapp_search_limit', { count: WHATSAPP_SEARCH_MAX_LENGTH })}
            </p>
          )}
          <details className="text-text-secondary w-full text-xs">
            <summary className="cursor-pointer">
              {localize('com_ui_whatsapp_search_filters')}
            </summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="whatsapp-search-sender">
                  {localize('com_ui_whatsapp_search_sender')}
                </Label>
                <Input
                  id="whatsapp-search-sender"
                  value={sender}
                  onChange={(event) => setSender(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="whatsapp-search-after">
                  {localize('com_ui_whatsapp_search_after')}
                </Label>
                <Input
                  id="whatsapp-search-after"
                  type="datetime-local"
                  value={after}
                  onChange={(event) => setAfter(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="whatsapp-search-before">
                  {localize('com_ui_whatsapp_search_before')}
                </Label>
                <Input
                  id="whatsapp-search-before"
                  type="datetime-local"
                  value={before}
                  onChange={(event) => setBefore(event.target.value)}
                />
              </div>
            </div>
            <p className="mt-1">
              {localize('com_ui_whatsapp_search_timezone', {
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              })}
            </p>
          </details>
        </div>
      </form>
      {invalid && (
        <p role="alert" className="text-text-secondary px-6 text-sm">
          {localize('com_ui_whatsapp_search_invalid_dates')}
        </p>
      )}
      <div
        className="flex shrink-0 flex-wrap gap-1 px-6"
        role="group"
        aria-label={localize('com_ui_whatsapp_message_search')}
      >
        {kinds.map((kind) => (
          <Button
            key={kind}
            size="sm"
            variant={selectedType === kind ? 'outline' : 'ghost'}
            aria-pressed={selectedType === kind}
            onClick={() => setSelectedType(kind)}
          >
            {localize(`com_ui_whatsapp_message_search_${kind}`)}
          </Button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        <Status
          loading={query.isLoading && query.isFetching}
          error={invalid ? null : query.error}
          retry={invalid ? undefined : () => void query.refetch()}
        />
        {messages?.length === 0 && (
          <p role="status" className="text-text-secondary py-4 text-sm">
            {localize('com_ui_whatsapp_message_search_empty')}
          </p>
        )}
        <ul className="divide-border-light divide-y">
          {messages?.map((message) => (
            <li key={message.id}>
              <Button
                variant="row-action"
                size="row"
                className="w-full justify-start text-left whitespace-normal"
                onClick={() => {
                  query.assertCurrent();
                  onSelect(message.id);
                }}
              >
                <span className="sr-only">{localize('com_ui_whatsapp_message_search_open')}:</span>
                <div className="w-full min-w-0 space-y-1">
                  <div className="text-text-secondary flex min-w-0 items-center justify-between gap-2 text-xs">
                    <span className="truncate">
                      {message.fromMe
                        ? localize('com_ui_whatsapp_message_search_from_me')
                        : (message.senderName ?? message.senderId)}
                    </span>
                    <time className="shrink-0" dateTime={message.timestamp}>
                      {new Date(message.timestamp).toLocaleString()}
                    </time>
                  </div>
                  {message.media && (
                    <p className="flex min-w-0 items-center gap-1 text-sm font-medium">
                      <FileText aria-hidden="true" className="size-4 shrink-0" />
                      <span className="truncate">
                        {message.media.filename ?? message.media.type}
                      </span>
                    </p>
                  )}
                  {(message.text || message.media?.caption) && (
                    <p className="line-clamp-2 text-sm font-normal break-words whitespace-pre-wrap">
                      {message.text || message.media?.caption}
                    </p>
                  )}
                </div>
              </Button>
            </li>
          ))}
        </ul>
        {query.hasNextPage && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3 w-full"
            disabled={query.isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            {localize('com_ui_whatsapp_message_search_more')}
          </Button>
        )}
      </div>
    </>
  );
}

export default function MessageSearch({
  userId,
  accountId,
  chatId,
  open,
  onOpenChange,
  onSelect,
  returnFocusRef,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (messageId: string) => void;
  returnFocusRef?: RefObject<HTMLButtonElement>;
}) {
  const localize = useLocalize();
  if (!open) return null;
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          const trigger = returnFocusRef?.current;
          if (!trigger?.isConnected) return;
          event.preventDefault();
          trigger.focus();
        }}
        className="inset-y-4 right-4 left-auto flex max-h-full w-[calc(100%-2rem)] max-w-lg translate-x-0 translate-y-0 flex-col gap-3 overflow-hidden p-0 sm:inset-y-4 sm:right-4 sm:m-0"
      >
        <DialogHeader className="shrink-0 pr-4">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{localize('com_ui_whatsapp_message_search')}</DialogTitle>
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {localize('com_ui_close')}
            </Button>
          </div>
          <DialogDescription>{localize('com_ui_whatsapp_message_search_hint')}</DialogDescription>
        </DialogHeader>
        <SearchPanel
          key={`${userId}/${accountId}/${chatId}`}
          userId={userId}
          accountId={accountId}
          chatId={chatId}
          onSelect={(id) => {
            onSelect(id);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
