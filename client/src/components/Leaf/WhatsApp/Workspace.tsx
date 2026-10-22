import { useEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { QRCodeSVG } from 'qrcode.react';
import { Menu, RefreshCw, Settings2, X } from 'lucide-react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert,
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TooltipAnchor,
} from '@librechat/client';
import type { WhatsAppAccount, WhatsAppChat } from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import {
  useWhatsAppConnection,
  useWhatsAppConnectionAction,
} from '~/data-provider/Leaf/whatsappConnection';
import {
  useWhatsAppAccounts,
  useWhatsAppSession,
  useWhatsAppSync,
} from '~/data-provider/Leaf/whatsapp';
import { parseContactChatLink, useContactChat } from '~/data-provider/Leaf/contactChat';
import ApprovalHistory from '~/components/Chat/Selection/ApprovalHistory';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { useAuthContext } from '~/hooks/AuthContext';
import { isWhatsAppSessionInvalid } from './errors';
import useLocalize from '~/hooks/useLocalize';
import Conversation from './Conversation';
import Settings from './Settings';
import Status from './Status';
import Chats from './Chats';

// Keyed by account so pending requests and feedback cannot follow an account switch.
function AccountActions({
  userId,
  account,
  showSettings,
  toggleSettings,
}: {
  userId: string;
  account: WhatsAppAccount;
  showSettings: boolean;
  toggleSettings: () => void;
}) {
  const localize = useLocalize();
  const sync = useWhatsAppSync(userId, account.id);
  const autoSyncStarted = useRef(false);
  const [feedbackDismissed, setFeedbackDismissed] = useState(false);
  const { mutate } = sync;
  useEffect(() => {
    // Start after effect replay so the mutation observer remains subscribed.
    let disposed = false;
    void Promise.resolve().then(() => {
      if (disposed || autoSyncStarted.current) return;
      autoSyncStarted.current = true;
      mutate();
    });
    return () => {
      disposed = true;
    };
  }, [mutate]);
  useEffect(() => {
    if (sync.isLoading || sync.error || !sync.isSuccess || !sync.data) return;
    const timer = window.setTimeout(() => setFeedbackDismissed(true), 3000);
    return () => window.clearTimeout(timer);
  }, [sync.isLoading, sync.error, sync.isSuccess, sync.data]);
  const startSync = () => {
    if (sync.isLoading) return;
    setFeedbackDismissed(false);
    sync.mutate();
  };
  return (
    <>
      {sync.isLoading && (
        <RefreshCw aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
      )}
      <TooltipAnchor
        description={localize('com_ui_whatsapp_settings')}
        render={
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label={localize('com_ui_whatsapp_settings')}
            aria-expanded={showSettings}
            onClick={toggleSettings}
          >
            <Settings2 aria-hidden="true" className="size-4" />
          </Button>
        }
      />
      {sync.isLoading && (
        <p role="status" className="sr-only">
          {localize('com_ui_whatsapp_syncing')}
        </p>
      )}
      {!sync.isLoading && !feedbackDismissed && (sync.error || (sync.isSuccess && sync.data)) && (
        // Feedback floats below the toolbar; it never consumes inbox or composer height.
        <div className="absolute inset-x-4 top-full z-20 mt-2 sm:left-auto sm:w-80">
          <Alert
            variant={sync.error ? 'neutral' : 'success'}
            role={sync.error ? 'presentation' : 'status'}
            elevation="raised"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                {sync.error ? (
                  <Status error={sync.error} retry={startSync} purpose="sync" />
                ) : (
                  sync.data &&
                  localize('com_ui_whatsapp_sync_result', {
                    captured: sync.data.captured,
                    reconciled: sync.data.reconciled,
                  })
                )}
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0"
                aria-label={localize('com_ui_close')}
                onClick={() => setFeedbackDismissed(true)}
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </Alert>
        </div>
      )}
    </>
  );
}

function Inbox({
  userId,
  account,
  connectionEnabled,
  mediaEnabled,
  requestedChatId,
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
  connectionEnabled: boolean;
  mediaEnabled: boolean;
  requestedChatId?: string;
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
  const contactChat = useContactChat(userId, account.id, requestedChatId, account.kind);
  const chat = requestedChatId ? contactChat.data : selectedChat;
  const navigate = useNavigate();
  const missingChat =
    isAxiosError<{ error_code?: string }>(contactChat.error) &&
    contactChat.error.response?.data?.error_code === 'WHATSAPP_CHAT_NOT_FOUND';
  const connection = useWhatsAppConnection(userId, account.id);
  const connectionAction = useWhatsAppConnectionAction(userId, account.id);
  const autoConnectStarted = useRef(false);
  const { mutate: startConnection, isLoading: startingConnection } = connectionAction;
  const canConnect = account.kind === 'personal' || account.assignedToCurrentUser;
  useEffect(() => {
    const state = connection.data;
    if (
      !connectionEnabled ||
      !canConnect ||
      !connection.active ||
      connection.isLoading ||
      connection.isError ||
      !state ||
      startingConnection ||
      autoConnectStarted.current
    )
      return;

    const recoveryNeeded =
      state.phase === 'idle' ||
      (state.desiredRunning && ['stopped', 'failed', 'expired'].includes(state.phase));
    if (!recoveryNeeded) return;

    autoConnectStarted.current = true;
    startConnection({ kind: 'start' });
  }, [
    canConnect,
    connection.active,
    connection.data,
    connection.isError,
    connection.isLoading,
    connectionEnabled,
    startConnection,
    startingConnection,
  ]);
  const live =
    connection.active &&
    !connection.isError &&
    connection.data?.verifiedConnected === true &&
    connection.data.desiredRunning === true;
  const connectionFailure = connection.isError && (
    <Alert variant="error" role="alert" className="shrink-0">
      <p>
        {localize(
          isWhatsAppSessionInvalid(connection.error)
            ? 'com_ui_whatsapp_session_required'
            : 'com_ui_whatsapp_error',
        )}
      </p>
      {!isWhatsAppSessionInvalid(connection.error) && (
        <Button
          variant="outline"
          size="sm"
          disabled={connection.isFetching}
          onClick={() => void connection.refetch()}
        >
          {localize('com_ui_whatsapp_retry')}
        </Button>
      )}
    </Alert>
  );
  return (
    <>
      <div className="contents">
        <div
          className={`${chat || requestedChatId ? 'hidden md:flex' : 'flex'} md:border-border-light relative min-h-0 min-w-0 flex-col overflow-hidden md:col-start-1 md:row-span-2 md:row-start-1 md:border-r`}
        >
          <h1 className="hidden shrink-0 px-3 py-2 text-sm font-semibold md:block">
            {localize('com_ui_whatsapp_title')}
          </h1>
          {!chat && connectionFailure}
          <Chats
            userId={userId}
            accountId={account.id}
            selectedId={chat?.id}
            select={(selectedChat) => {
              clearContactLink();
              setChat(selectedChat);
            }}
            filterChanged={() => {
              clearContactLink();
              setChat(undefined);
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
          {connection.data?.phase === 'pairing' && connection.data.qrCode && (
            <section className="border-border-light flex shrink-0 items-center gap-4 border-b p-4">
              <div className="bg-surface-qr rounded-theme-control shrink-0 p-2">
                <QRCodeSVG
                  value={connection.data.qrCode}
                  size={144}
                  className="h-auto max-w-full"
                  title={localize('com_ui_whatsapp_scan_qr')}
                />
              </div>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_whatsapp_scan_qr')}
              </p>
            </section>
          )}
          {chat && connectionFailure}
          {chat && (
            <div className="min-h-0 flex-1">
              <Conversation
                key={chat.id}
                userId={userId}
                accountId={account.id}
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
  const preferenceKey = `leaf-whatsapp-account:${userId}`;
  const [preferenceError, setPreferenceError] = useState<Error>();
  const [accountId, setAccountId] = useState('');
  const [userSelectedAccount, setUserSelectedAccount] = useState(false);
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
  useEffect(() => {
    if (!accounts.active || !accounts.data || accounts.isError) return;
    if (contactLink !== undefined) {
      if (contactLink && accounts.data.accounts.some((item) => item.id === contactLink.accountId))
        setAccountId(contactLink.accountId);
      else setAccountId('');
      return;
    }
    if (userSelectedAccount && accounts.data.accounts.some((item) => item.id === accountId)) return;
    const assignedCompanyAccounts = accounts.data.accounts.filter(
      (item) => item.kind === 'company' && item.assignedToCurrentUser,
    );
    if (assignedCompanyAccounts.length > 0) {
      if (assignedCompanyAccounts.some((item) => item.id === accountId)) return;
      if (
        accounts.data.preferredAccountId &&
        assignedCompanyAccounts.some((item) => item.id === accounts.data?.preferredAccountId)
      ) {
        setAccountId(accounts.data.preferredAccountId);
        return;
      }
      try {
        const remembered = sessionStorage.getItem(preferenceKey);
        const candidate = assignedCompanyAccounts.find((item) => item.id === remembered);
        if (candidate) {
          setAccountId(candidate.id);
          return;
        }
      } catch (error) {
        setPreferenceError(error instanceof Error ? error : new Error(String(error)));
      }
      if (assignedCompanyAccounts.length === 1) setAccountId(assignedCompanyAccounts[0].id);
      else setAccountId('');
      return;
    }
    const defaultAccounts = accounts.data.accounts.filter(
      (item) => item.kind === 'personal' || item.assignedToCurrentUser,
    );
    if (defaultAccounts.some((item) => item.id === accountId)) return;
    if (accountId) setAccountId('');
    if (
      accounts.data.preferredAccountId &&
      defaultAccounts.some((item) => item.id === accounts.data?.preferredAccountId)
    ) {
      setAccountId(accounts.data.preferredAccountId);
      return;
    }
    try {
      const remembered = sessionStorage.getItem(preferenceKey);
      const candidate = defaultAccounts.find((account) => account.id === remembered);
      if (candidate) setAccountId(candidate.id);
      else if (defaultAccounts.length === 1) setAccountId(defaultAccounts[0].id);
    } catch (error) {
      setPreferenceError(error instanceof Error ? error : new Error(String(error)));
    }
  }, [
    accountId,
    accounts.active,
    accounts.data,
    accounts.isError,
    preferenceKey,
    contactLink,
    userSelectedAccount,
  ]);
  // A remembered ID is only a preference, never authorization to sync an account.
  // Resolve a URL contact synchronously: effects run after a DOM commit and
  // must not expose a previously selected account during that transition.
  const effectiveAccountId = contactLink === undefined ? accountId : contactLink?.accountId;
  const selected =
    accounts.active && !accounts.isError
      ? accounts.data?.accounts.find((account) => account.id === effectiveAccountId)
      : undefined;
  const companyAccountCount =
    accounts.data?.accounts.filter((account) => account.kind === 'company').length ?? 0;
  const personalAccountCount =
    accounts.data?.accounts.filter((account) => account.kind === 'personal').length ?? 0;
  const assignedCompanyAccountCount =
    accounts.data?.accounts.filter(
      (account) => account.kind === 'company' && account.assignedToCurrentUser,
    ).length ?? 0;
  let selectorLabel: Parameters<typeof localize>[0] = 'com_ui_whatsapp_account';
  let selectorPlaceholder: Parameters<typeof localize>[0] = 'com_ui_whatsapp_select_account';
  if (companyAccountCount > 0) {
    if (personalAccountCount > 0) {
      selectorLabel = 'com_ui_whatsapp_account_selector';
      selectorPlaceholder = 'com_ui_whatsapp_select_any_account';
    } else if (assignedCompanyAccountCount > 0) {
      selectorLabel = 'com_ui_whatsapp_assigned_company_number';
      selectorPlaceholder = 'com_ui_whatsapp_select_company_number';
    } else {
      selectorLabel = 'com_ui_whatsapp_company_number';
      selectorPlaceholder = 'com_ui_whatsapp_select_admin_company_number';
    }
  }
  const firstAccount = accounts.data?.accounts[0];
  const showAccountSelector =
    (accounts.data?.accounts.length ?? 0) > 1 ||
    firstAccount?.kind === 'personal' ||
    (firstAccount?.kind === 'company' && !firstAccount.assignedToCurrentUser);
  const displaySettings = selected?.kind === 'personal' && showSettings;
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
        className={`border-border-light relative flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1 ${selected && !displaySettings ? 'md:col-start-2' : ''}`}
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
        <ApprovalHistory userId={userId} />
        {accounts.data && !accounts.isError && accounts.data.accounts.length > 0 && (
          <div className="ml-auto flex min-w-0 items-center gap-1">
            {showAccountSelector ? (
              <>
                <Label htmlFor="whatsapp-account" className="sr-only">
                  {localize(selectorLabel)}
                </Label>
                <Select
                  value={selected?.id ?? ''}
                  onValueChange={(value) => {
                    if (location.search) navigate('/whatsapp', { replace: true });
                    setAccountId(value);
                    setUserSelectedAccount(true);
                    setShowSettings(false);
                    try {
                      sessionStorage.setItem(preferenceKey, value);
                      setPreferenceError(undefined);
                    } catch (error) {
                      setPreferenceError(error instanceof Error ? error : new Error(String(error)));
                    }
                  }}
                >
                  <SelectTrigger id="whatsapp-account" className="h-8 w-44 min-w-0 sm:w-48">
                    <SelectValue placeholder={localize(selectorPlaceholder)} />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.data.accounts.map((account) => {
                      let label: string;
                      if (account.kind === 'company') {
                        label = localize(
                          account.assignedToCurrentUser
                            ? 'com_ui_whatsapp_company_assigned_option'
                            : 'com_ui_whatsapp_company_admin_option',
                          { phoneNumber: account.phoneNumber, label: account.label },
                        );
                      } else {
                        label = localize('com_ui_whatsapp_personal_archive_option', {
                          label: account.label,
                        });
                      }
                      return (
                        <SelectItem key={account.id} value={account.id}>
                          {label}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </>
            ) : (
              selected?.kind === 'company' && (
                <span className="text-text-secondary max-w-52 truncate text-sm">
                  {selected.phoneNumber}
                </span>
              )
            )}
            {selected?.kind === 'personal' && (
              <AccountActions
                key={selected.id}
                userId={userId}
                account={selected}
                showSettings={showSettings}
                toggleSettings={() => setShowSettings(!showSettings)}
              />
            )}
          </div>
        )}
      </header>
      {preferenceError && <Status error={preferenceError} />}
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
          {accounts.data.accounts.some((account) => account.kind === 'company') &&
          !accounts.data.accounts.some(
            (account) => account.kind === 'company' && account.assignedToCurrentUser,
          )
            ? localize('com_ui_whatsapp_no_company_number')
            : localize(selectorPlaceholder)}
        </p>
      )}
      {selected?.kind === 'personal' && displaySettings && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Settings
            key={`${selected.id}:${selected.revision}`}
            userId={userId}
            account={selected}
            reload={() => void accounts.refetch()}
          />
        </div>
      )}
      {selected && !displaySettings && (
        <Inbox
          key={selected.id}
          userId={userId}
          account={selected}
          connectionEnabled={accounts.data?.capabilities.manualSend === true}
          mediaEnabled={accounts.data?.capabilities.mediaRetrieval === true}
          requestedChatId={contactLink?.accountId === selected.id ? contactLink.chatId : undefined}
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
