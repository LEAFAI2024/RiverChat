export type LeafStartupConfig = { leafLoginEnabled?: boolean } | null | undefined;

export function isEnglishOnlyForConfig(
  startupConfig: LeafStartupConfig,
  deploymentPolicy = false,
): boolean {
  return deploymentPolicy || startupConfig?.leafLoginEnabled === true;
}

export async function resolveEnglishOnlyPolicy(
  fetchConfig: (
    signal: AbortSignal,
  ) => Promise<{ ok: boolean; status?: number; json: () => Promise<LeafStartupConfig> }>,
  deploymentPolicy = false,
  timeoutMs = 5000,
): Promise<boolean> {
  if (deploymentPolicy) return true;
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchConfig(controller.signal);
        if (!response.ok) {
          console.warn(
            '[startup] Language config request failed; deployment language policy retained.',
            response.status,
          );
          return deploymentPolicy;
        }
        return isEnglishOnlyForConfig(await response.json(), deploymentPolicy);
      })(),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => {
          controller.abort();
          console.warn(
            '[startup] Language config deadline exceeded; deployment language policy retained.',
          );
          resolve(deploymentPolicy);
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    console.warn(
      '[startup] Language config could not be read; deployment language policy retained.',
      error,
    );
    return deploymentPolicy;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

export function getLanguageSyncTarget({
  lang,
  startupConfig,
  startupConfigPending,
  deploymentPolicy = false,
}: {
  lang: string;
  startupConfig: LeafStartupConfig;
  startupConfigPending: boolean;
  deploymentPolicy?: boolean;
}): string | null {
  if (isEnglishOnlyForConfig(startupConfig, deploymentPolicy)) {
    return 'en';
  }
  return startupConfigPending ? null : lang;
}
