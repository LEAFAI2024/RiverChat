import { z } from 'zod';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import type { ParsedServerConfig } from '~/mcp/types';
import { logBrowserLifecycle } from './browserLifecycleTelemetry';
import { createSSRFSafeAgents } from '~/auth/agent';
import { isMCPDomainAllowed } from '~/auth/domain';

class BrowserLifecycleStopError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'BrowserLifecycleStopError';
  }
}

function lifecycleAttempt(diagnosticId?: string) {
  const requestId = randomUUID();
  return {
    requestId,
    record(
      stage: 'lifecycle_stop_started' | 'lifecycle_stop_responded' | 'lifecycle_stop_failed',
      httpStatus?: number,
    ) {
      logBrowserLifecycle({
        correlationId: diagnosticId ?? requestId,
        requestRef: requestId,
        stage,
        httpStatus,
        ...(stage === 'lifecycle_stop_failed' && { code: 'BROWSER_CLEANUP_FAILED' as const }),
      });
    },
  };
}

/** Retain fixed transport categories without carrying Axios config, headers or response bodies. */
function stopFailure(error: unknown, signal: AbortSignal): Error {
  if (error instanceof BrowserLifecycleStopError) return error;
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  let code = 'BROWSER_CLEANUP_TRANSPORT_FAILED';
  if (signal.aborted) code = 'BROWSER_CLEANUP_ABORTED';
  else if (status != null && [400, 401, 403, 404, 405, 409, 500, 502, 503, 504].includes(status))
    code = `BROWSER_CLEANUP_HTTP_${status}`;
  return new BrowserLifecycleStopError(code);
}

/** A server-captured source may only stop its original session with a Hub lifecycle grant. */
export function createBrowserLifecycleStop(input: {
  config: ParsedServerConfig;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  runId: string;
  sessionId: string;
  diagnosticId?: string;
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
      throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNAVAILABLE');
    }
    const origin = new URL(config.url);
    if (
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.hash
    ) {
      throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNAVAILABLE');
    }
    signal.throwIfAborted();
    const agents = createSSRFSafeAgents(addresses, undefined, { blockLiteralHosts: true });
    const attempt = lifecycleAttempt(input.diagnosticId);
    try {
      attempt.record('lifecycle_stop_started');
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
          headers: { 'X-Capability-Grant': grant, 'X-Browser-Cleanup-Id': attempt.requestId },
        },
      );
      const data = response.data;
      attempt.record('lifecycle_stop_responded', response.status);
      if (
        response.status !== 200 ||
        !data ||
        data.status !== 'closed' ||
        data.session_id !== sessionId ||
        data.run_id !== runId
      ) {
        throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNVERIFIED');
      }
      return {
        structuredContent: { cleanup: data.cleanup, runId, sessionId },
      };
    } catch (error) {
      attempt.record(
        'lifecycle_stop_failed',
        axios.isAxiosError(error) ? error.response?.status : undefined,
      );
      throw stopFailure(error, signal);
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
  diagnosticId?: string;
  /** Owner-close recovery may need a second session-specific grant on an older Engine. */
  includeActiveSession?: boolean;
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
      throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNAVAILABLE');
    const origin = new URL(config.url);
    if (
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.hash
    )
      throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNAVAILABLE');
    const agents = createSSRFSafeAgents(addresses, undefined, { blockLiteralHosts: true });
    const attempt = lifecycleAttempt(input.diagnosticId);
    try {
      attempt.record('lifecycle_stop_started');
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
          headers: { 'X-Capability-Grant': grant, 'X-Browser-Cleanup-Id': attempt.requestId },
        },
      );
      const data = response.data;
      attempt.record('lifecycle_stop_responded', response.status);
      if (response.status !== 200 || !data || data.run_id !== input.runId)
        throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNVERIFIED');
      if (data.status === 'cancelled_before_start') {
        return {
          structuredContent: { runCancellation: { runId: input.runId, status: data.status } },
        };
      }
      if (
        input.includeActiveSession === true &&
        data.status === 'running' &&
        z.string().uuid().safeParse(data.session_id).success
      ) {
        return {
          structuredContent: { activeSession: { runId: input.runId, sessionId: data.session_id } },
        };
      }
      if (data.status !== 'closed' || !z.string().uuid().safeParse(data.session_id).success)
        throw new BrowserLifecycleStopError('BROWSER_CLEANUP_UNVERIFIED');
      return {
        structuredContent: {
          cleanup: data.cleanup,
          runId: input.runId,
          sessionId: data.session_id,
        },
      };
    } catch (error) {
      attempt.record(
        'lifecycle_stop_failed',
        axios.isAxiosError(error) ? error.response?.status : undefined,
      );
      throw stopFailure(error, signal);
    } finally {
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
    }
  };
}
