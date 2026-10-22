import { useEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { QRCodeSVG } from 'qrcode.react';
import { Menu, Settings2 } from 'lucide-react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TooltipAnchor,
} from '@librechat/client';
import type {
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppConnectionState,
} from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import {
  useWhatsAppConnection,
  useWhatsAppConnectionAction,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import {
  useWhatsAppAccounts,
  useWhatsAppSession,
  useWhatsAppSync,
} from '~/data-provider/Leaf/whatsapp';
import { parseContactChatLink, useContactChat } from '~/data-provider/Leaf/contactChat';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { useAuthContext } from '~/hooks/AuthContext';
import { isWhatsAppSessionInvalid } from './errors';
import useLocalize from '~/hooks/useLocalize';
import Conversation from './Conversation';
import Settings from './Settings';
import Status from './Status';
import Chats from './Chats';

function isRetryableConnectionError(error: unknown): boolean {
  return (
    isAxiosError(error) &&
    (error.response === undefined || error.response.status >= 500)
  );
}

function needsWhatsAppConnectionRecovery(
  connection: Pick<WhatsAppConnectionState, 'phase' | 'desiredRunning'>,
): boolean {
  return !connection.desiredRunning && ['idle', 'failed', 'expired'].includes(connection.phase);
}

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
  return (
    <>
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
      {sync.error && (
        <span role="status" className="text-text-secondary max-w-40 truncate text-xs">
          {localize(
            isWhatsAppSessionInvalid(sync.error)
              ? 'com_ui_whatsapp_session_required'
              : 'com_ui_whatsapp_history_sync_failed',
          )}
        </span>
      )}
    </>
  );
}

function Inbox({
  userId,
  account,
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
  const features = useWhatsAppFeatures(userId);
  const contactChat = useContactChat(userId, account.id, requestedChatId, account.kind);
  const chat = requestedChatId ? contactChat.data : selectedChat;
  const navigate = useNavigate();
  const missingChat =
    isAxiosError<{ error_code?: string }>(contactChat.error) &&
    contactChat.error.response?.data?.error_code === 'WHATSAPP_CHAT_NOT_FOUND';
  const connection = useWhatsAppConnection(
    userId,
    account.id,
    features.data?.connections === true,
  );
  const connectionAction = useWhatsAppConnectionAction(userId, account.id);
  const autoConnectStarted = useRef(false);
  const autoConnectRetryTimer = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  const connectionActive = useRef(connection.active);
  const currentAccountId = useRef(account.id);
  connectionActive.current = connection.active;
  currentAccountId.current = account.id;
  const [autoConnectFailed, setAutoConnectFailed] = useState(false);
  const [autoConnectSessionInvalid, setAutoConnectSessionInvalid] = useState(false);
  const { mutate: startConnection } = connectionAction;
  const canConnect = account.kind === 'personal' || account.assignedToCurrentUser;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (autoConnectRetryTimer.current !== undefined)
        window.clearTimeout(autoConnectRetryTimer.current);
    };
  }, []);
  useEffect(() => {
    const state = connection.data;
    if (
      features.data?.connections !== true ||
      !canConnect ||
      !connection.active ||
      connection.isLoading ||
      connection.isError ||
      !state ||
      autoConnectStarted.current
    )
      return;

    if (!needsWhatsAppConnectionRecovery(state)) return;

    autoConnectStarted.current = true;
    const attempt = (number: number) => {
      if (!mounted.current || !connectionActive.current || currentAccountId.current !== account.id)
        return;
      startConnection(
        { kind: 'start' },
        {
          onSuccess: ({ result }) => {
            if (
              !mounted.current ||
              !connectionActive.current ||
              currentAccountId.current !== account.id
            )
              return;
            if (needsWhatsAppConnectionRecovery(result.connection)) {
              if (number === 1) {
                autoConnectRetryTimer.current = window.setTimeout(() => {
                  autoConnectRetryTimer.current = undefined;
                  if (
                    mounted.current &&
                    connectionActive.current &&
                    currentAccountId.current === account.id
                  ) {
                    void connection.refetch().then(({ data, error }) => {
                      if (
                        !mounted.current ||
                        !connectionActive.current ||
                        currentAccountId.current !== account.id
                      )
                        return;
                      if (data && !needsWhatsAppConnectionRecovery(data)) {
                        setAutoConnectFailed(false);
                        setAutoConnectSessionInvalid(false);
                        return;
                      }
                      if (!error && data && needsWhatsAppConnectionRecovery(data))
                        attempt(2);
                      else {
                        if (error) autoConnectStarted.current = false;
                        setAutoConnectFailed(true);
                      }
                    });
                  }
                }, 250);
                return;
              }
              setAutoConnectFailed(true);
              return;
            }
            setAutoConnectFailed(false);
            setAutoConnectSessionInvalid(false);
          },
          onError: (error) => {
            if (
              !mounted.current ||
              !connectionActive.current ||
              currentAccountId.current !== account.id
            )
              return;
            const sessionInvalid = isWhatsAppSessionInvalid(error);
            if (number === 1 && !sessionInvalid && isRetryableConnectionError(error)) {
              autoConnectRetryTimer.current = window.setTimeout(() => {
                autoConnectRetryTimer.current = undefined;
                if (
                  mounted.current &&
                  connectionActive.current &&
                  currentAccountId.current === account.id
                ) {
                  void connection.refetch().then(({ data, error: statusError }) => {
                    if (
                      !mounted.current ||
                      !connectionActive.current ||
                      currentAccountId.current !== account.id
                    )
                      return;
                    if (data && !needsWhatsAppConnectionRecovery(data)) {
                      setAutoConnectFailed(false);
                      setAutoConnectSessionInvalid(false);
                      return;
                    }
                    if (!statusError && data && needsWhatsAppConnectionRecovery(data))
                      attempt(2);
                    else {
                      if (statusError) autoConnectStarted.current = false;
                      setAutoConnectFailed(true);
                    }
                  });
                }
              }, 250);
              return;
            }
            setAutoConnectSessionInvalid(sessionInvalid);
            setAutoConnectFailed(true);
          },
        },
      );
    };
    attempt(1);
  }, [
    canConnect,
    connection.active,
    connection.data,
    connection.isError,
    connection.isLoading,
    connection.refetch,
    features.data?.connections,
    startConnection,
  ]);
  useEffect(() => {
    if (!connection.data || !['pairing', 'connected', 'reconnecting'].includes(connection.data.phase))
      return;
    setAutoConnectFailed(false);
    setAutoConnectSessionInvalid(false);
  }, [connection.data?.phase]);
  const live =
    connection.active &&
    !connection.isError &&
    connection.data?.verifiedConnected === true &&
    connection.data.desiredRunning === true;
  const connectionFailure = (connection.isError || features.isError || autoConnectFailed) && (
    <p role="status" className="text-text-secondary shrink-0 px-3 py-2 text-xs">
      {localize(
        autoConnectSessionInvalid ||
        isWhatsAppSessionInvalid(connection.error) ||
        isWhatsAppSessionInvalid(features.error)
          ? 'com_ui_whatsapp_session_required'
          : features.isError
            ? 'com_ui_whatsapp_connection_status_unavailable'
            : autoConnectFailed
            ? 'com_ui_whatsapp_connect_failed'
            : 'com_ui_whatsapp_connection_status_unavailable',
      )}
    </p>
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
          {!chat && !requestedChatId && connectionFailure}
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
            className="hover:bg-border-medium active:bg-border-heavy absolute right-0 top-0 hidden h-full w-1.5 cursor-col-resize touch-none md:block"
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
          {(chat || requestedChatId) && connectionFailure}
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
              <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_scan_qr')}</p>
            </section>
          )}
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
  const assignedCompanyAccounts = useMemo(
    () =>
      accounts.data?.accounts.filter(
        (item) => item.kind === 'company' && item.assignedToCurrentUser,
      ) ?? [],
    [accounts.data?.accounts],
  );
  const personalAccounts = useMemo(
    () => accounts.data?.accounts.filter((item) => item.kind === 'personal') ?? [],
    [accounts.data?.accounts],
  );
  const preferredAccount = accounts.data?.accounts.find(
    (item) => item.id === accounts.data?.preferredAccountId,
  );
  const defaultAccounts = useMemo(() => {
    if (assignedCompanyAccounts.length > 0) return assignedCompanyAccounts;
    if (preferredAccount?.kind === 'personal') return [preferredAccount];
    if (personalAccounts.length > 0) return personalAccounts;
    return [];
  }, [accounts.data?.accounts, assignedCompanyAccounts, personalAccounts, preferredAccount]);
  const accountOptions =
    defaultAccounts.length > 0
      ? defaultAccounts
      : (accounts.data?.accounts.filter((item) => item.kind === 'company') ?? []);
  useEffect(() => {
    if (!accounts.active || !accounts.data || accounts.isError) return;
    if (contactLink !== undefined) {
      if (contactLink && accounts.data.accounts.some((item) => item.id === contactLink.accountId))
        setAccountId(contactLink.accountId);
      else setAccountId('');
      return;
    }
    if (defaultAccounts.length === 0) {
      setAccountId('');
      return;
    }
    if (userSelectedAccount && defaultAccounts.some((item) => item.id === accountId)) return;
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
    if (defaultAccounts.some((item) => item.id === accountId)) return;
    if (accountId) setAccountId('');
    if (
      accounts.data.preferredAccountId &&
      defaultAccounts.some((item) => item.id === accounts.data?.preferredAccountId)
    ) {
      setAccountId(accounts.data.preferredAccountId);
      return;
    }
    if (defaultAccounts.length === 1) {
      setAccountId(defaultAccounts[0].id);
      return;
    }
    try {
      const remembered = sessionStorage.getItem(preferenceKey);
      const candidate = defaultAccounts.find((account) => account.id === remembered);
      if (candidate) setAccountId(candidate.id);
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
    assignedCompanyAccounts,
    defaultAccounts,
  ]);
  // A remembered ID is only a preference, never authorization to sync an account.
  // Resolve a URL contact synchronously: effects run after a DOM commit and
  // must not expose a previously selected account during that transition.
  const effectiveAccountId = contactLink === undefined ? accountId : contactLink?.accountId;
  const selected =
    accounts.active && !accounts.isError
      ? accounts.data?.accounts.find((account) => account.id === effectiveAccountId)
      : undefined;
  const companyAccountCount = accountOptions.filter((account) => account.kind === 'company').length;
  const personalAccountCount = accountOptions.filter(
    (account) => account.kind === 'personal',
  ).length;
  const assignedCompanyAccountCount = assignedCompanyAccounts.length;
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
  const firstAccount = accountOptions[0];
  const showAccountSelector =
    accountOptions.length > 1 ||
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
                    {accountOptions.map((account) => {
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
            ) : selected?.kind === 'personal' ? (
              <span
                className="text-text-secondary max-w-52 truncate text-sm"
                title={selected.label}
              >
                {selected.label}
              </span>
            ) : selected?.kind === 'company' ? (
              <span className="text-text-secondary max-w-52 truncate text-sm">
                {selected.phoneNumber}
              </span>
            ) : null}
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
