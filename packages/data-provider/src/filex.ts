export interface FilexNativeSession {
  resourceId: string;
  groupId: string;
  rootPath: string;
  displayName: string;
}

export interface FilexFileEntry {
  name: string;
  path: string;
  directory: boolean;
  modified: string | null;
  size: number | null;
  contentType: string | null;
  unsupported: boolean;
}

export interface FilexFilesPage {
  resource: { id: string; projectId: string; displayName: string };
  path: string;
  entries: FilexFileEntry[];
}
