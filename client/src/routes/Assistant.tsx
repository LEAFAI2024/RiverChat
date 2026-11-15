import { useEffect, useRef } from 'react';
import { Button } from '@librechat/client';
import { Navigate, useLocation } from 'react-router-dom';
import useMasterConversation from '~/data-provider/Leaf/useMasterConversation';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { getDefaultChatDestination } from '~/utils/redirect';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';

const noop = () => {};

export default function Assistant() {
  const lifecycle = useOptionalLeafLifecycle();
  const location = useLocation();
  const localize = useLocalize();
  const startup = useGetStartupConfig();
  const { open, opening, openError } = useMasterConversation(
    noop,
    undefined,
    { replace: true },
    { allowBootstrap: location.state?.existingMasterOnly !== true },
  );
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const room = lifecycle?.context.data?.room;
  const scope = room?.state === 'READY' ? JSON.stringify([room.type, room.groupIds]) : undefined;
  const ready = !!scope && !!startup.data;
  useEffect(() => {
    if (!ready) return;
    // Delay until the mount settles so Strict Mode cannot start and cancel the first request.
    let active = true;
    queueMicrotask(() => {
      if (active) void openRef.current();
    });
    return () => {
      active = false;
    };
  }, [ready, scope]);

  if (!lifecycle) return <Navigate to={getDefaultChatDestination()} replace />;

  if (startup.isError || openError) {
    return (
      <div role="alert" className="text-text-primary space-y-2 p-4">
        <p>{localize('com_ui_leaf_master_open_failed')}</p>
        <Button
          variant="outline"
          disabled={opening || startup.isFetching}
          onClick={() => void (startup.isError ? startup.refetch() : open())}
        >
          {localize('com_ui_leaf_retry')}
        </Button>
      </div>
    );
  }

  return (
    <p role="status" className="text-text-secondary p-4">
      {localize(!scope ? 'com_ui_leaf_choose_group' : 'com_ui_loading')}
    </p>
  );
}
