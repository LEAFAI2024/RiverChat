import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownUp, Pin, PinOff, Search, UserRound, UsersRound, X } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@librechat/client';
import type { ReactNode } from 'react';
import type {
  WhatsAppChatFilter,
  WhatsAppChatSort,
} from '../../../../../packages/data-provider/src/whatsappGroup';
import type {
  WhatsAppChat,
  WhatsAppPreferredChat,
} from '../../../../../packages/data-provider/src/whatsapp';
import {
  useWhatsAppPreferences,
  useWhatsAppPreferredChats,
} from '~/data-provider/Leaf/whatsappPreferences';
import { WHATSAPP_SEARCH_MAX_LENGTH } from '~/data-provider/Leaf/whatsappSearch';
import { useWhatsAppAvatars } from '~/data-provider/Leaf/whatsappAvatars';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';

function ChatRow({
  userId,
  accountId,
  chat,
  selected,
  select,
  avatarUrl,
}: {
  userId: string;
  accountId: string;
  chat: WhatsAppPreferredChat;
  selected: boolean;
  select: (chat: WhatsAppChat) => void;
  avatarUrl?: string;
}) {
  const localize = useLocalize();
  const preferences = useWhatsAppPreferences(userId, accountId, chat.id);
  const state = chat.preferences;
  const AvatarIcon = chat.id.endsWith('@g.us') ? UsersRound : UserRound;
  return (
    <li>
      <div className="flex items-center gap-1">
        <Button
          variant={selected ? 'secondary' : 'row-action'}
          size="row"
          className="min-w-0 flex-1 whitespace-normal"
          aria-pressed={selected}
          onClick={() => select(chat)}
        >
          <span className="bg-surface-secondary text-text-secondary flex size-8 shrink-0 items-center justify-center rounded-full">
            {avatarUrl ? (
              <img alt="" src={avatarUrl} className="size-8 rounded-full object-cover" />
            ) : (
              <AvatarIcon aria-hidden="true" className="size-4" />
            )}
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate">{chat.title || chat.id}</span>
            <time
              dateTime={chat.lastMessageAt}
              className="text-text-secondary block text-xs font-normal"
            >
              {formatDisplayDateTime(new Date(chat.lastMessageAt), {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
          </span>
          {state.unreadCount !== null && state.unreadCount > 0 && (
            <span
              className="text-text-primary shrink-0 text-xs"
              aria-label={localize('com_ui_whatsapp_unread_count', { count: state.unreadCount })}
            >
              {state.unreadCount}
            </span>
          )}
          {state.unreadCount === null && (
            <span
              className="text-text-secondary max-w-20 truncate text-xs font-normal"
              title={localize('com_ui_whatsapp_unread_unknown')}
            >
              {localize('com_ui_whatsapp_unread_unknown')}
            </span>
          )}
        </Button>
        <Button
          variant="section-action"
          size="icon-xs"
          disabled={preferences.isLoading}
          aria-label={localize(
            state.pinned ? 'com_ui_whatsapp_unpin_chat' : 'com_ui_whatsapp_pin_chat',
          )}
          aria-pressed={state.pinned}
          onClick={() => preferences.setPinned(!state.pinned)}
        >
          {state.pinned ? (
            <PinOff aria-hidden="true" className="size-3.5" />
          ) : (
            <Pin aria-hidden="true" className="size-3.5" />
          )}
        </Button>
      </div>
      <Status error={preferences.error} />
    </li>
  );
}

export default function Chats({
  userId,
  accountId,
  live,
  avatarEnabled = false,
  selectedId,
  select,
  title,
  connectionIndicator,
}: {
  userId: string;
  accountId: string;
  live?: boolean;
  avatarEnabled?: boolean;
  selectedId?: string;
  select: (chat: WhatsAppChat) => void;
  title?: string;
  connectionIndicator?: ReactNode;
}) {
  const localize = useLocalize();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<WhatsAppChatFilter>('all');
  const [sort, setSort] = useState<WhatsAppChatSort>('newest');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const unreadScopeId = useId();
  const filterLabels = {
    all: 'com_ui_whatsapp_filter_all',
    direct: 'com_ui_whatsapp_filter_direct',
    group: 'com_ui_whatsapp_filter_group',
  } as const;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const chats = useWhatsAppPreferredChats(
    userId,
    accountId,
    live,
    search,
    filter,
    sort,
    unreadOnly,
  );
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [filter, search, sort, unreadOnly, userId, accountId]);
  const sortLabel = localize(
    sort === 'newest' ? 'com_ui_whatsapp_sort_newest' : 'com_ui_whatsapp_sort_oldest',
  );
  const loading = chats.isSearchPending || chats.isLoading;
  const items = chats.data?.pages.flatMap((page) => page.items);
  const chatIds = items?.map((chat) => chat.id) ?? [];
  const avatars = useWhatsAppAvatars(userId, accountId, chatIds, avatarEnabled);
  const emptyLabel = search.trim()
    ? 'com_ui_whatsapp_search_no_results'
    : 'com_ui_whatsapp_no_chats';
  return (
    <section
      className="flex h-full min-w-0 flex-col"
      aria-label={localize('com_ui_whatsapp_chats')}
    >
      <div className="shrink-0">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3">
          {title && (
            <h1 className="col-start-1 row-start-1 hidden py-2 text-sm font-semibold md:block">
              {title}
            </h1>
          )}
          {connectionIndicator && (
            <div role="status" className="col-start-2 row-start-1 justify-self-end">
              {connectionIndicator}
            </div>
          )}
          <div className="col-start-1 row-start-1 mt-2 mb-1 flex items-center gap-2 md:col-span-2 md:row-start-2">
            <Search aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
            <Input
              ref={input}
              type="text"
              role="searchbox"
              value={search}
              maxLength={WHATSAPP_SEARCH_MAX_LENGTH}
              aria-label={localize('com_ui_whatsapp_search_chats')}
              placeholder={localize('com_ui_whatsapp_search_placeholder')}
              className="h-8 min-w-0 flex-1"
              onChange={(event) =>
                setSearch(event.target.value.slice(0, WHATSAPP_SEARCH_MAX_LENGTH))
              }
            />
            {search.length > 0 && (
              <Button
                variant="section-action"
                size="icon-xs"
                className="shrink-0"
                aria-label={localize('com_ui_clear_search')}
                onClick={() => {
                  setSearch('');
                  input.current?.focus();
                }}
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            )}
          </div>
        </div>
        {search.length === WHATSAPP_SEARCH_MAX_LENGTH && (
          <p role="status" className="text-text-secondary px-3 pb-1 text-xs">
            {localize('com_ui_whatsapp_search_limit', { count: WHATSAPP_SEARCH_MAX_LENGTH })}
          </p>
        )}
        <div
          className="flex flex-wrap items-center gap-1 px-3 pb-1"
          role="group"
          aria-label={localize('com_ui_whatsapp_chat_filter')}
        >
          {(['all', 'direct', 'group'] as const).map((kind) => (
            <Button
              key={kind}
              size="compact"
              variant={filter === kind && (kind !== 'all' || !unreadOnly) ? 'secondary' : 'ghost'}
              aria-pressed={filter === kind && (kind !== 'all' || !unreadOnly)}
              onClick={() => {
                setFilter(kind);
                if (kind === 'all') setUnreadOnly(false);
              }}
            >
              {localize(filterLabels[kind])}
            </Button>
          ))}
          <Button
            size="compact"
            variant={unreadOnly ? 'secondary' : 'ghost'}
            aria-pressed={unreadOnly}
            aria-describedby={unreadScopeId}
            title={localize('com_ui_whatsapp_unread_scope')}
            onClick={() => {
              setUnreadOnly(!unreadOnly);
            }}
          >
            {localize('com_ui_whatsapp_filter_unread')}
          </Button>
          <span id={unreadScopeId} className="sr-only">
            {localize('com_ui_whatsapp_unread_scope')}
          </span>
          <Select
            value={sort}
            onValueChange={(value) => {
              if (value === 'newest' || value === 'oldest') setSort(value);
            }}
          >
            <SelectTrigger
              className="ml-auto w-auto shrink-0"
              aria-label={`${localize('com_ui_whatsapp_sort_chats')}: ${sortLabel}`}
              title={sortLabel}
            >
              <ArrowDownUp aria-hidden="true" className="size-4" />
              <span className="sr-only">
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">{localize('com_ui_whatsapp_sort_newest')}</SelectItem>
              <SelectItem value="oldest">{localize('com_ui_whatsapp_sort_oldest')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto">
        <Status
          loading={loading}
          error={chats.isSearchPending || items?.length ? null : chats.error}
          retry={() => void chats.refetch()}
        />
        {avatarEnabled && (
          <Status
            purpose="avatars"
            loading={avatars.isLoading}
            error={avatars.error}
            retry={() => void avatars.refetch()}
          />
        )}
        {items?.length === 0 && !loading && !chats.isError && (
          <p role="status" className="text-text-secondary p-4 text-sm">
            {localize(
              !search.trim() && (unreadOnly || filter !== 'all')
                ? 'com_ui_whatsapp_no_filtered_chats'
                : emptyLabel,
            )}
          </p>
        )}
        <ul className="space-y-0.5 px-2">
          {items?.map((chat) => (
            <ChatRow
              key={chat.id}
              userId={userId}
              accountId={accountId}
              chat={chat}
              selected={selectedId === chat.id}
              select={select}
              avatarUrl={avatars.data?.get(chat.id)}
            />
          ))}
        </ul>
        {!loading && items && chats.hasNextPage && (
          <div className="p-4">
            <Button
              variant="outline"
              disabled={chats.isFetching}
              onClick={() => void chats.fetchNextPage()}
            >
              {localize('com_ui_whatsapp_more_chats')}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
