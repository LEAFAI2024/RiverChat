export function shouldLockSharedLanguage(deploymentPolicy: boolean, leafLoginEnabled?: boolean) {
  return deploymentPolicy || leafLoginEnabled === true;
}
