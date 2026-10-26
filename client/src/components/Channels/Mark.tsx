import { Mail, MessageCircle, Phone } from 'lucide-react';
import { cn } from '~/utils';

type Channel = 'whatsapp' | 'email';
type MarkProps = { className?: string };

/** Decorative channel identity; never implies approval, connection, or delivery. */
export function ChannelMark({ channel, className }: MarkProps & { channel: Channel }) {
  return (
    <span
      aria-hidden="true"
      data-channel={channel}
      className={cn(
        'relative inline-flex size-7 shrink-0 items-center justify-center rounded-full',
        channel === 'whatsapp'
          ? 'bg-status-success-strong text-text-on-status'
          : 'bg-status-info-subtle text-status-info',
        className,
      )}
    >
      {channel === 'whatsapp' ? (
        <>
          <MessageCircle className="absolute size-5" strokeWidth={1.75} />
          <Phone className="size-2.5" strokeWidth={2.5} />
        </>
      ) : (
        <Mail className="size-4" />
      )}
    </span>
  );
}

export function WhatsAppMark(props: MarkProps) {
  return <ChannelMark {...props} channel="whatsapp" />;
}

export function EmailMark(props: MarkProps) {
  return <ChannelMark {...props} channel="email" />;
}
