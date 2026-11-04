import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@librechat/client';
import { PermissionTypes } from 'librechat-data-provider';
import { useLocation, useNavigate } from 'react-router-dom';
import { usePrivateEmailMailboxes } from '~/data-provider/Leaf/privateEmail';
import SettingsDialog from '~/components/Nav/Settings/Dialog';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import { useAuthContext, useLocalize } from '~/hooks';
import PrivateInbox from './PrivateInbox';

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
  const mailboxes = usePrivateEmailMailboxes(userId, !!userId);
  const privateMailboxes = mailboxes.data?.mailboxes ?? [];
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (!isAuthenticated || !userId || !user?.role) {
    return (
      <p className="p-4" role="alert">
        {localize('com_ui_email_user_unavailable')}
      </p>
    );
  }

  let content;
  if (mailboxes.isLoading) {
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
  } else {
    content = <PrivateInbox userId={userId} mailboxes={privateMailboxes} />;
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
    <FeatureAccess permissionType={PermissionTypes.LEAF_EMAIL} leafOnly>
      <EmailWorkspaceContent />
    </FeatureAccess>
  );
}
