import { createContext, useContext } from 'react';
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
