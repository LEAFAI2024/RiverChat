import { useEffect, useRef, useState } from 'react';
import { dataService } from 'librechat-data-provider';
import type { TAgentsMap } from 'librechat-data-provider';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import { useAgentsMapContext } from '~/Providers/AgentsMapContext';

const OFFICE_ASSISTANT_CANDIDATE_NAME = 'graphic design assistant';

export function resolveStaffAgentId(agents: TAgentsMap | undefined): string | null {
  const matches = Object.entries(agents ?? {}).filter(
    ([agentId, agent]) =>
      agentId.length > 0 &&
      agent?.id === agentId &&
      typeof agent.name === 'string' &&
      agent.name.trim().toLowerCase() === OFFICE_ASSISTANT_CANDIDATE_NAME,
  );
  if (matches.length !== 1) return null;
  return matches[0]?.[0] ?? null;
}

/** Resolve the authenticated user's Graphic Design Assistant conversation for the FileX Group. */
export function useOfficeStaff(groupId: string, accountId: string, enabled: boolean) {
  const agentId = resolveStaffAgentId(useAgentsMapContext());
  const activation = useRef({ enabled, generation: 0 });
  if (activation.current.enabled !== enabled) {
    activation.current = { enabled, generation: activation.current.generation + 1 };
  }
  const key = JSON.stringify([accountId, groupId, agentId, activation.current.generation]);
  const [result, setResult] = useState<{
    key: string;
    conversationId: string;
    session: LeafSessionLifetime;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !accountId || !agentId || !/^[1-9]\d{0,15}$/.test(groupId)) return;
    let cancelled = false;
    let generation = 0;
    let inFlight = false;
    let rerun = false;
    const resolve = async () => {
      if (inFlight) {
        rerun = true;
        return;
      }
      inFlight = true;
      const current = ++generation;
      const session = captureLeafSession(accountId);
      const isCurrent = () => !cancelled && current === generation && isLeafSessionCurrent(session);
      setResult(null);
      try {
        if (!isCurrent()) return;
        const response = await dataService.resolveLeafSpecialConversation({
          agentId,
          room: { type: 'single', groupIds: [groupId] },
        });
        if (!isCurrent() || !('conversationId' in response)) return;
        if (response.conversationId.length > 0 && response.conversationId.length <= 256) {
          setResult({ key, conversationId: response.conversationId, session });
        }
      } catch {
        if (!cancelled && current === generation) setResult(null);
      } finally {
        inFlight = false;
        if (rerun && !cancelled) {
          rerun = false;
          void resolve();
        }
      }
    };
    const unsubscribe = subscribeLeafSession(resolve);
    resolve();
    return () => {
      cancelled = true;
      generation++;
      unsubscribe();
    };
  }, [accountId, agentId, enabled, groupId, key]);

  return enabled && agentId && result?.key === key && isLeafSessionCurrent(result.session)
    ? { agentId, conversationId: result.conversationId }
    : null;
}
