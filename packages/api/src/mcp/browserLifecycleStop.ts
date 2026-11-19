import axios from 'axios';
import type { ParsedServerConfig } from '~/mcp/types';
import { createSSRFSafeAgents } from '~/auth/agent';
import { isMCPDomainAllowed } from '~/auth/domain';

/** A server-captured source may only stop its original session with a Hub lifecycle grant. */
export function createBrowserLifecycleStop(input: {
  config: ParsedServerConfig;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  runId: string;
  sessionId: string;
}): (grant: string, signal: AbortSignal) => Promise<unknown> {
  const config = { ...input.config };
  const domains = input.allowedDomains?.slice();
  const addresses = input.allowedAddresses?.slice();
  const { runId, sessionId } = input;
  return async (grant: string, signal: AbortSignal): Promise<unknown> => {
    signal.throwIfAborted();
    if (
      !grant ||
      !runId ||
      !/^[0-9a-f-]{36}$/i.test(sessionId) ||
      typeof config.url !== 'string' ||
      !(await isMCPDomainAllowed(config, domains, addresses))
    ) {
      throw new Error('BROWSER_CLEANUP_UNAVAILABLE');
    }
    const origin = new URL(config.url);
    if (
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.hash
    ) {
      throw new Error('BROWSER_CLEANUP_UNAVAILABLE');
    }
    signal.throwIfAborted();
    const agents = createSSRFSafeAgents(addresses, undefined, { blockLiteralHosts: true });
    try {
      const response = await axios.post(
        new URL(`/v1/sessions/${sessionId}/stop`, origin).toString(),
        {},
        {
          ...agents,
          proxy: false,
          maxRedirects: 0,
          maxContentLength: 16384,
          maxBodyLength: 16384,
          signal,
          headers: { 'X-Capability-Grant': grant },
        },
      );
      const data = response.data;
      if (
        response.status !== 200 ||
        !data ||
        data.status !== 'closed' ||
        data.session_id !== sessionId ||
        data.run_id !== runId
      ) {
        throw new Error('BROWSER_CLEANUP_UNVERIFIED');
      }
      return { structuredContent: { cleanup: data.cleanup } };
    } finally {
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
    }
  };
}

/** Stop or fence an unconfirmed UI opening using a run-bound lifecycle grant. */
export function createBrowserRunLifecycleStop(input: {
  config: ParsedServerConfig;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  runId: string;
}): (grant: string, signal: AbortSignal) => Promise<unknown> {
  const config = { ...input.config };
  const domains = input.allowedDomains?.slice();
  const addresses = input.allowedAddresses?.slice();
  return async (grant, signal) => {
    signal.throwIfAborted();
    if (
      !grant ||
      !/^[A-Za-z0-9._:-]{1,160}$/.test(input.runId) ||
      typeof config.url !== 'string' ||
      !(await isMCPDomainAllowed(config, domains, addresses))
    )
      throw new Error('BROWSER_CLEANUP_UNAVAILABLE');
    const origin = new URL(config.url);
    if (
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.hash
    )
      throw new Error('BROWSER_CLEANUP_UNAVAILABLE');
    const agents = createSSRFSafeAgents(addresses, undefined, { blockLiteralHosts: true });
    try {
      const response = await axios.post(
        new URL(`/v1/runs/${input.runId}/stop`, origin).toString(),
        {},
        {
          ...agents,
          proxy: false,
          maxRedirects: 0,
          maxContentLength: 16384,
          maxBodyLength: 16384,
          signal,
          headers: { 'X-Capability-Grant': grant },
        },
      );
      const data = response.data;
      if (response.status !== 200 || !data || data.run_id !== input.runId)
        throw new Error('BROWSER_CLEANUP_UNVERIFIED');
      if (data.status === 'cancelled_before_start')
        return {
          structuredContent: { runCancellation: { runId: input.runId, status: data.status } },
        };
      if (data.status !== 'closed' || typeof data.session_id !== 'string')
        throw new Error('BROWSER_CLEANUP_UNVERIFIED');
      return { structuredContent: { cleanup: data.cleanup } };
    } finally {
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
    }
  };
}
