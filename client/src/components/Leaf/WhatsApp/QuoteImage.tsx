import { useEffect, useRef, useState } from 'react';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';

export default function QuoteImage({
  userId,
  accountId,
  chatId,
  messageId,
  filename,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  messageId: string;
  filename?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const media = useWhatsAppMedia(userId, accountId, chatId, messageId, {
    enabled: visible,
    automatic: true,
    filename,
  });
  const [resource, setResource] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!media.data?.type.startsWith('image/')) return;
    const blob = media.data;
    const url = URL.createObjectURL(blob);
    setResource({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [media.data]);
  const ready = media.active && media.data === resource?.blob ? resource : undefined;
  return (
    <span
      ref={host}
      className="bg-surface-primary rounded-theme-control size-12 shrink-0 overflow-hidden"
    >
      {ready && <img alt="" src={ready.url} className="size-full object-cover" />}
    </span>
  );
}
