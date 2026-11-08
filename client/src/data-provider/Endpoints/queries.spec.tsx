import React from 'react';
import { AxiosError } from 'axios';
import { renderHook, waitFor } from '@testing-library/react';
import { useGetModelsQuery } from 'librechat-data-provider/react-query';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataService, EModelEndpoint, QueryKeys, PermissionBits } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useGetEndpointsQuery, useGetStartupConfig } from './queries';
import { useListAgentsQuery } from '../Agents/queries';

jest.mock('recoil', () => ({ useRecoilValue: () => true }));
jest.mock('~/store', () => ({ default: { queriesEnabled: {}, user: {} } }));
jest.mock('~/utils', () => ({ normalizeStartupConfigModelSpecs: (value: object) => value }));

test.each(['endpoints', 'startup', 'models', 'agents'] as const)(
  'an earlier %s observer cannot hide a transport timeout behind automatic retries',
  async (source) => {
    const client = new QueryClient({
      logger: { log: console.log, warn: console.warn, error: () => {} },
    });
    client.setQueryData([QueryKeys.endpoints], { [EModelEndpoint.agents]: {} });
    if (source === 'endpoints') client.removeQueries([QueryKeys.endpoints]);
    const method = {
      endpoints: 'getAIEndpoints',
      startup: 'getStartupConfig',
      models: 'getModels',
      agents: 'listAgents',
    } as const;
    const read = jest
      .spyOn(dataService, method[source])
      .mockRejectedValue(new AxiosError('Synthetic timeout', 'ECONNABORTED'));
    const hooks = {
      endpoints: useGetEndpointsQuery,
      startup: useGetStartupConfig,
      models: function useModels() {
        return useGetModelsQuery({ refetchOnMount: 'always' });
      },
      agents: function useAgents() {
        return useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
      },
    };
    const useRead = hooks[source];
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderHook(
      () => {
        const first = useRead();
        useRead();
        return first;
      },
      { wrapper },
    );
    try {
      await waitFor(() => expect(view.result.current.isError).toBe(true));
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      client.clear();
      read.mockRestore();
    }
  },
);
