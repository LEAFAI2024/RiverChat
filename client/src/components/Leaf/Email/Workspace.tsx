import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@librechat/client';
import { useLocation } from 'react-router-dom';
import {
  privateEmailSentPreviewSchema,
  readPrivateEmailSourcePreview,
} from 'librechat-data-provider';
import type { PrivateEmailSentPreview } from 'librechat-data-provider';
import type { EmailShareSelection } from './ShareWithAgentDialog';
import type { TranslationKeys } from '~/hooks';
import {
  usePrivateEmailMailboxes,
  usePrivateEmailSignInTicket,
} from '~/data-provider/Leaf/privateEmail';
import FilexAttachmentDialog from '~/components/Leaf/WhatsApp/FilexAttachmentDialog';
import useChatReturn from '~/components/UnifiedSidebar/useChatReturn';
import SettingsDialog from '~/components/Nav/Settings/Dialog';
import ShareWithAgentDialog from './ShareWithAgentDialog';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { getResponseStatus } from '~/utils';

const MAX_EMAIL_FILE_BYTES = 25 * 1024 * 1024;

type RoundcubeFrameState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; messageKey: TranslationKeys };

function getSignInFailureMessage(code: unknown): TranslationKeys {
  switch (code) {
    case 'origin_rejected':
      return 'com_ui_email_roundcube_origin_rejected';
    case 'ticket_invalid':
    case 'ticket_redeem_failed':
      return 'com_ui_email_roundcube_ticket_failed';
    case 'source_unavailable':
      return 'com_ui_email_preview_failed';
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

function submitRoundcubeTicket(
  frame: HTMLIFrameElement,
  roundcubeUrl: URL,
  ticket: string,
  source?: PrivateEmailSentPreview,
) {
  const frameDocument = frame.contentDocument;
  if (frameDocument?.URL !== 'about:blank' || !frameDocument.head || !frameDocument.body) {
    throw new Error('EMAIL_SIGN_IN_FRAME_UNAVAILABLE');
  }

  // A form POST inherits its document's policy. no-referrer would serialize Origin as null.
  const policy = frameDocument.createElement('meta');
  policy.name = 'referrer';
  policy.content = 'strict-origin';
  frameDocument.head.append(policy);

  const action = new URL(roundcubeUrl.href);
  action.searchParams.set('_task', 'login');
  action.searchParams.set('_action', 'plugin.riverchat_signin');
  action.searchParams.delete('_mbox');
  const form = frameDocument.createElement('form');
  form.method = 'POST';
  form.action = action.href;
  form.target = '_self';
  form.hidden = true;
  const fields = source
    ? {
        ticket,
        source_folder: source.folder,
        source_uid: source.uid,
        source_validity: source.uidValidity,
      }
    : { ticket };
  for (const [name, value] of Object.entries(fields)) {
    const input = frameDocument.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  frameDocument.body.append(form);
  try {
    form.submit();
  } finally {
    form.remove();
  }
}

export default function EmailWorkspace() {
  const location = useLocation();
  const returnToChat = useChatReturn(() => getReturnToChat(location.state));
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const userId = user?.id;
  const startupConfig = useGetStartupConfig();
  const mailboxes = usePrivateEmailMailboxes(userId, isAuthenticated && user?.provider === 'leaf');
  const signInTicket = usePrivateEmailSignInTicket();
  const signInWithTicket = signInTicket.mutateAsync;
  const hashSource = useMemo(() => readPrivateEmailSourcePreview(location.hash), [location.hash]);
  const stateSourceRequested = location.state?.roundcubeSource !== undefined;
  const hashSourceRequested = location.hash.startsWith('#source=');
  const sourceRequested = stateSourceRequested || hashSourceRequested;
  const source = useMemo(
    () =>
      stateSourceRequested
        ? privateEmailSentPreviewSchema.safeParse(location.state?.roundcubeSource).data
        : hashSource,
    [hashSource, location.state, stateSourceRequested],
  );
  const mailbox = source
    ? mailboxes.data?.mailboxes.find(
        (item) => item.id === source.mailboxId && item.revision === source.mailboxRevision,
      )
    : mailboxes.data?.mailboxes[0];
  const mailboxId = mailbox?.id;
  const mailboxAddress = mailbox?.emailAddress;
  const roundcubeUrl = useMemo(
    () => getRoundcubeMailUrl(startupConfig.data?.interface?.roundcubeUrl),
    [startupConfig.data?.interface?.roundcubeUrl],
  );
  const roundcubeFrame = useRef<HTMLIFrameElement>(null);
  const signInSubmitted = useRef(false);
  const filexUploadPending = useRef(false);
  const composeReady = useRef(false);
  const canRenderFrame =
    isAuthenticated &&
    !!user?.role &&
    !mailboxes.isLoading &&
    !mailboxes.isError &&
    !startupConfig.isLoading &&
    !startupConfig.isError &&
    (!sourceRequested || !!source);
  const [roundcubeAttempt, setRoundcubeAttempt] = useState(0);
  const roundcubeFrameKey = JSON.stringify([
    userId,
    mailboxId,
    mailboxAddress,
    mailbox?.revision,
    roundcubeUrl?.href,
    roundcubeAttempt,
    source,
  ]);
  const [frameState, setFrameState] = useState<RoundcubeFrameState>({
    status: 'loading',
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareSelection, setShareSelection] = useState<EmailShareSelection>();
  const [filexPickerOpen, setFilexPickerOpen] = useState(false);
  const [filexPickerError, setFilexPickerError] = useState<TranslationKeys>();
  useEffect(() => {
    setFrameState({ status: 'loading' });
    const frame = roundcubeFrame.current;
    if (!canRenderFrame || !roundcubeUrl || !userId || !mailboxId || !mailboxAddress || !frame) {
      return;
    }

    const expectedAddress = mailboxAddress.trim().toLowerCase();
    const frameOrigin = roundcubeUrl.origin;
    let active = true;
    signInSubmitted.current = false;
    const timeout = window.setTimeout(() => {
      fail('com_ui_email_roundcube_unavailable');
    }, 15_000);
    function fail(messageKey: TranslationKeys) {
      active = false;
      signInSubmitted.current = false;
      window.clearTimeout(timeout);
      setFrameState({ status: 'error', messageKey });
    }
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (
        !active ||
        !signInSubmitted.current ||
        event.origin !== frameOrigin ||
        event.source !== frame.contentWindow ||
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
        folder?: unknown;
        uidValidity?: unknown;
        uids?: unknown;
        action?: unknown;
      };
      if (message.type === 'riverchat:roundcube:session-changed') {
        fail('com_ui_email_roundcube_session_changed');
        return;
      }
      if (message.type === 'riverchat:roundcube:signin-failed') {
        fail(getSignInFailureMessage(message.code));
        return;
      }
      if (message.type === 'riverchat:email:share') {
        if (
          message.task !== undefined ||
          typeof message.folder !== 'string' ||
          !message.folder.trim() ||
          Array.from(message.folder).some(
            (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
          ) ||
          typeof message.uidValidity !== 'string' ||
          !/^[1-9]\d{0,9}$/.test(message.uidValidity) ||
          !Array.isArray(message.uids) ||
          message.uids.length < 1 ||
          message.uids.length > 3 ||
          message.uids.some((uid) => typeof uid !== 'string' || !/^[1-9]\d{0,9}$/.test(uid)) ||
          new Set(message.uids).size !== message.uids.length
        ) {
          return;
        }
        setShareSelection({
          folder: message.folder,
          uidValidity: message.uidValidity,
          uids: message.uids as string[],
        });
        return;
      }
      if (message.type === 'riverchat:roundcube:attachment-result') {
        if (!filexUploadPending.current) return;
        filexUploadPending.current = false;
        if (message.task === 'attached') {
          setFilexPickerOpen(false);
          setFilexPickerError(undefined);
        } else if (message.task === 'error') {
          setFilexPickerOpen(false);
          setFilexPickerError('com_ui_email_filex_attach_failed');
        }
        return;
      }
      if (message.type === 'riverchat:roundcube:compose-state') {
        composeReady.current =
          typeof message.action === 'string' &&
          ['compose', 'reply', 'forward', 'draft', 'edit'].includes(message.action);
        if (!composeReady.current) {
          filexUploadPending.current = false;
          setFilexPickerOpen(false);
        }
        return;
      }
      if (message.type === 'riverchat:roundcube:filex-picker') {
        if (message.task !== undefined || !composeReady.current) return;
        setFilexPickerOpen(true);
        setFilexPickerError(undefined);
        return;
      }
      if (message.type !== 'riverchat:roundcube:ready') return;

      window.clearTimeout(timeout);
      if (
        message.task !== 'mail' &&
        message.task !== 'addressbook' &&
        message.task !== 'settings'
      ) {
        fail('com_ui_email_roundcube_session_missing');
        return;
      }
      if (
        typeof message.username !== 'string' ||
        message.username.trim().toLowerCase() !== expectedAddress
      ) {
        fail('com_ui_email_roundcube_identity_mismatch');
        return;
      }
      setFrameState({ status: 'ready' });
    };

    window.addEventListener('message', handleMessage);
    void signInWithTicket({ mailboxId })
      .then(({ ticket }) => {
        if (!active || roundcubeFrame.current !== frame) return;
        signInSubmitted.current = true;
        submitRoundcubeTicket(frame, roundcubeUrl, ticket, source);
      })
      .catch(() => {
        if (active) {
          fail('com_ui_email_roundcube_signin_failed');
        }
      });
    return () => {
      active = false;
      signInSubmitted.current = false;
      composeReady.current = false;
      filexUploadPending.current = false;
      window.clearTimeout(timeout);
      window.removeEventListener('message', handleMessage);
    };
  }, [
    canRenderFrame,
    mailboxAddress,
    mailboxId,
    roundcubeUrl,
    roundcubeFrameKey,
    userId,
    signInWithTicket,
    source,
  ]);

  const probeRoundcube = () => {
    if (!signInSubmitted.current) return;
    if (frameState.status === 'ready') setFrameState({ status: 'loading' });
    if (!roundcubeUrl) return;
    roundcubeFrame.current?.contentWindow?.postMessage(
      { type: 'riverchat:roundcube:probe' },
      roundcubeUrl.origin,
    );
    roundcubeFrame.current?.contentWindow?.postMessage(
      { type: 'riverchat:roundcube:compose-state-request' },
      roundcubeUrl.origin,
    );
  };

  if (!isAuthenticated || !userId || user?.provider !== 'leaf') {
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
        <p className="text-text-destructive text-sm">
          {localize(
            getResponseStatus(mailboxes.error) === 403
              ? 'com_ui_leaf_feature_denied'
              : 'com_ui_email_config_failed',
          )}
        </p>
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
  } else if (sourceRequested && (!source || !mailbox)) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_preview_failed')}
      </p>
    );
  } else if (!mailbox) {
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
              setRoundcubeAttempt((attempt) => attempt + 1);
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
        <div className="bg-surface-primary relative min-h-0 flex-1">
          {frameOverlay}
          <iframe
            key={roundcubeFrameKey}
            ref={roundcubeFrame}
            title={localize('com_ui_email_title')}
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
          onClick={() => void returnToChat()}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          <span>{localize('com_ui_email_back_to_chat')}</span>
        </Button>
        <h1 className="text-text-primary truncate text-lg font-semibold">
          {localize('com_ui_email_title')}
        </h1>
      </header>
      {content}
      {filexPickerError && (
        <p className="text-text-destructive px-4 py-2 text-sm" role="alert">
          {localize(filexPickerError)}
        </p>
      )}
      {filexPickerOpen && userId && (
        <FilexAttachmentDialog
          userId={userId}
          maxBytes={MAX_EMAIL_FILE_BYTES}
          titleKey="com_ui_email_filex_picker_title"
          descriptionKey="com_ui_email_filex_picker_description"
          searchKey="com_ui_email_filex_search"
          select={(file) => {
            const frame = roundcubeFrame.current;
            if (
              !frame?.contentWindow ||
              !roundcubeUrl ||
              frameState.status !== 'ready' ||
              !composeReady.current
            ) {
              setFilexPickerError('com_ui_email_filex_attach_failed');
              setFilexPickerOpen(false);
              return;
            }
            filexUploadPending.current = true;
            void file
              .arrayBuffer()
              .then((buffer) => {
                if (
                  !frame.contentWindow ||
                  !roundcubeUrl ||
                  frameState.status !== 'ready' ||
                  !composeReady.current
                ) {
                  filexUploadPending.current = false;
                  setFilexPickerOpen(false);
                  setFilexPickerError('com_ui_email_filex_attach_failed');
                  return;
                }
                frame.contentWindow.postMessage(
                  { type: 'riverchat:roundcube:probe' },
                  roundcubeUrl.origin,
                );
                frame.contentWindow.postMessage(
                  {
                    type: 'riverchat:roundcube:attach-bytes',
                    name: file.name,
                    mimeType: file.type || 'application/octet-stream',
                    bytes: buffer,
                  },
                  roundcubeUrl.origin,
                );
              })
              .catch(() => {
                filexUploadPending.current = false;
                setFilexPickerOpen(false);
                setFilexPickerError('com_ui_email_filex_attach_failed');
              });
          }}
          close={() => setFilexPickerOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} initialTab="email" />
      )}
      {shareSelection && mailbox && userId && (
        <ShareWithAgentDialog
          accountId={userId}
          mailboxId={mailbox.id}
          mailboxRevision={mailbox.revision}
          source={shareSelection}
          close={() => setShareSelection(undefined)}
        />
      )}
    </main>
  );
}
