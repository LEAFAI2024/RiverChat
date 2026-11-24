import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';
import ChatRoute from './ChatRoute';

const Rooms = lazy(() => import('~/components/Social/Rooms'));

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

export default function MasterNewChatRoute() {
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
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

  if (selectedAgentId) {
    const masterAgentId = lifecycle?.context.data?.masterAgentId;
    if (masterAgentId && selectedAgentId === masterAgentId) {
      return <Navigate to="/assistant" replace />;
    }
    return <OpenSpecialAgent agentId={selectedAgentId} />;
  }

  return (
    <Suspense
      fallback={
        <div className="text-text-secondary flex flex-1 items-center justify-center" role="status">
          <Spinner className="size-5" />
        </div>
      }
    >
      <Rooms />
    </Suspense>
  );
}
