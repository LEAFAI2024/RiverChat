import { useEffect, useMemo, useRef, useState } from 'react';
import { Menu } from 'lucide-react';
import { isAxiosError } from 'axios';
import { Button, TooltipAnchor } from '@librechat/client';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import type {
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppConnectionRecovery,
} from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppAccounts, useWhatsAppSession } from '~/data-provider/Leaf/whatsapp';
import { parseContactChatLink, useContactChat } from '~/data-provider/Leaf/contactChat';
import { getWhatsAppConnectionDisplay } from './connectionStatus';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { useAuthContext } from '~/hooks/AuthContext';
import { isWhatsAppSessionInvalid } from './errors';
import useLocalize from '~/hooks/useLocalize';
import Conversation from './Conversation';
import DailySummary from './DailySummary';
import Status from './Status';
import Chats from './Chats';

const connectionDisplayCopy = {
  connecting: 'com_ui_whatsapp_connection_connecting',
  connected: 'com_ui_whatsapp_connection_connected_short',
  reconnecting: 'com_ui_whatsapp_connection_reconnecting_short',
  disconnecting: 'com_ui_whatsapp_connection_disconnecting',
  disconnected: 'com_ui_whatsapp_connection_disconnected',
  unavailable: 'com_ui_whatsapp_connection_status_unavailable',
} as const;

function recoveryDisplayCopy(
  recovery: WhatsAppConnectionRecovery | undefined,
  localize: ReturnType<typeof useLocalize>,
): string | undefined {
  if (!recovery) return undefined;
  if (recovery.status === 'archive_captured' && recovery.archiveCapture) {
    return localize('com_ui_whatsapp_recovery_archive_read', {
      captured: recovery.archiveCapture.captured,
      replayed: recovery.offlineSyncCount,
    });
  }
  if (recovery.status === 'capture_failed')
    return localize('com_ui_whatsapp_recovery_capture_failed');
  if (recovery.offlineSyncCount !== undefined) {
    return localize('com_ui_whatsapp_recovery_replay_received', {
      count: recovery.offlineSyncCount,
    });
  }
  if (recovery.offlineSyncPreview) {
    return localize('com_ui_whatsapp_recovery_replay_announced', {
      count: recovery.offlineSyncPreview.total,
    });
  }
  return localize('com_ui_whatsapp_recovery_pending');
}

function Inbox({
  userId,
  account,
  mediaEnabled,
  requestedChatId,
  capturedChat,
  clearContactLink,
  listWidth,
  listMin,
  listMax,
  resizeList,
  adjustListWidth,
  saveListWidth,
}: {
  userId: string;
  account: WhatsAppAccount;
  mediaEnabled: boolean;
  requestedChatId?: string;
  capturedChat?: boolean;
  clearContactLink: () => void;
  listWidth: number;
  listMin: number;
  listMax: number;
  resizeList: (clientX: number) => void;
  adjustListWidth: (delta: number) => void;
  saveListWidth: () => void;
}) {
  const localize = useLocalize();
  const dragging = useRef(false);
  const [selectedChat, setChat] = useState<WhatsAppChat>();
  const features = useWhatsAppFeatures(userId);
  const contactChat = useContactChat(
    userId,
    account.id,
    requestedChatId,
    account.kind,
    capturedChat,
  );
  const chat = requestedChatId ? contactChat.data : selectedChat;
  const navigate = useNavigate();
  const missingChat =
    isAxiosError<{ error_code?: string }>(contactChat.error) &&
    contactChat.error.response?.data?.error_code === 'WHATSAPP_CHAT_NOT_FOUND';
  const connection = useWhatsAppConnection(userId, account.id, features.data?.connections === true);
  const live =
    connection.active &&
    !connection.isError &&
    connection.data?.verifiedConnected === true &&
    connection.data.desiredRunning === true;
  const connectionDisplay = getWhatsAppConnectionDisplay(connection.data, {
    loading: connection.isLoading && !features.isError,
    error: connection.isError || features.isError,
  });
  const connectionCopy =
    isWhatsAppSessionInvalid(connection.error) || isWhatsAppSessionInvalid(features.error)
      ? 'com_ui_whatsapp_session_required'
      : connectionDisplayCopy[connectionDisplay];
  const connectionLabel = localize(connectionCopy);
  const recoveryLabel = recoveryDisplayCopy(connection.data?.recovery, localize);
  const connectionIndicatorLabel = [connectionLabel, recoveryLabel]
    .filter((label): label is string => label !== undefined)
    .join(' ');
  const connectionDotTone = {
    connecting: 'bg-text-secondary',
    connected: 'bg-status-success-strong dark:bg-status-success',
    reconnecting: 'bg-text-secondary',
    disconnecting: 'bg-text-secondary',
    disconnected: 'bg-text-destructive',
    unavailable: 'bg-text-secondary',
  }[connectionDisplay];
  return (
    <>
      <div className="contents">
        <div
          className={`${chat || requestedChatId ? 'hidden md:flex' : 'flex'} md:border-border-light relative min-h-0 min-w-0 flex-col overflow-hidden md:col-start-1 md:row-span-2 md:row-start-1 md:border-r`}
        >
          <Chats
            userId={userId}
            accountId={account.id}
            avatarEnabled={account.kind === 'personal'}
            title={localize('com_ui_whatsapp_title')}
            connectionIndicator={
              (features.data?.connections === true || features.isError) && (
                <TooltipAnchor
                  description={connectionIndicatorLabel}
                  side="bottom"
                  tabIndex={0}
                  className="flex size-7 items-center justify-center"
                >
                  <span aria-hidden="true" className={`size-2 rounded-full ${connectionDotTone}`} />
                  <span className="sr-only">{connectionIndicatorLabel}</span>
                </TooltipAnchor>
              )
            }
            selectedId={chat?.id}
            select={(selectedChat) => {
              clearContactLink();
              setChat(selectedChat);
            }}
            live={live}
          />
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={localize('com_ui_whatsapp_resize_chats')}
            aria-valuenow={listWidth}
            aria-valuemin={listMin}
            aria-valuemax={listMax}
            tabIndex={0}
            className="hover:bg-border-medium active:bg-border-heavy absolute top-0 right-0 hidden h-full w-1.5 cursor-col-resize touch-none md:block"
            onPointerDown={(event) => {
              if (event.button > 0) return;
              dragging.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerMove={(event) => {
              if (dragging.current) resizeList(event.clientX);
            }}
            onPointerUp={(event) => {
              if (!dragging.current) return;
              dragging.current = false;
              event.currentTarget.releasePointerCapture(event.pointerId);
              saveListWidth();
            }}
            onPointerCancel={() => {
              dragging.current = false;
              saveListWidth();
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              adjustListWidth(event.key === 'ArrowLeft' ? -24 : 24);
              saveListWidth();
            }}
          />
        </div>
        <div
          className={`${chat || requestedChatId ? 'flex' : 'hidden md:flex'} min-h-0 min-w-0 flex-col overflow-hidden md:col-start-2 md:row-start-2`}
        >
          {chat && (
            <div className="min-h-0 flex-1">
              <Conversation
                key={chat.id}
                userId={userId}
                accountId={account.id}
                avatarEnabled={account.kind === 'personal'}
                deleteEnabled={account.kind === 'personal'}
                chat={chat}
                mediaEnabled={mediaEnabled}
                transcriptionEnabled={account.settings.voiceTranscriptionEnabled}
                live={live}
                back={() => {
                  clearContactLink();
                  setChat(undefined);
                }}
              />
            </div>
          )}
          {!chat && requestedChatId && (
            <div className="p-4">
              {contactChat.isFetching && (
                <p role="status">{localize('com_ui_contacts_opening_whatsapp')}</p>
              )}
              {missingChat ? (
                <p role="status">{localize('com_ui_contacts_no_conversation')}</p>
              ) : (
                <Status error={contactChat.error} retry={() => void contactChat.refetch()} />
              )}
              <Button variant="outline" className="mt-3" onClick={() => navigate('/contacts')}>
                {localize('com_ui_contacts_return')}
              </Button>
            </div>
          )}
          {!chat && !requestedChatId && (
            <p className="text-text-secondary p-6 text-sm">
              {localize('com_ui_whatsapp_select_chat')}
            </p>
          )}
        </div>
      </div>
    </>
  );
}

function AccountWorkspace({ userId }: { userId: string }) {
  const localize = useLocalize();
  const location = useLocation();
  const navigate = useNavigate();
  const contactLink = useMemo(() => parseContactChatLink(location.search), [location.search]);
  const accounts = useWhatsAppAccounts(userId);
  const [accountId, setAccountId] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const main = useRef<HTMLElement>(null);
  const listWidthKey = `leaf-whatsapp-list-width:${userId}`;
  const [listWidth, setListWidth] = useState(() => {
    try {
      const stored = Number(window.localStorage.getItem(listWidthKey));
      return Number.isFinite(stored) && stored >= 288 ? stored : 352;
    } catch {
      return 352;
    }
  });
  const latestListWidth = useRef(listWidth);
  const [mainWidth, setMainWidth] = useState(0);
  useEffect(() => {
    if (!main.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setMainWidth(entry.contentRect.width));
    observer.observe(main.current);
    return () => observer.disconnect();
  }, []);
  const listMin = 288;
  const listMax = mainWidth ? Math.max(listMin, Math.min(640, mainWidth - 320)) : 640;
  const visibleListWidth = Math.max(listMin, Math.min(listWidth, listMax));
  latestListWidth.current = visibleListWidth;
  const resizeList = (clientXOrDelta: number, relative = false) => {
    if (!Number.isFinite(clientXOrDelta)) return;
    const left = main.current?.getBoundingClientRect().left ?? 0;
    const next = relative ? latestListWidth.current + clientXOrDelta : clientXOrDelta - left;
    const width = Math.max(listMin, Math.min(next, listMax));
    latestListWidth.current = width;
    setListWidth(width);
  };
  const saveListWidth = () => {
    try {
      window.localStorage.setItem(listWidthKey, String(latestListWidth.current));
    } catch {
      // Resizing still works when browser storage is unavailable.
    }
  };
  const { setSidebarOpen } = useSidebarToggle();
  const assignedAccounts = useMemo(() => {
    const assigned = accounts.data?.accounts.filter((item) => item.assignedToCurrentUser) ?? [];
    const company = assigned.filter((item) => item.kind === 'company');
    return company.length > 0 ? company : assigned;
  }, [accounts.data?.accounts]);
  useEffect(() => {
    if (!accounts.active || accounts.isError) return;
    setAccountId(assignedAccounts.length === 1 ? assignedAccounts[0].id : '');
  }, [accounts.active, accounts.isError, assignedAccounts]);
  const effectiveAccountId = contactLink === undefined ? accountId : contactLink?.accountId;
  const selected =
    accounts.active && !accounts.isError
      ? accounts.data?.accounts.find((account) => account.id === effectiveAccountId)
      : undefined;
  const displaySettings = selected?.kind === 'company' && showSettings;
  return (
    <main
      ref={main}
      style={
        selected && !displaySettings
          ? ({ '--whatsapp-list-width': `${visibleListWidth}px` } as CSSProperties)
          : undefined
      }
      className={`bg-surface-primary text-text-primary h-full min-w-0 flex-1 overflow-hidden ${selected && !displaySettings ? 'grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[var(--whatsapp-list-width)_minmax(0,1fr)]' : 'flex flex-col'}`}
    >
      <header
        className={`border-border-light relative flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1 ${selected && !displaySettings ? 'md:col-start-2' : ''} ${selected?.kind === 'personal' ? 'md:hidden' : ''}`}
      >
        <Button
          variant="ghost"
          size="icon"
          className="size-8 md:hidden"
          aria-label={localize('com_ui_whatsapp_navigation')}
          onClick={() => setSidebarOpen(true)}
        >
          <Menu aria-hidden="true" className="size-5" />
        </Button>
        {(!selected || displaySettings) && (
          <h1 className="mr-auto text-sm font-semibold">{localize('com_ui_whatsapp_title')}</h1>
        )}
        {selected && !displaySettings && (
          <span className="mr-auto text-sm font-semibold md:hidden">
            {localize('com_ui_whatsapp_title')}
          </span>
        )}
        {selected?.kind === 'company' && (
          <div className="ml-auto flex min-w-0 items-center gap-1">
            <span className="text-text-secondary max-w-52 truncate text-sm">
              {selected.phoneNumber}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showSettings}
              onClick={() => setShowSettings(!showSettings)}
            >
              {localize('com_ui_whatsapp_daily_summary')}
            </Button>
          </div>
        )}
      </header>
      {!accounts.active && (
        <p role="alert" className="p-4">
          {localize('com_ui_leaf_session_locked')}
        </p>
      )}
      {accounts.active && (
        <Status
          loading={accounts.isFetching && !accounts.data}
          error={accounts.error}
          retry={() => void accounts.refetch()}
        />
      )}
      {accounts.data?.accounts.length === 0 && !accounts.isError && (
        <p role="status" className="text-text-secondary p-6">
          {localize('com_ui_whatsapp_no_company_number')}
        </p>
      )}
      {accounts.data && !accounts.isError && accounts.data.accounts.length > 0 && !selected && (
        <p className="text-text-secondary p-6">
          {assignedAccounts.length === 0
            ? localize('com_ui_whatsapp_no_company_number')
            : localize('com_ui_whatsapp_company_setup_ambiguous')}
        </p>
      )}
      {selected?.kind === 'company' && displaySettings && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <DailySummary key={selected.id} userId={userId} accountId={selected.id} />
        </div>
      )}
      {selected && !displaySettings && (
        <Inbox
          key={selected.id}
          userId={userId}
          account={selected}
          mediaEnabled={accounts.data?.capabilities.mediaRetrieval === true}
          requestedChatId={contactLink?.accountId === selected.id ? contactLink.chatId : undefined}
          capturedChat={contactLink?.capturedChat}
          clearContactLink={() => {
            if (location.search) navigate('/whatsapp', { replace: true });
          }}
          listWidth={visibleListWidth}
          listMin={listMin}
          listMax={listMax}
          resizeList={(value) => resizeList(value, false)}
          adjustListWidth={(delta) => resizeList(delta, true)}
          saveListWidth={saveListWidth}
        />
      )}
    </main>
  );
}

export default function WhatsAppWorkspace() {
  const { user, isAuthenticated } = useAuthContext();
  const { session } = useWhatsAppSession(user?.id ?? '');
  if (!isAuthenticated || user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  return <AccountWorkspace key={`${user.id}:${session.generation}`} userId={user.id} />;
}
