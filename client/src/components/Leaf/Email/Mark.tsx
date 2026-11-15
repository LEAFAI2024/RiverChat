import { cn } from '~/utils';

/** The shared email action icon shown beside draft and sent-email links. */
export default function EmailMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('relative inline-flex size-8 shrink-0 overflow-hidden rounded-full', className)}
    >
      <img
        src="/assets/email-approval-icon.png"
        alt=""
        className="absolute max-w-none"
        style={{ width: '154.8%', height: '129%', left: '-31.5%', top: '-17.5%' }}
      />
    </span>
  );
}
