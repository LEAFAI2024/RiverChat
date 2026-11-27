export const BROWSER_PROJECT_DISABLED = 'BROWSER_PROJECT_DISABLED';

export type BrowserProjectScope = {
  tenantId: string;
  riverUserId: string;
  groupId: string;
  /** Present only after current project membership has been verified. */
  browserEnabled?: boolean;
  authorizeBrowserProject: (operation: string) => Promise<boolean>;
};
