import { Button } from '@librechat/client';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useLocalize } from '~/hooks';
import ChatRoute from './ChatRoute';

const preservedParams = ['prompt', 'q', 'submit', 'projectId'] as const;
const preservedParamSet = new Set<string>(preservedParams);

export default function MasterNewChatRoute() {
  const lifecycle = useOptionalLeafLifecycle();
  const location = useLocation();
  const { conversationId = '' } = useParams();
  const localize = useLocalize();
  const params = new URLSearchParams(location.search);

  if (conversationId !== Constants.NEW_CONVO) return <ChatRoute />;
  if (params.get('endpoint') === EModelEndpoint.agents && params.get('agent_id')?.trim()) {
    return <ChatRoute />;
  }
  if (!lifecycle) return <ChatRoute />;

  const masterAgentId = lifecycle.context.data?.masterAgentId;
  if (!masterAgentId) {
    return (
      <div
        className="text-text-primary flex flex-1 flex-col items-center justify-center gap-3 p-4"
        role="alert"
      >
        <p>{localize('com_ui_workspace_master_error')}</p>
        <Button variant="outline" onClick={() => void lifecycle.context.refetch()}>
          {localize('com_ui_leaf_retry')}
        </Button>
      </div>
    );
  }

  const hasExistingSelection = Array.from(params.keys()).some((key) => !preservedParamSet.has(key));
  if (!hasExistingSelection) return <ChatRoute defaultAgentId={masterAgentId} />;

  const masterParams = new URLSearchParams();
  for (const key of preservedParams) {
    for (const value of params.getAll(key)) {
      masterParams.append(key, value);
    }
  }
  masterParams.set('endpoint', EModelEndpoint.agents);
  masterParams.set('agent_id', masterAgentId);

  return (
    <Navigate
      to={{
        pathname: location.pathname,
        search: `?${masterParams.toString()}`,
        hash: location.hash,
      }}
      replace
    />
  );
}
