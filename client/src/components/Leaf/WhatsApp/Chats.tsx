import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownUp, FileText, Pin, PinOff, Search, UserRound, UsersRound, X } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@librechat/client';
import type {
  WhatsAppChat,
  WhatsAppPreferredChat,
} from '../../../../../packages/data-provider/src/whatsapp';
import type {
  WhatsAppChatFilter,
  WhatsAppChatSort,
} from '../../../../../packages/data-provider/src/whatsappGroup';
import {
  useWhatsAppPreferences,
  useWhatsAppPreferredChats,
} from '~/data-provider/Leaf/whatsappPreferences';
import useLocalize from '~/hooks/useLocalize';
import { formatDisplayDateTime } from '~/utils/date';
import Status from './Status';

function ChatRow({
  userId,
  accountId,
  chat,
  selected,
  select,
}: {
  userId: string;
  accountId: string;
  chat: WhatsAppPreferredChat;
  selected: boolean;
  select: (chat: WhatsAppChat) => void;
}) {
  const localize = useLocalize();
  const preferences = useWhatsAppPreferences(userId, accountId, chat.id);
  const state = chat.preferences;
  return (
    <li>
      <div className="flex items-center gap-1">
        <Button
          variant={selected ? 'secondary' : 'row-action'}
          className="h-auto min-w-0 flex-1 justify-start whitespace-normal px-2 py-1.5 text-left text-sm"
          aria-pressed={selected}
          onClick={() => select(chat)}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-secondary text-text-secondary">
            {chat.id.endsWith('@g.us') ? (
              <UsersRound aria-hidden="true" className="size-4" />
            ) : (
              <UserRound aria-hidden="true" className="size-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{chat.title || chat.id}</span>
            <time
              dateTime={chat.lastMessageAt}
              className="block text-xs font-normal text-text-secondary"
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
              className="shrink-0 text-xs text-text-primary"
              aria-label={localize('com_ui_whatsapp_unread_count', { count: state.unreadCount })}
            >
              {state.unreadCount}
            </span>
          )}
          {state.unreadCount === null && (
            <span
              className="max-w-20 truncate text-xs font-normal text-text-secondary"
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
        <Button
          variant="section-action"
          size="icon-xs"
          disabled={preferences.isLoading}
          aria-label={localize(
            state.dailySummaryEnabled
              ? 'com_ui_whatsapp_summary_exclude_chat'
              : 'com_ui_whatsapp_summary_include_chat',
          )}
          aria-pressed={state.dailySummaryEnabled}
          onClick={() => preferences.setDailySummaryEnabled(!state.dailySummaryEnabled)}
        >
          <FileText
            aria-hidden="true"
            className={`size-3.5 ${state.dailySummaryEnabled ? 'text-text-primary' : ''}`}
          />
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
  selectedId,
  select,
  filterChanged,
}: {
  userId: string;
  accountId: string;
  live?: boolean;
  selectedId?: string;
  select: (chat: WhatsAppChat) => void;
  filterChanged?: () => void;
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
  const emptyLabel = search.trim()
    ? 'com_ui_whatsapp_search_no_results'
    : 'com_ui_whatsapp_no_chats';
  return (
    <section
      className="flex h-full min-w-0 flex-col"
      aria-label={localize('com_ui_whatsapp_chats')}
    >
      <div className="shrink-0">
        <div className="relative mx-3 mb-1 mt-2">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary"
          />
          <Input
            ref={input}
            type="text"
            role="searchbox"
            value={search}
            aria-label={localize('com_ui_whatsapp_search_chats')}
            placeholder={localize('com_ui_whatsapp_search_placeholder')}
            className="h-8 pl-9 pr-8 text-sm"
            onChange={(event) => setSearch(event.target.value)}
          />
          {search.length > 0 && (
            <Button
              variant="section-action"
              size="icon-xs"
              className="absolute right-1 top-1/2 -translate-y-1/2"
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
        <div
          className="flex items-center gap-1 px-3 pb-1"
          role="group"
          aria-label={localize('com_ui_whatsapp_chat_filter')}
        >
          {(['all', 'direct', 'group'] as const).map((kind) => (
            <Button
              key={kind}
              size="sm"
              className="h-7 px-2 text-xs"
              variant={filter === kind ? 'secondary' : 'ghost'}
              aria-pressed={filter === kind}
              onClick={() => {
                if (filter === kind) return;
                setFilter(kind);
                filterChanged?.();
              }}
            >
              {localize(filterLabels[kind])}
            </Button>
          ))}
          <Button
            size="sm"
            className="h-7 px-2 text-xs"
            variant={unreadOnly ? 'secondary' : 'ghost'}
            aria-pressed={unreadOnly}
            aria-describedby={unreadScopeId}
            title={localize('com_ui_whatsapp_unread_scope')}
            onClick={() => {
              setUnreadOnly(!unreadOnly);
              filterChanged?.();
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
              className="ml-auto h-7 w-auto shrink-0 gap-1 border-0 px-1 py-0 shadow-none"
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
          error={chats.isSearchPending ? null : chats.error}
          retry={() => void chats.refetch()}
        />
        {items?.length === 0 && !loading && !chats.isError && (
          <p role="status" className="p-4 text-sm text-text-secondary">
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
            />
          ))}
        </ul>
        {!loading && chats.hasNextPage && (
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
