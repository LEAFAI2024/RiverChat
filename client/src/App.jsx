import { useEffect, useState } from 'react';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { RouterProvider } from 'react-router-dom';
import * as RadixToast from '@radix-ui/react-toast';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { Toast, ToastViewport, ToastProvider, useInputModality } from '@librechat/client';
import { QueryClient, QueryClientProvider, QueryCache, MutationCache } from '@tanstack/react-query';
import {
  isLeafAuthTerminalError,
  installLeafRequestLifetimeInterceptor,
  lockForLeafReauthenticationFailure,
} from '~/data-provider/Leaf/requestLifetime';
import { useApiErrorBoundary } from './hooks/ApiErrorBoundaryContext';
import WakeLockManager from '~/components/System/WakeLockManager';
import QueryDevtoolsGate from '~/components/QueryDevtoolsGate';
import LanguageSync from '~/components/System/LanguageSync';
import DeploymentTheme from '~/Providers/DeploymentTheme';
import UiScaleSync from '~/components/System/UiScaleSync';
import { initializeFontSize } from '~/store/fontSize';
import { reopenTermsOnRefusal } from '~/utils/terms';
import { ScreenshotProvider } from './hooks';
import { LiveAnnouncer } from '~/a11y';
import { router } from './routes';

installLeafRequestLifetimeInterceptor();

const App = () => {
  const { setError } = useApiErrorBoundary();
  useInputModality();

  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          // Always attempt network requests, even when navigator.onLine is false
          // This is needed because localhost is reachable without WiFi
          networkMode: 'always',
          retry: (failureCount, error) => !isLeafAuthTerminalError(error) && failureCount < 3,
        },
        mutations: {
          networkMode: 'always',
        },
      },
      queryCache: new QueryCache({
        onError: (error) => {
          lockForLeafReauthenticationFailure(error);
          if (error?.response?.status === 401) {
            setError(error);
          }
        },
      }),
      mutationCache: new MutationCache({
        onError: (error) => {
          lockForLeafReauthenticationFailure(error);
          reopenTermsOnRefusal(client, error?.response?.data);
        },
      }),
    });
    return client;
  });

  useEffect(() => {
    initializeFontSize();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <LanguageSync />
        <UiScaleSync />
        <LiveAnnouncer>
          <DeploymentTheme>
            <RadixToast.Provider>
              <ToastProvider>
                <DndProvider backend={HTML5Backend}>
                  {/* Location updates commit in the caller's own task instead
                      of React's transition lane. A transition keeps the
                      OUTGOING route painted until the incoming one finishes
                      rendering, so switching conversations left the previous
                      transcript on screen under the new URL for as long as the
                      next thread took to render.

                      Set here rather than per navigation because the property
                      is route-shaped, not caller-shaped: fourteen call sites
                      across components, chat hooks and SSE handlers navigate
                      into `/c/*`, and an opt-out passed at each one is a list
                      that silently rots as call sites are added. Nothing in the
                      app reads route data through router loaders or renders
                      pending UI from `useNavigation`, so the transition buys no
                      interstitial on any route — it only defers the commit. And
                      conversation state still lives in Recoil, whose
                      transition-safe reads are gated behind
                      `_TRANSITION_SUPPORT_UNSTABLE` hooks this app does not use.
                      Worth revisiting once that state has moved to Jotai. */}
                  <RouterProvider router={router} useTransitions={false} />
                  <WakeLockManager />
                  <QueryDevtoolsGate />
                  <Toast />
                  <ToastViewport />
                </DndProvider>
              </ToastProvider>
            </RadixToast.Provider>
          </DeploymentTheme>
        </LiveAnnouncer>
      </RecoilRoot>
    </QueryClientProvider>
  );
};

export default () => (
  <ScreenshotProvider>
    <App />
    <iframe
      src="assets/silence.mp3"
      allow="autoplay"
      id="audio"
      title="audio-silence"
      className="hidden"
    />
  </ScreenshotProvider>
);
