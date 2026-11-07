import { useState } from 'react';
import { Button } from '@librechat/client';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import useLocalize from '~/hooks/useLocalize';

export default function Builder({ enabled }: { enabled: boolean }) {
  const localize = useLocalize();
  const { setSidebarOpen } = useSidebarToggle();
  const [failed, setFailed] = useState(false);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.CREATE,
  });
  if (!enabled || !canUse || !canCreate) {
    return <p>{localize('com_ui_workspace_builder_access')}</p>;
  }
  return (
    <>
      <Button
        variant="link"
        onClick={() => {
          setFailed(false);
          // Reuse the sidebar's public panel shortcut target, including its mobile host.
          setSidebarOpen(true, () => {
            const target = document.querySelector<HTMLButtonElement>(
              '[data-testid="nav-panel-agents"]',
            );
            if (!target || target.disabled) {
              setFailed(true);
              return;
            }
            if (target.getAttribute('aria-pressed') !== 'true') target.click();
          });
        }}
      >
        {localize('com_ui_workspace_builder')}
      </Button>
      {failed && <p role="alert">{localize('com_ui_workspace_builder_access')}</p>}
    </>
  );
}
