import React, { useState } from 'react';
import type { TError } from 'librechat-data-provider';

type ProviderValue = {
  error: TError | undefined;
  setError: React.Dispatch<React.SetStateAction<TError | undefined>>;
};
// The entry point and hook barrel can update at different times during Vite HMR.
// Preserve context identity, as AuthContext does, rather than splitting consumers
// from the mounted provider and crashing the whole page during development.
const ApiErrorBoundaryContext: React.Context<ProviderValue | undefined> =
  import.meta.hot?.data?.__ApiErrorBoundaryContext ??
  React.createContext<ProviderValue | undefined>(undefined);
if (import.meta.hot) {
  import.meta.hot.data.__ApiErrorBoundaryContext = ApiErrorBoundaryContext;
}

export const ApiErrorBoundaryProvider = ({
  value,
  children,
}: {
  value?: ProviderValue;
  children: React.ReactNode;
}) => {
  const [error, setError] = useState<TError | undefined>(undefined);
  return (
    <ApiErrorBoundaryContext.Provider value={value ?? { error, setError }}>
      {children}
    </ApiErrorBoundaryContext.Provider>
  );
};

export const useApiErrorBoundary = () => {
  const context = React.useContext(ApiErrorBoundaryContext);

  if (context === undefined) {
    throw new Error('useApiErrorBoundary must be used inside ApiErrorBoundaryProvider');
  }

  return context;
};
