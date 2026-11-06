import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@librechat/client';
import { PermissionTypes } from 'librechat-data-provider';
import { useLocation, useNavigate } from 'react-router-dom';
import type { TranslationKeys } from '~/hooks';
import {
  usePrivateEmailMailboxes,
  usePrivateEmailSignInTicket,
} from '~/data-provider/Leaf/privateEmail';
import SettingsDialog from '~/components/Nav/Settings/Dialog';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';

type RoundcubeFrameState =
  | { status: 'loading' }
  | { status: 'ready'; emailAddress: string }
  | { status: 'error'; messageKey: TranslationKeys };

function getSignInFailureMessage(code: unknown): TranslationKeys {
  switch (code) {
    case 'origin_rejected':
      return 'com_ui_email_roundcube_origin_rejected';
    case 'ticket_invalid':
    case 'ticket_redeem_failed':
      return 'com_ui_email_roundcube_ticket_failed';
    case 'mailbox_login_failed':
      return 'com_ui_email_roundcube_mailbox_login_failed';
    default:
      return 'com_ui_email_roundcube_signin_failed';
  }
}

function getRoundcubeMailUrl(configuredUrl: string | undefined): URL | undefined {
  if (!configuredUrl) return undefined;
  try {
    const url = new URL(configuredUrl);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.origin === window.location.origin ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
    ) {
      return undefined;
    }
    url.searchParams.set('_task', 'mail');
    url.searchParams.set('_mbox', 'INBOX');
    return url;
  } catch (_error) {
    return undefined;
  }
}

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

function EmailWorkspaceContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const returnToChat = getReturnToChat(location.state);
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const userId = user?.id;
  const startupConfig = useGetStartupConfig();
  const mailboxes = usePrivateEmailMailboxes(userId, !!userId);
  const signInTicket = usePrivateEmailSignInTicket();
  const signInWithTicket = signInTicket.mutateAsync;
  const privateMailboxes = useMemo(
    () => mailboxes.data?.mailboxes ?? [],
    [mailboxes.data?.mailboxes],
  );
  const roundcubeUrl = useMemo(
    () => getRoundcubeMailUrl(startupConfig.data?.interface?.roundcubeUrl),
    [startupConfig.data?.interface?.roundcubeUrl],
  );
  const roundcubeFrame = useRef<HTMLIFrameElement>(null);
  const signInSubmitted = useRef(false);
  const [roundcubeFrameKey, setRoundcubeFrameKey] = useState(0);
  const [frameState, setFrameState] = useState<RoundcubeFrameState>({ status: 'loading' });
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    setFrameState({ status: 'loading' });
    if (!roundcubeUrl || !userId || privateMailboxes.length === 0) return;
    const mailbox = privateMailboxes[0];
    if (!mailbox) return;

    const expectedAddresses = new Map(
      privateMailboxes.map((mailbox) => [
        mailbox.emailAddress.trim().toLowerCase(),
        mailbox.emailAddress,
      ]),
    );
    const frameOrigin = roundcubeUrl.origin;
    const timeout = window.setTimeout(() => {
      setFrameState({ status: 'error', messageKey: 'com_ui_email_roundcube_unavailable' });
    }, 15_000);
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (
        event.origin !== frameOrigin ||
        event.source !== roundcubeFrame.current?.contentWindow ||
        !event.data ||
        typeof event.data !== 'object'
      ) {
        return;
      }

      const message = event.data as {
        type?: unknown;
        task?: unknown;
        username?: unknown;
        code?: unknown;
      };
      if (message.type === 'riverchat:roundcube:session-changed') {
        window.clearTimeout(timeout);
        setFrameState({ status: 'error', messageKey: 'com_ui_email_roundcube_session_changed' });
        return;
      }
      if (message.type === 'riverchat:roundcube:signin-failed') {
        window.clearTimeout(timeout);
        setFrameState({ status: 'error', messageKey: getSignInFailureMessage(message.code) });
        return;
      }
      if (message.type !== 'riverchat:roundcube:ready') return;

      window.clearTimeout(timeout);
      if (message.task !== 'mail') {
        setFrameState({ status: 'error', messageKey: 'com_ui_email_roundcube_session_missing' });
        return;
      }
      if (typeof message.username !== 'string') {
        setFrameState({ status: 'error', messageKey: 'com_ui_email_roundcube_identity_mismatch' });
        return;
      }
      const emailAddress = expectedAddresses.get(message.username.trim().toLowerCase());
      if (!emailAddress) {
        setFrameState({ status: 'error', messageKey: 'com_ui_email_roundcube_identity_mismatch' });
        return;
      }
      setFrameState({ status: 'ready', emailAddress });
    };

    window.addEventListener('message', handleMessage);
    let active = true;
    signInSubmitted.current = false;
    void signInWithTicket({ mailboxId: mailbox.id })
      .then(({ ticket }) => {
        if (!active) return;
        const frame = roundcubeFrame.current;
        if (!frame) throw new Error('EMAIL_SIGN_IN_FRAME_UNAVAILABLE');
        const action = new URL(roundcubeUrl.href);
        action.searchParams.set('_task', 'login');
        action.searchParams.set('_action', 'plugin.riverchat_signin');
        action.searchParams.delete('_mbox');
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = action.href;
        form.target = 'riverchat-email-frame';
        form.hidden = true;
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'ticket';
        input.value = ticket;
        form.append(input);
        document.body.append(form);
        signInSubmitted.current = true;
        form.submit();
        form.remove();
      })
      .catch(() => {
        if (active) {
          window.clearTimeout(timeout);
          setFrameState({ status: 'error', messageKey: 'com_ui_email_roundcube_signin_failed' });
        }
      });
    return () => {
      active = false;
      signInSubmitted.current = false;
      window.clearTimeout(timeout);
      window.removeEventListener('message', handleMessage);
    };
  }, [privateMailboxes, roundcubeUrl, roundcubeFrameKey, userId, signInWithTicket]);

  const probeRoundcube = () => {
    if (!signInSubmitted.current) return;
    if (frameState.status === 'ready') setFrameState({ status: 'loading' });
    if (!roundcubeUrl) return;
    roundcubeFrame.current?.contentWindow?.postMessage(
      { type: 'riverchat:roundcube:probe' },
      roundcubeUrl.origin,
    );
  };

  if (!isAuthenticated || !userId || !user?.role) {
    return (
      <p className="p-4" role="alert">
        {localize('com_ui_email_user_unavailable')}
      </p>
    );
  }

  let content;
  if (mailboxes.isLoading || startupConfig.isLoading) {
    content = (
      <p className="text-text-secondary p-4 text-sm" role="status">
        {localize('com_ui_loading')}
      </p>
    );
  } else if (mailboxes.isError) {
    content = (
      <div className="space-y-3 p-4" role="alert">
        <p className="text-text-destructive text-sm">{localize('com_ui_email_config_failed')}</p>
        <Button type="button" variant="outline" onClick={() => void mailboxes.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  } else if (startupConfig.isError) {
    content = (
      <div className="space-y-3 p-4" role="alert">
        <p className="text-text-destructive text-sm">
          {localize('com_ui_email_roundcube_unavailable')}
        </p>
        <Button type="button" variant="outline" onClick={() => void startupConfig.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  } else if (privateMailboxes.length === 0) {
    content = (
      <section className="m-auto max-w-lg space-y-3 p-6 text-center">
        <h2 className="text-text-primary text-lg font-semibold">
          {localize('com_ui_email_private_scope_title')}
        </h2>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_email_private_not_connected')}
        </p>
        <Button type="button" onClick={() => setSettingsOpen(true)}>
          {localize('com_ui_email_connection_configure')}
        </Button>
      </section>
    );
  } else if (!roundcubeUrl) {
    content = (
      <section className="m-auto max-w-lg p-6 text-center" role="alert">
        <p className="text-text-destructive text-sm">
          {localize('com_ui_email_roundcube_not_configured')}
        </p>
      </section>
    );
  } else {
    const errorMessage: TranslationKeys | undefined =
      frameState.status === 'error' ? frameState.messageKey : undefined;
    let emailLabel = localize('com_ui_email_title');
    if (privateMailboxes.length === 1) {
      emailLabel = privateMailboxes[0].emailAddress;
    }
    if (frameState.status === 'ready') {
      emailLabel = frameState.emailAddress;
    }
    let frameOverlay;
    if (errorMessage) {
      frameOverlay = (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-text-destructive text-sm" role="alert">
            {localize(errorMessage)}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setFrameState({ status: 'loading' });
              setRoundcubeFrameKey((key) => key + 1);
            }}
          >
            {localize('com_ui_email_roundcube_retry')}
          </Button>
        </div>
      );
    } else if (frameState.status === 'loading') {
      frameOverlay = (
        <p
          className="text-text-secondary absolute inset-0 z-10 flex items-center justify-center p-6 text-sm"
          role="status"
        >
          {localize('com_ui_email_roundcube_loading')}
        </p>
      );
    }
    content = (
      <section className="flex min-h-0 flex-1 flex-col" aria-label={localize('com_ui_email_title')}>
        <div className="border-border-light flex min-h-11 shrink-0 items-center border-b px-4 py-2">
          <span className="text-text-primary min-w-0 truncate text-sm font-medium">
            {emailLabel}
          </span>
        </div>
        <div className="bg-surface-primary relative min-h-0 flex-1">
          {frameOverlay}
          <iframe
            key={roundcubeFrameKey}
            ref={roundcubeFrame}
            title={localize('com_ui_email_title')}
            name="riverchat-email-frame"
            src="about:blank"
            referrerPolicy="no-referrer"
            onLoad={probeRoundcube}
            className={`absolute inset-0 size-full border-0 ${frameState.status === 'ready' ? 'visible' : 'invisible'}`}
          />
        </div>
      </section>
    );
  }

  return (
    <main className="flex h-full min-h-0 flex-col">
      <header className="border-border-light flex shrink-0 items-center gap-3 border-b px-4 py-2">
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
        <h1 className="text-text-primary truncate text-lg font-semibold">
          {localize('com_ui_email_title')}
        </h1>
      </header>
      {content}
      {settingsOpen && (
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} initialTab="email" />
      )}
    </main>
  );
}

export default function EmailWorkspace() {
  return (
    <FeatureAccess permissionType={PermissionTypes.LEAF_EMAIL}>
      <EmailWorkspaceContent />
    </FeatureAccess>
  );
}
