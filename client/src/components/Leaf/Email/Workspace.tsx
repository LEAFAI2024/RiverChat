import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@librechat/client';
import { useLocation, useNavigate } from 'react-router-dom';
import { PermissionTypes, roundcubeUrlSchema } from 'librechat-data-provider';
import { usePrivateEmailMailboxes } from '~/data-provider/Leaf/privateEmail';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import PrivateInbox from './PrivateInbox';

type RoundcubeMessage = {
  type: string;
  task?: string;
  nonce?: string;
  username?: string | null;
};

function getReturnToChat(state: unknown): string {
  if (!state || typeof state !== 'object' || !('returnTo' in state)) {
    return '/c/new';
  }
  const returnTo = state.returnTo;
  if (typeof returnTo !== 'string') {
    return '/c/new';
  }
  try {
    const target = new URL(returnTo, window.location.origin);
    if (target.origin === window.location.origin && target.pathname.startsWith('/c/')) {
      return `${target.pathname}${target.search}${target.hash}`;
    }
  } catch (_error) {
    return '/c/new';
  }
  return '/c/new';
}

type FrameStatus = 'checking' | 'ready' | 'logging-out' | 'login-required' | 'error';

const SESSION_OWNER_KEY = 'riverchat-roundcube-session';
const LOGOUT_TIMEOUT_MS = 10_000;

type RoundcubeSession = {
  owner: string;
  username: string | null;
};

function hasIsolatedRoundcubeOrigin(url: string): boolean {
  if (!roundcubeUrlSchema.safeParse(url).success) {
    return false;
  }
  return new URL(url).origin !== window.location.origin;
}

function readRoundcubeSession(): RoundcubeSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_OWNER_KEY);
    if (!raw) {
      return null;
    }
    const value: unknown = JSON.parse(raw);
    if (
      value &&
      typeof value === 'object' &&
      'owner' in value &&
      typeof value.owner === 'string' &&
      'username' in value &&
      (typeof value.username === 'string' || value.username === null)
    ) {
      return { owner: value.owner, username: value.username };
    }
  } catch (_error) {
    return null;
  }
  return null;
}

function writeRoundcubeSession(owner: string, username: string | null) {
  window.sessionStorage.setItem(SESSION_OWNER_KEY, JSON.stringify({ owner, username }));
}

function probeRoundcube(
  frameRef: { current: HTMLIFrameElement | null },
  url: string,
  handshakeTimeoutRef: { current: number | null },
  setFrameStatus: (status: FrameStatus) => void,
) {
  if (!hasIsolatedRoundcubeOrigin(url)) {
    return;
  }
  if (handshakeTimeoutRef.current !== null) {
    window.clearTimeout(handshakeTimeoutRef.current);
  }
  setFrameStatus('checking');
  handshakeTimeoutRef.current = window.setTimeout(() => {
    handshakeTimeoutRef.current = null;
    setFrameStatus('error');
  }, LOGOUT_TIMEOUT_MS);
  frameRef.current?.contentWindow?.postMessage(
    { type: 'riverchat:roundcube:probe' },
    new URL(url).origin,
  );
}

function EmailWorkspaceContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const returnToChat = getReturnToChat(location.state);
  const localize = useLocalize();
  const localizeRef = useRef(localize);
  localizeRef.current = localize;
  const { isAuthenticated, user } = useAuthContext();
  const { data: privateMailboxList } = usePrivateEmailMailboxes(user?.id, !!user?.id);
  const privateMailboxes = privateMailboxList?.mailboxes ?? [];
  const privateMailboxId = privateMailboxes[0]?.id;
  const { data, isLoading, isError } = useGetStartupConfig();
  const url = data?.interface?.roundcubeUrl;
  const userId = user?.id;
  const userEmail = user?.email?.trim().toLowerCase();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pendingLogoutRef = useRef<string | null>(null);
  const restoreOwnerAfterCancelRef = useRef<string | null>(null);
  const logoutTimeoutRef = useRef<number | null>(null);
  const handshakeTimeoutRef = useRef<number | null>(null);
  const [frameStatus, setFrameStatus] = useState<FrameStatus>('checking');
  const [readyOwner, setReadyOwner] = useState<string | null>(null);
  const [frameRevision, setFrameRevision] = useState(0);

  useEffect(() => {
    if (privateMailboxId || !userId || !url || !hasIsolatedRoundcubeOrigin(url)) {
      setReadyOwner(null);
      setFrameStatus('checking');
      return;
    }

    setReadyOwner(null);
    setFrameStatus('checking');

    return () => {
      if (logoutTimeoutRef.current !== null) {
        window.clearTimeout(logoutTimeoutRef.current);
        logoutTimeoutRef.current = null;
      }
      if (handshakeTimeoutRef.current !== null) {
        window.clearTimeout(handshakeTimeoutRef.current);
        handshakeTimeoutRef.current = null;
      }
      pendingLogoutRef.current = null;
    };
  }, [privateMailboxId, url, userId]);

  useEffect(() => {
    if (privateMailboxId || !userId || !url || !hasIsolatedRoundcubeOrigin(url)) {
      return;
    }

    const roundcubeOrigin = new URL(url).origin;
    const expectedOwner = `${userId}|${roundcubeOrigin}`;
    const send = (message: Record<string, string>) => {
      frameRef.current?.contentWindow?.postMessage(message, roundcubeOrigin);
    };

    const beginLogout = () => {
      const nonce = crypto.randomUUID();
      pendingLogoutRef.current = nonce;
      restoreOwnerAfterCancelRef.current = null;
      setReadyOwner(null);
      setFrameStatus('logging-out');
      send({ type: 'riverchat:roundcube:logout', nonce });
      logoutTimeoutRef.current = window.setTimeout(() => {
        if (pendingLogoutRef.current === nonce) {
          pendingLogoutRef.current = null;
          setFrameStatus('error');
        }
      }, LOGOUT_TIMEOUT_MS);
    };

    const onMessage = (event: MessageEvent<RoundcubeMessage>) => {
      if (
        event.origin !== roundcubeOrigin ||
        event.source !== frameRef.current?.contentWindow ||
        !event.data ||
        typeof event.data.type !== 'string'
      ) {
        return;
      }

      if (event.data.type === 'riverchat:roundcube:ready') {
        if (handshakeTimeoutRef.current !== null) {
          window.clearTimeout(handshakeTimeoutRef.current);
          handshakeTimeoutRef.current = null;
        }
        const storedSession = readRoundcubeSession();
        if (event.data.task === 'login') {
          window.sessionStorage.removeItem(SESSION_OWNER_KEY);
          setReadyOwner(null);
          setFrameStatus('login-required');
        } else if (event.data.task === 'mail' && typeof event.data.username === 'string') {
          const roundcubeUsername = event.data.username.trim().toLowerCase();
          if (!userEmail || roundcubeUsername !== userEmail) {
            beginLogout();
          } else if (storedSession && storedSession.owner !== expectedOwner) {
            beginLogout();
          } else if (
            !storedSession ||
            storedSession.username === null ||
            storedSession.username.trim().toLowerCase() === roundcubeUsername
          ) {
            writeRoundcubeSession(expectedOwner, roundcubeUsername);
            setReadyOwner(userId);
            setFrameStatus('ready');
          } else {
            beginLogout();
          }
        } else {
          beginLogout();
        }
      } else if (
        event.data.type === 'riverchat:roundcube:logout-complete' &&
        event.data.nonce === pendingLogoutRef.current
      ) {
        if (logoutTimeoutRef.current !== null) {
          window.clearTimeout(logoutTimeoutRef.current);
          logoutTimeoutRef.current = null;
        }
        if (handshakeTimeoutRef.current !== null) {
          window.clearTimeout(handshakeTimeoutRef.current);
          handshakeTimeoutRef.current = null;
        }
        pendingLogoutRef.current = null;
        restoreOwnerAfterCancelRef.current = null;
        window.sessionStorage.removeItem(SESSION_OWNER_KEY);
        setReadyOwner(null);
        setFrameStatus('login-required');
      } else if (
        event.data.type === 'riverchat:roundcube:logout-confirmation-required' &&
        event.data.nonce === pendingLogoutRef.current
      ) {
        const discardDraft = window.confirm(
          localizeRef.current('com_ui_email_discard_draft_confirmation'),
        );
        if (discardDraft) {
          send({ type: 'riverchat:roundcube:logout-confirm', nonce: event.data.nonce });
        } else {
          if (logoutTimeoutRef.current !== null) {
            window.clearTimeout(logoutTimeoutRef.current);
            logoutTimeoutRef.current = null;
          }
          pendingLogoutRef.current = null;
          if (restoreOwnerAfterCancelRef.current === userId) {
            setReadyOwner(userId);
            setFrameStatus('ready');
          } else {
            setFrameStatus('error');
          }
          restoreOwnerAfterCancelRef.current = null;
        }
      } else if (event.data.type === 'riverchat:roundcube:session-changed') {
        if (logoutTimeoutRef.current !== null) {
          window.clearTimeout(logoutTimeoutRef.current);
          logoutTimeoutRef.current = null;
        }
        if (handshakeTimeoutRef.current !== null) {
          window.clearTimeout(handshakeTimeoutRef.current);
          handshakeTimeoutRef.current = null;
        }
        pendingLogoutRef.current = null;
        restoreOwnerAfterCancelRef.current = null;
        window.sessionStorage.removeItem(SESSION_OWNER_KEY);
        setReadyOwner(null);
        setFrameStatus('error');
        setFrameRevision((revision) => revision + 1);
      } else if (
        event.data.type === 'riverchat:roundcube:logout-failed' &&
        event.data.nonce === pendingLogoutRef.current
      ) {
        if (logoutTimeoutRef.current !== null) {
          window.clearTimeout(logoutTimeoutRef.current);
          logoutTimeoutRef.current = null;
        }
        pendingLogoutRef.current = null;
        setFrameStatus('error');
      }
    };

    window.addEventListener('message', onMessage);
    probeRoundcube(frameRef, url, handshakeTimeoutRef, setFrameStatus);
    return () => window.removeEventListener('message', onMessage);
  }, [privateMailboxId, url, userId, userEmail]);

  function switchEmailAccount() {
    if (!userId || !url || !hasIsolatedRoundcubeOrigin(url) || frameStatus !== 'ready') {
      return;
    }
    const nonce = crypto.randomUUID();
    if (logoutTimeoutRef.current !== null) {
      window.clearTimeout(logoutTimeoutRef.current);
      logoutTimeoutRef.current = null;
    }
    if (handshakeTimeoutRef.current !== null) {
      window.clearTimeout(handshakeTimeoutRef.current);
      handshakeTimeoutRef.current = null;
    }
    pendingLogoutRef.current = nonce;
    restoreOwnerAfterCancelRef.current = userId;
    setReadyOwner(null);
    setFrameStatus('logging-out');
    frameRef.current?.contentWindow?.postMessage(
      { type: 'riverchat:roundcube:logout', nonce },
      new URL(url).origin,
    );
    logoutTimeoutRef.current = window.setTimeout(() => {
      if (pendingLogoutRef.current === nonce) {
        pendingLogoutRef.current = null;
        setFrameStatus('error');
      }
    }, LOGOUT_TIMEOUT_MS);
  }

  function retryRoundcubeSession() {
    if (logoutTimeoutRef.current !== null) {
      window.clearTimeout(logoutTimeoutRef.current);
      logoutTimeoutRef.current = null;
    }
    if (handshakeTimeoutRef.current !== null) {
      window.clearTimeout(handshakeTimeoutRef.current);
      handshakeTimeoutRef.current = null;
    }
    pendingLogoutRef.current = null;
    setReadyOwner(null);
    setFrameStatus('checking');
    setFrameRevision((revision) => revision + 1);
  }

  let content;
  if (privateMailboxId && userId) {
    content = <PrivateInbox key={userId} userId={userId} mailboxes={privateMailboxes} />;
  } else if (isLoading) {
    content = (
      <p className="p-4" role="status">
        {localize('com_ui_loading')}
      </p>
    );
  } else if (isError) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_config_failed')}
      </p>
    );
  } else if (!url) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_not_configured')}
      </p>
    );
  } else if (!roundcubeUrlSchema.safeParse(url).success) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_invalid_config')}
      </p>
    );
  } else if (!hasIsolatedRoundcubeOrigin(url)) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_origin_not_isolated')}
      </p>
    );
  } else {
    content = userId ? (
      <>
        {frameStatus !== 'ready' && (
          <div className="p-4" role={frameStatus === 'error' ? 'alert' : 'status'}>
            <p>{localize(getFrameStatusMessage(frameStatus))}</p>
            {frameStatus === 'login-required' && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                >
                  {localize('com_ui_email_sign_in')}
                </Button>
                <Button type="button" variant="outline" onClick={retryRoundcubeSession}>
                  {localize('com_ui_email_retry_session')}
                </Button>
              </div>
            )}
            {frameStatus === 'error' && (
              <Button
                className="mt-3"
                type="button"
                variant="outline"
                onClick={retryRoundcubeSession}
              >
                {localize('com_ui_email_retry_session')}
              </Button>
            )}
          </div>
        )}
        <iframe
          key={frameRevision}
          ref={frameRef}
          className={`min-h-0 w-full flex-1 border-0 ${frameStatus === 'ready' && readyOwner === userId ? '' : 'invisible'}`}
          title={localize('com_ui_email_title')}
          src={url}
          onLoad={() => probeRoundcube(frameRef, url, handshakeTimeoutRef, setFrameStatus)}
          aria-hidden={frameStatus !== 'ready' || readyOwner !== userId}
        />
      </>
    ) : (
      <p className="p-4" role="alert">
        {localize('com_ui_email_user_unavailable')}
      </p>
    );
  }

  if (!isAuthenticated || !user?.role) {
    return (
      <p className="p-4" role="alert">
        {localize('com_ui_email_user_unavailable')}
      </p>
    );
  }

  return (
    <main className="flex h-full min-h-0 flex-col">
      <header className="border-border-light flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            aria-label={localize('com_ui_email_back_to_chat')}
            onClick={() => navigate(returnToChat)}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span>{localize('com_ui_email_back_to_chat')}</span>
          </Button>
          <h1 className="sr-only text-lg font-semibold sm:not-sr-only">
            {localize('com_ui_email_title')}
          </h1>
        </div>
        {!privateMailboxId &&
          url &&
          hasIsolatedRoundcubeOrigin(url) &&
          userId &&
          frameStatus === 'ready' && (
            <Button type="button" variant="outline" size="sm" onClick={switchEmailAccount}>
              {localize('com_ui_email_switch_account')}
            </Button>
          )}
      </header>
      {content}
    </main>
  );
}

function getFrameStatusMessage(
  status: FrameStatus,
):
  | 'com_ui_email_logging_out'
  | 'com_ui_email_login_required'
  | 'com_ui_email_session_error'
  | 'com_ui_email_checking_session' {
  if (status === 'logging-out') {
    return 'com_ui_email_logging_out';
  }
  if (status === 'login-required') {
    return 'com_ui_email_login_required';
  }
  if (status === 'error') {
    return 'com_ui_email_session_error';
  }
  return 'com_ui_email_checking_session';
}

export default function EmailWorkspace() {
  return (
    <FeatureAccess permissionType={PermissionTypes.LEAF_EMAIL} leafOnly>
      <EmailWorkspaceContent />
    </FeatureAccess>
  );
}
