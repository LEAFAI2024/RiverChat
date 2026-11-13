import { useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';
import { startFaceMotion } from './faceMotion';
import './assistant-face-motion.css';

export type AssistantFaceMood =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'playful'
  | 'focused'
  | 'sleepy';
export type AssistantFaceAccessory = 'none' | 'bow' | 'flower' | 'glasses' | 'cigarette';

type AssistantFaceIconProps = {
  className?: string;
  mood?: AssistantFaceMood;
  size?: number;
  animated?: boolean;
  accessory?: AssistantFaceAccessory;
};

function AssistantFaceExpression({ mood }: { mood: AssistantFaceMood }) {
  switch (mood) {
    case 'focused':
      return (
        <>
          <path
            d="M15 18.5h6m6 0h6"
            data-face-brows=""
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <g data-face-eyes="">
            <circle cx="18.2" cy="22" r="1.8" className="fill-text-primary" />
            <circle cx="29.8" cy="22" r="1.8" className="fill-text-primary" />
          </g>
          <path
            d="M19 30h10"
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </>
      );
    case 'sleepy':
      return (
        <>
          <path
            d="M15.5 20.5q2.7 2.5 5.4 0m6.2 0q2.7 2.5 5.4 0"
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M21 30q3 1.5 6 0"
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </>
      );
    case 'playful':
      return (
        <>
          <path
            d="M15.8 20.5c1.4-2.2 3.7-2.2 5.1 0"
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <g data-face-eyes="">
            <circle cx="31" cy="20.5" r="1.8" className="fill-text-primary" />
          </g>
          <path
            d="M17 28c2.2 5.2 11.8 6.8 15 0"
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </>
      );
    case 'happy':
      return (
        <>
          <g data-face-happy-eyes="">
            <path
              d="M15.8 21c1.4-2.3 3.7-2.3 5.1 0m5.2 0c1.4-2.3 3.7-2.3 5.1 0"
              fill="none"
              className="stroke-text-primary"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
          </g>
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
          <g data-face-eyes="">
            <circle cx="18.2" cy="21" r="1.8" className="fill-text-primary" />
            <circle cx="29.8" cy="21" r="1.8" className="fill-text-primary" />
          </g>
          <path
            d="M18 30c1.3-4.8 10.7-4.8 12 0"
            fill="none"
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
            data-face-brows=""
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <g data-face-eyes="">
            <circle cx="18.2" cy="22.5" r="1.8" className="fill-text-primary" />
            <circle cx="29.8" cy="22.5" r="1.8" className="fill-text-primary" />
          </g>
          <path
            d="M19 32h10"
            fill="none"
            className="stroke-text-primary"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </>
      );
    default:
      return (
        <>
          <g data-face-eyes="">
            <circle cx="18.2" cy="21" r="1.8" className="fill-text-primary" />
            <circle cx="29.8" cy="21" r="1.8" className="fill-text-primary" />
          </g>
          <path
            d="M18 29h12"
            fill="none"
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
  animated = false,
  accessory = 'none',
}: AssistantFaceIconProps) {
  const iconRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!animated || !iconRef.current) return;
    return startFaceMotion(iconRef.current);
  }, [animated]);
  const followPointer = (event: PointerEvent<SVGSVGElement>) => {
    if (!animated || event.pointerType !== 'mouse') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2));
    const y = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2));
    event.currentTarget.style.setProperty('--face-tilt', `${x * 3}deg`);
    event.currentTarget.style.setProperty('--face-look-x', `${x * 2.6}px`);
    event.currentTarget.style.setProperty('--face-look-y', `${y * 2}px`);
  };
  const resetPointer = (event: PointerEvent<SVGSVGElement>) => {
    event.currentTarget.style.removeProperty('--face-tilt');
    event.currentTarget.style.removeProperty('--face-look-x');
    event.currentTarget.style.removeProperty('--face-look-y');
  };
  return (
    <svg
      ref={iconRef}
      aria-hidden="true"
      focusable="false"
      data-mood={mood}
      data-animated={animated || undefined}
      onPointerMove={animated ? followPointer : undefined}
      onPointerLeave={animated ? resetPointer : undefined}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={className}
    >
      <rect x="1" y="1" width="46" height="46" rx="10" fill="var(--brand-leaf)" />
      <g data-face-head="">
        <path
          d="M24 6.5c-9.8 0-17.5 6.7-17.5 15.8 0 5.7 2.9 10.2 8 13l-1.2 5.5 8-4c.9.2 1.8.3 2.7.3 9.8 0 17.5-6.7 17.5-15.8S33.8 6.5 24 6.5Z"
          className="fill-surface-primary stroke-text-primary"
          strokeWidth="2.4"
          strokeLinejoin="round"
        />
        <g data-face-expression="">
          <AssistantFaceExpression mood={mood} />
        </g>
        {accessory === 'bow' && (
          <g
            className="fill-surface-primary stroke-text-primary"
            strokeWidth="1.5"
            strokeLinejoin="round"
          >
            <path d="M32 11l-3-3v6l3-2 3 2V8l-3 3Z" />
            <circle cx="32" cy="11" r="1.1" />
          </g>
        )}
        {accessory === 'flower' && (
          <g className="fill-surface-primary stroke-text-primary" strokeWidth="1.3">
            <circle cx="32" cy="7.5" r="2" />
            <circle cx="29.5" cy="9.5" r="2" />
            <circle cx="34.5" cy="9.5" r="2" />
            <circle cx="30.5" cy="12" r="2" />
            <circle cx="33.5" cy="12" r="2" />
            <circle cx="32" cy="10" r="1.2" className="fill-text-primary" />
          </g>
        )}
        {accessory === 'glasses' && (
          <g fill="none" className="stroke-text-primary" strokeWidth="1.2">
            <circle cx="18.2" cy="21" r="4.3" />
            <circle cx="29.8" cy="21" r="4.3" />
            <path d="M22.5 21h3" />
          </g>
        )}
        {accessory === 'cigarette' && (
          <g fill="none" className="stroke-text-primary" strokeWidth="1.3" strokeLinecap="round">
            <path d="M29 29l6 2.5m-.5-3.5q1-1 0-2" />
          </g>
        )}
      </g>
    </svg>
  );
}
