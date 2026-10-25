import type { CanonicalProjectResource } from './resources';

export interface ResolvedChatProjectContext {
  projectId: string;
  contextRevision: number;
  instructions: string;
  file_ids: string[];
  /** Owner-scoped canonical file metadata, with no extracted content. */
  resources: readonly CanonicalProjectResource[];
}
