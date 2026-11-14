/** Each avatar chooses its own direction and timing; no activity status is inferred. */
export function startFaceMotion(icon: SVGSVGElement): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looking = false;
  const directions = [
    [-2, 0],
    [2, 0],
    [0, -1.5],
    [0, 1.5],
  ] as const;
  const reset = () => {
    icon.style.removeProperty('--face-idle-x');
    icon.style.removeProperty('--face-idle-y');
    icon.style.removeProperty('--face-idle-tilt');
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    if (reduced.matches || document.hidden) {
      looking = false;
      reset();
      return;
    }
    timer = setTimeout(
      () => {
        if (looking) {
          reset();
        } else {
          const [x, y] = directions[Math.floor(Math.random() * directions.length)];
          icon.style.setProperty('--face-idle-x', `${x}px`);
          icon.style.setProperty('--face-idle-y', `${y}px`);
          icon.style.setProperty('--face-idle-tilt', `${x}deg`);
        }
        looking = !looking;
        schedule();
      },
      looking ? 1000 + Math.random() * 4000 : 1800 + Math.random() * 6000,
    );
  };
  icon.style.setProperty('--face-blink-delay', `${-Math.random() * 6}s`);
  reduced.addEventListener('change', schedule);
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return () => {
    if (timer) clearTimeout(timer);
    reduced.removeEventListener('change', schedule);
    document.removeEventListener('visibilitychange', schedule);
    reset();
    icon.style.removeProperty('--face-blink-delay');
  };
}
