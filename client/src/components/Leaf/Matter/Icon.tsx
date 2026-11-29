import { createElement } from 'react';
import type { LucideProps } from 'lucide-react';

/** Shared Matter mark used by both the sidebar entry and Settings navigation. */
export default function MatterIcon(props: LucideProps) {
  return createElement(
    'svg',
    {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      ...props,
    },
    createElement('rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }),
    createElement('path', {
      d: 'M8 4V2m4 2V2m4 2V2M8 22v-2m4 2v-2m4 2v-2M4 8H2m2 4H2m2 4H2m20-8h-2m2 4h-2m2 4h-2',
    }),
    createElement('path', { d: 'm7.5 16 2.5-7 2.5 7m-4-2h3M16 11v5' }),
    createElement('circle', { cx: 16, cy: 8.5, r: 0.5, fill: 'currentColor', stroke: 'none' }),
  );
}
