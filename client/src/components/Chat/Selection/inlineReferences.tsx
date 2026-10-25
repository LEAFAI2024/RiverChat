import { createContext, useContext } from 'react';
import { defaultUrlTransform } from 'react-markdown';
import type { ReactNode } from 'react';
import type { WorkReference } from './work';

const InlineWorkReferencesContext = createContext<readonly WorkReference[]>([]);

export function InlineWorkReferencesProvider({
  references,
  children,
}: {
  references: readonly WorkReference[];
  children: ReactNode;
}) {
  return (
    <InlineWorkReferencesContext.Provider value={references}>
      {children}
    </InlineWorkReferencesContext.Provider>
  );
}

export function useInlineWorkReferences(): readonly WorkReference[] {
  return useContext(InlineWorkReferencesContext);
}

function internalWorkReference(
  value: string,
  references: readonly WorkReference[],
): WorkReference | undefined {
  let url: URL;
  try {
    url = new URL(value, typeof window === 'undefined' ? 'http://localhost' : window.location.href);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!loopback && (typeof window === 'undefined' || url.origin !== window.location.origin))
    return undefined;
  const route = /^\/(tasks|work-orders)\/([1-9]\d*)\/([1-9]\d*)\/?$/.exec(url.pathname);
  if (!route || !Number.isSafeInteger(Number(route[2]))) return undefined;
  let kind: WorkReference['kind'] = route[1] === 'tasks' ? 'task' : 'work_order';
  let id = Number(route[3]);
  let taskId: number | undefined;
  const subtasks = url.searchParams.getAll('subtask');
  if (subtasks.length > 1 || (kind === 'work_order' && subtasks.length > 0)) return undefined;
  if (subtasks.length === 1) {
    if (!/^[1-9]\d*$/.test(subtasks[0])) return undefined;
    taskId = id;
    id = Number(subtasks[0]);
    kind = 'subtask';
  }
  if (!Number.isSafeInteger(id) || (taskId !== undefined && !Number.isSafeInteger(taskId)))
    return undefined;
  const candidates = references.filter(
    (reference) =>
      reference.kind === kind &&
      reference.groupId === route[2] &&
      reference.id === id &&
      (kind !== 'subtask' || reference.taskId === taskId),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * Resolve generated identifiers and internal detail URLs against exact source-backed
 * references. Every unverified or external URL keeps react-markdown's default handling.
 */
export function transformInlineWorkReferenceUrl(
  value: string,
  references: readonly WorkReference[],
): string {
  const match = /^leaf-work:(task|subtask|work_order):([1-9]\d*)$/.exec(value);
  if (!match) {
    const reference = internalWorkReference(value, references);
    return reference
      ? `leaf-work:${reference.kind}:${reference.groupId}:${reference.id}`
      : defaultUrlTransform(value);
  }

  const [, kind, rawId] = match;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id)) return defaultUrlTransform(value);

  const candidates = references.filter(
    (reference) => reference.kind === kind && reference.id === id,
  );
  if (candidates.length !== 1) return `leaf-work-unresolved:${kind}:${id}`;

  const reference = candidates[0];
  if (!/^[1-9]\d*$/.test(reference.groupId) || !Number.isSafeInteger(Number(reference.groupId)))
    return `leaf-work-unresolved:${kind}:${id}`;
  return `leaf-work:${reference.kind}:${reference.groupId}:${reference.id}`;
}
