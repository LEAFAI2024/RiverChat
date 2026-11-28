import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';
import ChatRoute from './ChatRoute';

function OpenSpecialAgent({ agentId }: { agentId: string }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const openSpecialAgent = useSpecialAgent();
  const openRef = useRef(openSpecialAgent);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  openRef.current = openSpecialAgent;

  useEffect(() => {
    let active = true;
    setFailed(false);
    void openRef.current(agentId).then(
      (opened) => {
        if (active && !opened) setFailed(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [agentId, attempt]);

  if (failed) {
    return (
      <main className="text-text-primary flex flex-1 flex-col items-center justify-center gap-3 p-4">
        <p role="alert">{localize('com_social_special_agent_open_error')}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            {localize('com_ui_leaf_retry')}
          </Button>
          <Button variant="outline" onClick={() => navigate('/social/rooms')}>
            {localize('com_social_rooms_back')}
          </Button>
        </div>
      </main>
    );
  }

  return (
    <div
      className="text-text-secondary flex flex-1 items-center justify-center gap-2"
      role="status"
    >
      <Spinner className="size-5" />
      {localize('com_social_special_agent_opening')}
    </div>
  );
}

function MasterIdentityUnavailable({
  refetch,
  isFetching,
}: {
  refetch?: () => unknown;
  isFetching?: boolean;
}) {
  const localize = useLocalize();

  return (
    <main className="text-text-primary flex flex-1 flex-col items-center justify-center gap-3 p-4">
      <p role="alert">{localize('com_ui_leaf_master_identity_unverified')}</p>
      <Button
        variant="outline"
        disabled={!refetch || isFetching}
        onClick={() => void refetch?.()}
      >
        {localize('com_ui_leaf_retry')}
      </Button>
    </main>
  );
}

export default function MasterNewChatRoute() {
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  const localize = useLocalize();
  const location = useLocation();
  const { conversationId = '' } = useParams();

  if (conversationId !== Constants.NEW_CONVO) return <ChatRoute />;
  if (user?.provider !== 'leaf') return <ChatRoute />;

  const params = new URLSearchParams(location.search);
  const selectedEndpoint = params.get('endpoint');
  const requestedAgentId = params.get('agent_id')?.trim();
  const selectedAgentId =
    selectedEndpoint === EModelEndpoint.agents || selectedEndpoint == null
      ? requestedAgentId
      : undefined;
  const context = lifecycle?.context;
  const viewContext = context?.data;
  const serverContext = viewContext?.source === 'server' ? viewContext : undefined;
  const hasAuthoritativeMasterIdentity = !!serverContext;
  const masterAgentId =
    typeof serverContext?.masterAgentId === 'string'
      ? serverContext.masterAgentId.trim()
      : '';

  if (selectedAgentId) {
    if (hasAuthoritativeMasterIdentity && masterAgentId && selectedAgentId === masterAgentId) {
      return <Navigate to="/assistant" replace />;
    }
    return <OpenSpecialAgent agentId={selectedAgentId} />;
  }

  if (selectedEndpoint && selectedEndpoint !== EModelEndpoint.agents) return <ChatRoute />;

  if (!hasAuthoritativeMasterIdentity) {
    return <MasterIdentityUnavailable refetch={context?.refetch} isFetching={context?.isFetching} />;
  }

  if (!masterAgentId) {
    return (
      <main className="text-text-primary flex flex-1 items-center justify-center p-4">
        <p role="alert">{localize('com_ui_leaf_master_not_configured')}</p>
      </main>
    );
  }

  return <ChatRoute defaultAgentId={masterAgentId} />;
}
