import { lazy, Suspense } from 'react';
import { ArrowLeft, Files } from 'lucide-react';
import { Alert, Button } from '@librechat/client';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import useChatReturn from '~/components/UnifiedSidebar/useChatReturn';
import { useAuthContext, useLocalize } from '~/hooks';
import useHasAccess from '~/hooks/Roles/useHasAccess';

const Workspace = lazy(() => import('./Workspace'));

export default function FilexPage() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const conversationId = params.get('conversationId');
  const chatPath =
    conversationId && conversationId !== 'new'
      ? `/c/${encodeURIComponent(conversationId)}`
      : '/c/new';
  const returnToChat = useChatReturn(() => navigate(chatPath));
  const { roles, user, roleLoadFailed, roleLoadRequestId, retryRoles } = useAuthContext();
  // Keep existing saved Files permissions effective during provider retirement.
  const canUse = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.READ,
  });
  let content: ReactNode;
  if (roleLoadFailed)
    content = (
      <Alert variant="error" className="m-4">
        <p>{localize('com_ui_leaf_roles_load_failed')}</p>
        <p>
          {roleLoadRequestId
            ? `${localize('com_ui_leaf_request_id')}: ${roleLoadRequestId}`
            : localize('com_ui_leaf_no_server_request_id')}
        </p>
        <Button variant="outline" size="sm" onClick={retryRoles}>
          {localize('com_ui_retry')}
        </Button>
      </Alert>
    );
  else if (user?.role != null && !roles?.[user.role])
    content = (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  else if (!canUse || !canRead)
    content = (
      <Alert variant="warning" className="m-4">
        {localize('com_ui_leaf_feature_denied')}
      </Alert>
    );
  else
    content = (
      <Suspense
        fallback={
          <p role="status" className="p-4">
            {localize('com_ui_loading')}
          </p>
        }
      >
        <Workspace />
      </Suspense>
    );
  return (
    <main className="flex h-full min-h-0 flex-col">
      <header className="border-border-light flex shrink-0 items-center gap-2 border-b px-3 py-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => void returnToChat()}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          <span>{localize('com_ui_filex_back_to_chat')}</span>
        </Button>
        <Files className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
        <h1 className="truncate text-base font-semibold">{localize('com_ui_filex_files')}</h1>
      </header>
      {content}
    </main>
  );
}
