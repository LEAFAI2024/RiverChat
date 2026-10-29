import { useEffect, useState } from 'react';
import { Button } from '@librechat/client';
import { LeafComposerStatus } from '~/data-provider/Leaf/composer-provider';
import { RefreshFailure } from '~/data-provider/Leaf/lifecycle';
import { useLeafLifecycle } from '~/data-provider/Leaf';
import RcAccountSelection from './RcAccountSelection';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

const accessFailureLabels = {
  ACCESS_NO_GROUP_ACCESS: 'com_ui_leaf_access_no_group',
  ACCESS_IDENTITY_MISMATCH: 'com_ui_leaf_access_identity_mismatch',
  AMBIGUOUS_ACCESS_RESPONSE: 'com_ui_leaf_access_ambiguous',
  ACCESS_TRANSPORT_FAILED: 'com_ui_leaf_access_transport',
} as const;

function useBrowserOnlineStatus() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    update();
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

export default function LeafAccessStatus() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { refresh } = useLeafLifecycle(user?.id ?? '');
  const online = useBrowserOnlineStatus();
  const failedGroups =
    refresh.error instanceof RefreshFailure
      ? refresh.error.result.groups.filter((group) => !group.success)
      : [];

  return (
    <div className="text-text-primary flex flex-col gap-3 text-sm">
      <RcAccountSelection />
      <p className="text-text-secondary">{localize('com_ui_leaf_settings_description')}</p>
      {failedGroups.length > 0 && (
        <div role="alert" className="flex flex-col gap-2">
          <p>
            {localize('com_ui_leaf_groups_sync_failed', {
              total: String(failedGroups.length),
            })}
          </p>
          <ul className="text-text-secondary list-disc space-y-1 pl-5">
            {failedGroups.map((group) => (
              <li key={group.groupId}>
                {localize('com_ui_leaf_group_id', { id: group.groupId })}:{' '}
                {localize(
                  accessFailureLabels[
                    (group.errorCode ?? '') as keyof typeof accessFailureLabels
                  ] ?? 'com_ui_leaf_access_other',
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {refresh.error && failedGroups.length === 0 && (
        <p role="alert">{localize('com_ui_leaf_operation_failed')}</p>
      )}
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={!online || refresh.isRefreshing}
          onClick={() =>
            void refresh.refresh('manual').catch(() => {
              /* The lifecycle state exposes the failure here. */
            })
          }
        >
          {localize(refresh.isRefreshing ? 'com_ui_leaf_refreshing' : 'com_ui_leaf_refresh')}
        </Button>
      </div>
      <LeafComposerStatus />
    </div>
  );
}
