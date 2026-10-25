import { MessageCircle, Phone } from 'lucide-react';

/** Channel identity only. Approval and delivery state must remain explicit text. */
export default function WhatsAppMark() {
  return (
    <span
      aria-hidden="true"
      className="bg-status-success-strong text-text-on-status relative inline-flex size-7 shrink-0 items-center justify-center rounded-full"
    >
      <MessageCircle className="absolute size-5" strokeWidth={1.75} />
      <Phone className="size-2.5" strokeWidth={2.5} />
    </span>
  );
}
