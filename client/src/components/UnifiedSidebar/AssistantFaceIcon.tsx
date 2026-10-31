export type AssistantFaceMood = 'neutral' | 'happy' | 'sad' | 'angry' | 'playful';

type AssistantFaceIconProps = {
  className?: string;
  mood?: AssistantFaceMood;
  size?: number;
};

function AssistantFaceExpression({ mood }: { mood: AssistantFaceMood }) {
  switch (mood) {
    case 'playful':
      return (
        <>
          <path
            d="M15.8 20.5c1.4-2.2 3.7-2.2 5.1 0"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <circle cx="31" cy="20.5" r="1.8" className="fill-text-primary" />
          <path
            d="M17 28c2.2 5.2 11.8 6.8 15 0"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </>
      );
    case 'happy':
      return (
        <>
          <path
            d="M15.8 21c1.4-2.3 3.7-2.3 5.1 0m5.2 0c1.4-2.3 3.7-2.3 5.1 0"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <path
            d="M17 27.5h14c-.7 4.7-3.4 7.2-7 7.2s-6.3-2.5-7-7.2Z"
            className="fill-surface-primary stroke-text-primary"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        </>
      );
    case 'sad':
      return (
        <>
          <circle cx="18.2" cy="21" r="1.8" className="fill-text-primary" />
          <circle cx="29.8" cy="21" r="1.8" className="fill-text-primary" />
          <path
            d="M18 30c1.3-4.8 10.7-4.8 12 0"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </>
      );
    case 'angry':
      return (
        <>
          <path
            d="m15.8 18.2 5 1.8m11.4-1.8-5 1.8"
            className="stroke-text-primary"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <circle cx="18.2" cy="22.5" r="1.8" className="fill-text-primary" />
          <circle cx="29.8" cy="22.5" r="1.8" className="fill-text-primary" />
          <path
            d="M19 32h10"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </>
      );
    default:
      return (
        <>
          <circle cx="18.2" cy="21" r="1.8" className="fill-text-primary" />
          <circle cx="29.8" cy="21" r="1.8" className="fill-text-primary" />
          <path
            d="M18 29h12"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </>
      );
  }
}

/** Small, theme-aware assistant mark; expression paths can change without changing the entry. */
export default function AssistantFaceIcon({
  className,
  mood = 'neutral',
  size = 20,
}: AssistantFaceIconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-mood={mood}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={className}
    >
      <rect x="1" y="1" width="46" height="46" rx="10" fill="var(--brand-leaf)" />
      <path
        d="M24 6.5c-9.8 0-17.5 6.7-17.5 15.8 0 5.7 2.9 10.2 8 13l-1.2 5.5 8-4c.9.2 1.8.3 2.7.3 9.8 0 17.5-6.7 17.5-15.8S33.8 6.5 24 6.5Z"
        className="fill-surface-primary stroke-text-primary"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <AssistantFaceExpression mood={mood} />
    </svg>
  );
}
