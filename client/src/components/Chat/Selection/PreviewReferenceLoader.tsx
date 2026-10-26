import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ContentTypes,
  QueryKeys,
  dataService,
  getToolCallPreviewRevision,
  hasToolCallPreview,
} from 'librechat-data-provider';
import type { FullToolCall, TMessage, ToolCallPartResponse } from 'librechat-data-provider';
import type { RefObject } from 'react';
import type { WorkReference, WorkReferenceEvidence } from './work';
import { mergeWorkReferences, referencesFromTool } from './work';
import { useWorkSelection } from './context';

const referenceTools = new Set([
  'leaf_query_local_work_sql',
  'leaf_search_captured_tasks',
  'leaf_get_captured_task',
  'leaf_get_captured_work_order_references',
  'leaf_get_captured_work_order',
]);

let activePartRequests = 0;
const pendingPartRequests: Array<() => void> = [];

function drainPendingPartRequests() {
  while (activePartRequests < 2 && pendingPartRequests.length > 0) {
    const start = pendingPartRequests.shift();
    start?.();
  }
}

function withLimitedPartRequest<T>(
  operation: () => Promise<T>,
  shouldContinue: () => boolean,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      if (!shouldContinue()) {
        reject(new Error('Work reference hydration paused'));
        return;
      }
      activePartRequests++;
      operation()
        .then(resolve, reject)
        .finally(() => {
          activePartRequests--;
          drainPendingPartRequests();
        });
    };
    if (activePartRequests < 2) start();
    else pendingPartRequests.push(start);
  });
}

export type PreviewReferencePart = {
  conversationId: string;
  messageId: string;
  partIndex: number;
  toolCallId: string;
  stepId?: string;
  agentId?: string;
  revision: string;
};

export async function hydrateWorkReferences(
  parts: PreviewReferencePart[],
  fetchPart: (part: PreviewReferencePart) => Promise<ToolCallPartResponse>,
  shouldContinue: () => boolean,
): Promise<WorkReferenceEvidence> {
  const hydrated: WorkReference[][] = [];
  for (let index = 0; index < parts.length; index += 2) {
    if (!shouldContinue()) throw new Error('Work reference hydration paused');
    const results = await Promise.all(
      parts.slice(index, index + 2).map(async (part) => {
        const result = await withLimitedPartRequest(() => fetchPart(part), shouldContinue);
        const call = result.tool_call;
        if (!referenceTools.has(call.name ?? '') || typeof call.output !== 'string') return [];
        return referencesFromTool(call.name ?? '', call.output).filter(
          (reference): reference is WorkReference =>
            reference.kind === 'task' ||
            reference.kind === 'subtask' ||
            reference.kind === 'work_order',
        );
      }),
    );
    if (!shouldContinue()) throw new Error('Work reference hydration paused');
    hydrated.push(...results);
  }
  return mergeWorkReferences(...hydrated.map((references) => ({ references, conflicts: [] })));
}

/** Hydrate visible assistant rows; only validated references enter the query cache. */
export default function PreviewReferenceLoader({
  message,
  targetRef,
}: {
  message: TMessage;
  targetRef?: RefObject<HTMLElement>;
}) {
  const sentinelRef = useRef<HTMLSpanElement>(null);
  const [visibleKey, setVisibleKey] = useState<string | null>(null);
  const selection = useWorkSelection();
  const messageKey = `${message.conversationId ?? ''}:${message.messageId ?? ''}`;
  const visibleRef = useRef(false);
  const currentMessageKey = useRef(messageKey);
  currentMessageKey.current = messageKey;

  const parts = useMemo(() => {
    if (
      message.isCreatedByUser !== false ||
      message.isUserSubmitted === true ||
      !message.conversationId ||
      !message.messageId
    )
      return [];
    return (message.content ?? []).flatMap((part, partIndex) => {
      if (part?.type !== ContentTypes.TOOL_CALL) return [];
      const call = part.tool_call as FullToolCall;
      if (
        !referenceTools.has(call.name ?? '') ||
        call.workReferenceOutput !== undefined ||
        !hasToolCallPreview(call) ||
        call.outputTruncated !== true ||
        typeof call.id !== 'string' ||
        !call.id
      )
        return [];
      return [
        {
          conversationId: message.conversationId as string,
          messageId: message.messageId as string,
          partIndex,
          toolCallId: call.id,
          ...(typeof call.stepId === 'string' ? { stepId: call.stepId } : {}),
          ...(typeof part.agentId === 'string' ? { agentId: part.agentId } : {}),
          revision: getToolCallPreviewRevision(call),
        },
      ];
    });
  }, [message]);

  useEffect(() => {
    const target = targetRef?.current ?? sentinelRef.current;
    if (!target) return;
    if (typeof IntersectionObserver === 'undefined') {
      visibleRef.current = true;
      setVisibleKey(messageKey);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        const isVisible = entry?.isIntersecting === true;
        visibleRef.current = isVisible;
        setVisibleKey(isVisible ? messageKey : null);
      },
      { rootMargin: '0px' },
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
      visibleRef.current = false;
      setVisibleKey((current) => (current === messageKey ? null : current));
    };
  }, [messageKey, targetRef]);

  const queryKey = [
    QueryKeys.toolCallPart,
    message.conversationId,
    message.messageId,
    'inline-work-reference-evidence-v1',
    ...parts.map((part) =>
      [part.toolCallId, part.stepId ?? '', part.agentId ?? '', part.revision].join('\u0000'),
    ),
  ];
  const query = useQuery({
    queryKey,
    enabled: visibleKey === messageKey && parts.length > 0,
    queryFn: () =>
      hydrateWorkReferences(
        parts,
        (part) => {
          const { revision: _revision, ...params } = part;
          return dataService.getToolCallPart(params);
        },
        () => visibleRef.current && currentMessageKey.current === messageKey,
      ),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  });

  const serializedReferences = JSON.stringify(query.data ?? { references: [], conflicts: [] });
  useEffect(() => {
    if (!selection || visibleKey !== messageKey || !query.isSuccess || !parts.length) return;
    selection.registerPreviewReferences(
      messageKey,
      JSON.parse(serializedReferences) as WorkReferenceEvidence,
    );
  }, [messageKey, parts.length, query.isSuccess, selection, serializedReferences, visibleKey]);

  return <span ref={sentinelRef} aria-hidden="true" className="block h-px w-full" />;
}
