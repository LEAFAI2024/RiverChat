import { isAxiosError } from 'axios';
import { Button } from '@librechat/client';
import { Link, useNavigate } from 'react-router-dom';
import { useWorkspaceMaster } from '~/data-provider/Workspace/hooks';
import useLocalize from '~/hooks/useLocalize';

export function MasterFailure({ error, onNavigate }: { error: unknown; onNavigate?: () => void }) {
  const localize = useLocalize();
  const requiresAgent =
    isAxiosError<{ code?: string }>(error) &&
    error.response?.data?.code === 'MASTER_AGENT_REQUIRED';
  return (
    <>
      <p>
        {localize(
          requiresAgent ? 'com_ui_workspace_agent_required' : 'com_ui_workspace_master_error',
        )}
      </p>
      {requiresAgent && (
        <Link className="text-link underline" to="/workspace#master-setup" onClick={onNavigate}>
          {localize('com_ui_workspace_setup')}
        </Link>
      )}
    </>
  );
}

export function MasterError({
  retry,
  pending,
  error,
  onNavigate,
}: {
  retry: () => void;
  pending: boolean;
  error: unknown;
  onNavigate: () => void;
}) {
  const localize = useLocalize();
  return (
    <div role="alert" className="text-text-primary space-y-2 p-2 text-sm">
      <MasterFailure error={error} onNavigate={onNavigate} />
      <Button variant="outline" disabled={pending} onClick={retry}>
        {localize('com_ui_workspace_retry')}
      </Button>
    </div>
  );
}

export function useOpenMaster(onNavigate: () => void) {
  const navigate = useNavigate();
  const master = useWorkspaceMaster();
  const open = () => {
    if (master.isLoading) return;
    master.mutate(undefined, {
      onSuccess: ({ conversation }) => {
        navigate(`/c/${encodeURIComponent(conversation.conversationId)}`);
        onNavigate();
      },
    });
  };
  return { open, pending: master.isLoading, failed: master.isError, error: master.error };
}
