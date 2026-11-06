import { useEffect, useRef } from 'react';
import { isAxiosError } from 'axios';
import type { RefObject } from 'react';
import type {
  WhatsAppMessage,
  WhatsAppReadPosition,
} from '../../../../../packages/data-provider/src/whatsapp';
import {
  compareReadPositions,
  useWhatsAppPreferences,
} from '~/data-provider/Leaf/whatsappPreferences';

export default function ReadPosition({
  userId,
  accountId,
  chatId,
  viewport,
  messages,
  archivedMessageIds,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  viewport: RefObject<HTMLDivElement>;
  messages: ReadonlyMap<string, WhatsAppMessage>;
  archivedMessageIds: ReadonlySet<string>;
}) {
  const { markReadAsync } = useWhatsAppPreferences(userId, accountId, chatId);
  const acknowledged = useRef<WhatsAppReadPosition>();
  const inFlight = useRef(false);
  const pending = useRef<WhatsAppReadPosition>();
  const latest = useRef(messages);
  latest.current = messages;
  const latestArchivedMessageIds = useRef(archivedMessageIds);
  latestArchivedMessageIds.current = archivedMessageIds;
  const scanRef = useRef<() => void>();
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let active = true;
    let failed = false;
    let retried = false;
    let retryTimer: number | undefined;
    let frame: number | undefined;
    const visiblePosition = () => {
      if (!active || document.visibilityState !== 'visible' || element.clientHeight <= 0) return;
      const bounds = element.getBoundingClientRect();
      let viewed: WhatsAppReadPosition | undefined;
      for (const row of element.querySelectorAll<HTMLElement>('[data-message-id]')) {
        const box = row.getBoundingClientRect();
        if (box.height <= 0 || box.bottom > bounds.bottom || box.bottom <= bounds.top) continue;
        // An album's final source is read only when the rendered row's bottom is visible.
        const source = latest.current.get(row.dataset.messageLastId ?? row.dataset.messageId ?? '');
        if (!source || source.chatId !== chatId || !latestArchivedMessageIds.current.has(source.id))
          continue;
        const position = { messageId: source.id, timestamp: source.timestamp };
        if (!viewed || compareReadPositions(position, viewed) > 0) viewed = position;
      }
      return viewed;
    };
    const persist = async () => {
      if (inFlight.current || failed || !pending.current || !active) return;
      // A queued scan is not current viewing evidence after a request settles.
      const position = visiblePosition();
      pending.current = undefined;
      if (!position) return;
      if (acknowledged.current && compareReadPositions(position, acknowledged.current) <= 0) return;
      inFlight.current = true;
      try {
        const result = await markReadAsync(position);
        if (!active) return;
        if (!result.readPosition || compareReadPositions(result.readPosition, position) < 0)
          throw new Error('WHATSAPP_READ_POSITION_INVALID');
        acknowledged.current = result.readPosition;
        retried = false;
      } catch (cause) {
        if (!active) return;
        failed = true;
        if (!retried && isAxiosError(cause) && (!cause.response || cause.response.status >= 500)) {
          retried = true;
          retryTimer = window.setTimeout(() => {
            failed = false;
            schedule();
          }, 1000);
        }
      } finally {
        inFlight.current = false;
        if (active && !failed && pending.current) void persist();
      }
    };
    const scan = () => {
      const viewed = visiblePosition();
      if (
        !viewed ||
        (acknowledged.current && compareReadPositions(viewed, acknowledged.current) <= 0)
      )
        return;
      if (!pending.current || compareReadPositions(viewed, pending.current) > 0)
        pending.current = viewed;
      void persist();
    };
    const schedule = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(scan);
    };
    scanRef.current = schedule;
    element.addEventListener('scroll', schedule);
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('focus', schedule);
    schedule();
    return () => {
      active = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.clearTimeout(retryTimer);
      element.removeEventListener('scroll', schedule);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('focus', schedule);
      scanRef.current = undefined;
    };
  }, [viewport, chatId, markReadAsync]);
  useEffect(() => {
    scanRef.current?.();
  }, [messages, archivedMessageIds]);
  return null;
}
