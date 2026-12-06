import { lazy, Suspense, useCallback, useState } from 'react';
import { Alert, Button } from '@librechat/client';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Files, MessageCircle } from 'lucide-react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import useChatReturn from '~/components/UnifiedSidebar/useChatReturn';
import { useAuthContext, useLocalize } from '~/hooks';
import useHasAccess from '~/hooks/Roles/useHasAccess';

const Workspace = lazy(() => import('./Workspace'));

type FilexHeaderAction = {
  count: number;
  disabled: boolean;
  titleKey?: TranslationKeys;
  onShare: () => void;
};

export default function FilexPage() {
  const localize = useLocalize();
  const [params] = useSearchParams();
  const conversationId = params.get('conversationId');
  const chatPath =
    conversationId && conversationId !== 'new'
      ? `/c/${encodeURIComponent(conversationId)}`
      : '/c/new';
  const returnToChat = useChatReturn(() => chatPath);
  const { roles, user, roleLoadFailed, roleLoadRequestId, retryRoles } = useAuthContext();
  const [headerAction, setHeaderAction] = useState<FilexHeaderAction | null>(null);
  const updateHeaderAction = useCallback((action: FilexHeaderAction | null) => {
    setHeaderAction(action);
  }, []);
  // Keep existing saved Files permissions effective during provider retirement.
  const canUse = useHasAccess({
    permissionType: PermissionTypes.FILEX_FILES,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.FILEX_FILES,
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
        <Workspace onShareActionChange={updateHeaderAction} />
      </Suspense>
    );
  return (
    <main className="flex h-full min-h-0 flex-col">
      <header className="border-border-light flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => void returnToChat()}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          <span>{localize('com_ui_filex_back_to_chat')}</span>
        </Button>
        <Files className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">
          {localize('com_ui_filex_files')}
        </h1>
        {headerAction && (
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
            <span className="text-text-secondary hidden text-sm sm:inline">
              {localize('com_ui_filex_selected_count', { count: headerAction.count })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={headerAction.disabled}
              title={headerAction.titleKey ? localize(headerAction.titleKey) : undefined}
              onClick={headerAction.onShare}
            >
              <MessageCircle className="size-4" aria-hidden="true" />
              <span className="max-sm:sr-only">{localize('com_ui_filex_share_with_ai')}</span>
            </Button>
          </div>
        )}
      </header>
      {content}
    </main>
  );
}
