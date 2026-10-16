import { EXPANDED_MIN } from './constants';

export function readSidebarWidth(): number {
  try {
    const saved = localStorage.getItem('side:width');
    if (saved === null) return EXPANDED_MIN;
    const width = Number(saved);
    if (Number.isFinite(width) && width > 0) return Math.max(width, EXPANDED_MIN);
    console.warn('[sidebar] Invalid saved width; using the default layout.');
  } catch (error) {
    console.warn('[sidebar] Could not read the saved width; using the default layout.', error);
  }
  return EXPANDED_MIN;
}

export function storeSidebarWidth(width: number): void {
  try {
    localStorage.setItem('side:width', String(Math.round(width)));
  } catch (error) {
    console.warn(
      '[sidebar] Width preference was not saved; the current layout remains usable.',
      error,
    );
  }
}
