import { useEffect, useRef, useState } from 'react';
import { dataService, resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import { bootstrapMasterConversation } from '~/data-provider/Leaf/masterBootstrap';
import { useGetStartupConfig } from '~/data-provider';

/** Resolve or create the source Group's Master before enabling the document assistant. */
export function useOfficeMaster(groupId: string, accountId: string, enabled: boolean) {
  const { data: startupConfig } = useGetStartupConfig();
  const activation = useRef({ enabled, generation: 0 });
  if (activation.current.enabled !== enabled) {
    activation.current = { enabled, generation: activation.current.generation + 1 };
  }
  const key = JSON.stringify([accountId, groupId, activation.current.generation]);
  const [result, setResult] = useState<{
    key: string;
    conversationId: string;
    session: LeafSessionLifetime;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !accountId || !/^[1-9]\d{0,15}$/.test(groupId)) return;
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
      const isCurrent = () =>
        !cancelled && current === generation && isLeafSessionCurrent(session);
      setResult(null);
      try {
        if (!isCurrent()) return;
        const room = { type: 'single' as const, groupIds: [groupId] };
        const response = await dataService.resolveLeafMasterConversation(room);
        if (!isCurrent()) return;
        let conversationId = response?.conversationId;
        if (!conversationId) {
          const specs = startupConfig?.modelSpecs;
          const spec = specs?.enforce && specs.list?.length === 1 ? specs.list[0] : undefined;
          const model = spec?.preset.model;
          if (
            !spec ||
            resolveModelSpecEndpoint(spec) !== 'openAI' ||
            typeof model !== 'string' ||
            !model
          )
            return;
          const created = await bootstrapMasterConversation(room, model);
          if (!isCurrent()) return;
          const claimed = await dataService.claimLeafMasterConversation(
            room,
            created.conversationId!,
          );
          if (!isCurrent()) return;
          conversationId = claimed.conversationId;
        }
        if (
          typeof conversationId === 'string' &&
          conversationId.length > 0 &&
          conversationId.length <= 256
        ) {
          setResult({ key, conversationId, session });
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
  }, [accountId, enabled, groupId, key, startupConfig]);

  return enabled && result?.key === key && isLeafSessionCurrent(result.session)
    ? result.conversationId
    : null;
}
