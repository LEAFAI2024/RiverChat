import type { BrowserViewerIndicatorStatus } from './state';

export function getBrowserIndicatorDotClass(status: BrowserViewerIndicatorStatus): string {
  let colorClass = 'bg-status-info';
  if (status === 'connected' || status === 'working') colorClass = 'bg-status-success-strong';
  if (status === 'error' || status === 'ended') colorClass = 'bg-status-warning-strong';
  if (status === 'idle') colorClass = 'bg-text-secondary';

  const shouldPulse = status === 'loading' || status === 'connecting' || status === 'ending';

  return shouldPulse ? `${colorClass} motion-safe:animate-pulse` : colorClass;
}
