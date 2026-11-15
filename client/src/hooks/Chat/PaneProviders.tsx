import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatEvent } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  AgentsMapContext,
  AssistantsMapContext,
  FileMapContext,
  SetConvoProvider,
} from '~/Providers';
import { ChatTransportContext, useChatTransport } from '~/Providers/ChatTransportContext';
import { SteerHostProvider, appSteerHost } from '~/Providers/SteerHostContext';
import { useAgentsMap, useAssistantsMap, useFileMap } from '~/hooks';
import ChatSettingsProvider from '~/routes/ChatSettings';
import { observePaneTransport } from './paneTransport';
import { acquireIsolatedPane } from './paneIsolation';

function PaneTransport({
  children,
  onEvent,
}: {
  children: ReactNode;
  onEvent: (event: ChatEvent) => void;
}) {
  const transport = useChatTransport();
  const observer = useRef(onEvent);
  observer.current = onEvent;
  const observed = useMemo(
    () => observePaneTransport(transport, (event) => observer.current(event)),
    [transport],
  );
  return <ChatTransportContext.Provider value={observed}>{children}</ChatTransportContext.Provider>;
}
import { useAuthContext } from '~/hooks/AuthContext';

/** Chat dependencies for a standalone, authenticated application window. */
export function PaneProviders({
  children,
  onEvent,
}: {
  children: ReactNode;
  onEvent: (event: ChatEvent) => void;
}) {
  const [isolated, setIsolated] = useState(false);
  const { isAuthenticated } = useAuthContext();
  const fileMap = useFileMap({ isAuthenticated });
  const agentsMap = useAgentsMap({ isAuthenticated });
  const assistantsMap = useAssistantsMap({ isAuthenticated });

  useLayoutEffect(() => {
    const release = acquireIsolatedPane(0);
    setIsolated(true);
    return release;
  }, []);

  if (!isolated) return null;

  return (
    <ChatSettingsProvider>
      <PaneTransport onEvent={onEvent}>
        <SteerHostProvider host={appSteerHost}>
          <SetConvoProvider>
            <FileMapContext.Provider value={fileMap}>
              <AssistantsMapContext.Provider value={assistantsMap}>
                <AgentsMapContext.Provider value={agentsMap}>{children}</AgentsMapContext.Provider>
              </AssistantsMapContext.Provider>
            </FileMapContext.Provider>
          </SetConvoProvider>
        </SteerHostProvider>
      </PaneTransport>
    </ChatSettingsProvider>
  );
}
