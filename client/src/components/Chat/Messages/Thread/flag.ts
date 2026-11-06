/** Resolve the renderer switch; production always uses the virtualized list. */
export function resolveFlatThreadFlag(
  isDevelopment: boolean,
  configuredFlag: string | undefined,
  storedFlag: string | null,
): boolean {
  if (!isDevelopment) {
    return true;
  }

  const fallback = configuredFlag !== 'false';
  return storedFlag == null ? fallback : storedFlag !== 'false';
}

/** Read the renderer switch once per page load. */
function readFlag(): boolean {
  if (!import.meta.env.DEV) {
    return true;
  }

  try {
    return resolveFlatThreadFlag(
      true,
      import.meta.env.VITE_FLAT_THREAD,
      localStorage.getItem('LC_FLAT_THREAD'),
    );
  } catch {
    return resolveFlatThreadFlag(true, import.meta.env.VITE_FLAT_THREAD, null);
  }
}

export const FLAT_THREAD = readFlag();
