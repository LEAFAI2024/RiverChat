import { UserRound } from 'lucide-react';

export default function ContactAvatar({
  src,
  size = 'sm',
}: {
  src?: string;
  size?: 'sm' | 'lg';
}) {
  const dimensions = size === 'lg' ? 'size-12' : 'size-10';
  return (
    <span
      aria-hidden="true"
      className={`bg-surface-secondary border-border-light text-text-secondary inline-flex ${dimensions} shrink-0 items-center justify-center overflow-hidden rounded-full border`}
    >
      {src ? (
        <img src={src} alt="" className="size-full object-cover" loading="lazy" decoding="async" />
      ) : (
        <UserRound className={size === 'lg' ? 'size-6' : 'size-5'} />
      )}
    </span>
  );
}
