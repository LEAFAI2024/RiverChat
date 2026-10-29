export interface NextcloudFileResourceSummary {
  id: string;
  tenantId: string;
  projectId: string;
  serverUrl: string;
  displayName: string;
  username: string;
  rootPath: string;
  credentialPresent: boolean;
  active: boolean;
  revision: number;
  createdBy: string;
  updatedBy: string;
}

export interface NextcloudFileProjectPage {
  projects: Array<{ groupId: string; name: string }>;
  total: number;
  limit: number;
  offset: number;
}

export type NextcloudFileResourceInput = {
  projectId: string;
  serverUrl: string;
  displayName: string;
  username: string;
  appPassword: string;
  rootPath: string;
  reason: string;
};

export type NextcloudFileResourceUpdate = Partial<
  Omit<NextcloudFileResourceInput, 'appPassword'>
> & {
  appPassword?: string;
  active?: boolean;
  expectedRevision: number;
  reason: string;
};

export interface NextcloudFileEntry {
  name: string;
  path: string;
  directory: boolean;
  modified: string | null;
  size: number | null;
  contentType: string | null;
  unsupported: boolean;
}

export interface NextcloudFilesPage {
  resource: { id: string; projectId: string; displayName: string };
  path: string;
  entries: NextcloudFileEntry[];
}
