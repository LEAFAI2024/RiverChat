export interface FilexNativeSession {
  status: 'ready';
  resourceId: string;
  groupId: string;
  rootPath: string;
  displayName: string;
}

export type FilexUploadCapability =
  | { status: 'disabled' }
  | {
      status: 'ready';
      resourceId: string;
      maxUploadBytes: number;
    };

export interface FilexUploadReceipt {
  name: string;
  /** Path relative to the configured project documents root. */
  path: string;
  size: number;
  sha256: string;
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
