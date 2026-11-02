import { useEffect, useRef, useState } from 'react';
import { Button } from '@librechat/client';
import { PermissionTypes, roundcubeUrlSchema } from 'librechat-data-provider';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';

type RoundcubeMessage = {
  type: string;
  task?: string;
  nonce?: string;
  username?: string | null;
};

type FrameStatus = 'checking' | 'ready' | 'logging-out' | 'error';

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

export default function EmailWorkspace() {
  const localize = useLocalize();
  const localizeRef = useRef(localize);
  localizeRef.current = localize;
  const { user } = useAuthContext();
  const { data, isLoading, isError } = useGetStartupConfig();
  const url = data?.interface?.roundcubeUrl;
  const userId = user?.id;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pendingLogoutRef = useRef<string | null>(null);
  const restoreOwnerAfterCancelRef = useRef<string | null>(null);
  const logoutTimeoutRef = useRef<number | null>(null);
  const handshakeTimeoutRef = useRef<number | null>(null);
  const [frameStatus, setFrameStatus] = useState<FrameStatus>('checking');
  const [readyOwner, setReadyOwner] = useState<string | null>(null);
  const [frameRevision, setFrameRevision] = useState(0);

  useEffect(() => {
    if (!userId || !url || !hasIsolatedRoundcubeOrigin(url)) {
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
  }, [url, userId]);

  useEffect(() => {
    if (!userId || !url || !hasIsolatedRoundcubeOrigin(url)) {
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
          writeRoundcubeSession(expectedOwner, null);
          setReadyOwner(userId);
          setFrameStatus('ready');
        } else if (event.data.task === 'mail' && typeof event.data.username === 'string') {
          if (storedSession?.owner !== expectedOwner) {
            beginLogout();
          } else if (
            storedSession.username === null ||
            storedSession.username === event.data.username
          ) {
            writeRoundcubeSession(expectedOwner, event.data.username);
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
        writeRoundcubeSession(expectedOwner, null);
        setReadyOwner(userId);
        setFrameStatus('ready');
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
  }, [url, userId]);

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
  if (isLoading) {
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

  return (
    <FeatureAccess
      permissionType={PermissionTypes.LEAF_EMAIL}
      emailRAndDEnabled={Boolean(url && hasIsolatedRoundcubeOrigin(url))}
    >
      <main className="flex h-full min-h-0 flex-col">
        <header className="border-border-light flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2">
          <h1 className="text-lg font-semibold">{localize('com_ui_email_title')}</h1>
          {url && hasIsolatedRoundcubeOrigin(url) && userId && frameStatus === 'ready' && (
            <Button type="button" variant="outline" size="sm" onClick={switchEmailAccount}>
              {localize('com_ui_email_switch_account')}
            </Button>
          )}
        </header>
        {content}
      </main>
    </FeatureAccess>
  );
}

function getFrameStatusMessage(
  status: FrameStatus,
): 'com_ui_email_logging_out' | 'com_ui_email_session_error' | 'com_ui_email_checking_session' {
  if (status === 'logging-out') {
    return 'com_ui_email_logging_out';
  }
  if (status === 'error') {
    return 'com_ui_email_session_error';
  }
  return 'com_ui_email_checking_session';
}
