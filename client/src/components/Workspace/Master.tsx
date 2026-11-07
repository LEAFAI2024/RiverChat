import { isAxiosError } from 'axios';
import { Link } from 'react-router-dom';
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
