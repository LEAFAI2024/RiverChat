import { useEffect, useRef } from 'react';
import { atom, useAtom } from 'jotai';
import { useToastContext } from '@librechat/client';
import { dataService } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  cancelSpecialAgentOpening,
  isAssistantOpeningCurrent,
} from '~/data-provider/Leaf/useSpecialAgent';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import useMasterConversation from '~/data-provider/Leaf/useMasterConversation';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { getLeafRequestRoom } from '~/data-provider/Leaf/requestRoom';
import { useLeafConversationRoom } from '~/data-provider/Leaf/hooks';
import { getNewConversationDraftToken } from '~/utils';
import { useAuthContext } from '~/hooks/AuthContext';
import { getResponseStatus } from '~/utils/errors';
import { NotificationSeverity } from '~/common';
import { useLocalize } from '~/hooks';

const recentChats = atom<{ owner?: string; routes: Record<string, string> }>({ routes: {} });

/** Tab-local navigation intent; never a grant of access or a new-chat action. */
export default function useChatReturn(nativeReturn: () => void) {
  const { user, isAuthenticated } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const onMasterReturned = useRef<(() => void) | null>(null);
  const failed = () => {
    onMasterReturned.current = null;
    showToast({
      message: localize('com_ui_leaf_master_open_failed'),
      severity: NotificationSeverity.ERROR,
      showIcon: true,
    });
  };
  const master = useMasterConversation(() => {
    const callback = onMasterReturned.current;
    onMasterReturned.current = null;
    callback?.();
  }, failed);
  const [recent, setRecent] = useAtom(recentChats);
  const session = user ? captureLeafSession(user.id) : undefined;
  const owner =
    isAuthenticated && user?.provider === 'leaf' && session
      ? `${user.id}:${session.generation}`
      : undefined;
  // Read the already-loaded, verified selection; no extra startup request.
  const room = lifecycle && getLeafRequestRoom(client, user);
  const scope = owner && room ? JSON.stringify([room.type, [...room.groupIds].sort()]) : undefined;
  const routeId = /^\/c\/([^/]+)\/?$/.exec(location.pathname)?.[1];
  const binding = useLeafConversationRoom(user?.id ?? '', routeId, !!owner && !!scope);
  const bound = binding.data;
  const boundScope =
    bound?.state === 'READY' ? JSON.stringify([bound.type, [...bound.groupIds].sort()]) : undefined;
  const previousOwner = useRef(owner);
  const latestLocation = useRef(location);
  const opening = useRef(0);
  useEffect(() => {
    latestLocation.current = location;
  }, [location]);

  useEffect(() => {
    if (recent.owner !== owner) setRecent({ owner, routes: {} });
    if (previousOwner.current !== owner) {
      previousOwner.current = owner;
      opening.current++;
    }
    const id = /^\/c\/([^/]+)\/?$/.exec(location.pathname)?.[1];
    if (!owner || !scope || !id || id === 'new' || boundScope !== scope) return;
    const route = `${location.pathname}${location.search}${location.hash}`;
    setRecent((value) =>
      value.owner === owner && value.routes[scope] === route
        ? value
        : { owner, routes: { ...(value.owner === owner ? value.routes : {}), [scope]: route } },
    );
  }, [
    owner,
    scope,
    boundScope,
    location.pathname,
    location.search,
    location.hash,
    recent.owner,
    setRecent,
  ]);
  useEffect(
    () => () => {
      opening.current++;
    },
    [],
  );

  return async (onReturned?: () => void) => {
    const attempt = ++opening.current;
    onMasterReturned.current = null;
    if (user?.provider !== 'leaf') {
      nativeReturn();
      onReturned?.();
      return;
    }
    if (!owner || !scope || !session || !isLeafSessionCurrent(session)) return failed();
    const saved = recent.owner === owner ? recent.routes[scope] : undefined;
    const openMaster = async () => {
      onMasterReturned.current = () => {
        if (attempt === opening.current && isLeafSessionCurrent(session)) onReturned?.();
      };
      try {
        await master.open();
      } finally {
        if (attempt === opening.current) onMasterReturned.current = null;
      }
    };
    if (!saved) return openMaster();
    const id = /^\/c\/([^/?#]+)/.exec(saved)?.[1];
    if (!id) return openMaster();
    const intent = cancelSpecialAgentOpening();
    const from = window.location.href;
    const draft = getNewConversationDraftToken(0);
    try {
      // Revalidate the remembered record rather than trusting a cached route.
      const conversation = await dataService.getConversationById(id);
      const current = getLeafRequestRoom(client, user);
      if (
        attempt !== opening.current ||
        !isAssistantOpeningCurrent(intent) ||
        getNewConversationDraftToken(0) !== draft ||
        latestLocation.current !== location ||
        window.location.href !== from ||
        !isLeafSessionCurrent(session)
      )
        return;
      if (!current || JSON.stringify([current.type, [...current.groupIds].sort()]) !== scope)
        return;
      if (conversation?.conversationId !== id) throw new Error('CHAT_RETURN_UNAVAILABLE');
      onReturned?.();
      navigate(saved);
    } catch (error) {
      if (
        attempt !== opening.current ||
        !isAssistantOpeningCurrent(intent) ||
        getNewConversationDraftToken(0) !== draft ||
        latestLocation.current !== location ||
        window.location.href !== from ||
        !isLeafSessionCurrent(session)
      )
        return;
      const current = getLeafRequestRoom(client, user);
      if (!current || JSON.stringify([current.type, [...current.groupIds].sort()]) !== scope)
        return;
      if (![403, 404].includes(getResponseStatus(error) ?? 0)) return failed();
      // A removed/revoked chat cannot become a blank New Chat. Resolve Master afresh.
      setRecent((value) => ({
        ...value,
        routes: Object.fromEntries(Object.entries(value.routes).filter(([key]) => key !== scope)),
      }));
      await openMaster();
    }
  };
}
