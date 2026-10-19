export type LeafStartupConfig = { leafLoginEnabled?: boolean } | null | undefined;

export function isEnglishOnlyForConfig(
  startupConfig: LeafStartupConfig,
  deploymentPolicy = false,
): boolean {
  return deploymentPolicy || startupConfig?.leafLoginEnabled === true;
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
