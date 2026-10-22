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

/**
 * Preserve only work-reference links generated from plain-text identifiers that
 * resolve to one exact source-backed reference. Every other URL keeps
 * react-markdown's default protocol filtering.
 */
export function transformInlineWorkReferenceUrl(
  value: string,
  references: readonly WorkReference[],
): string {
  const match = /^leaf-work:(task|subtask|work_order):([1-9]\d*)$/.exec(value);
  if (!match) return defaultUrlTransform(value);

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
