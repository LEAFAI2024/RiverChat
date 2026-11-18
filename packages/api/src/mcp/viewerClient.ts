import axios from 'axios';
import type { BrowserViewerRuntime } from './viewerRegistry';
import { BrowserViewerExchangeError } from './browserUiViewerExchange';
import { createSSRFSafeAgents } from '~/auth/agent';
import { isMCPDomainAllowed } from '~/auth/domain';

type Session = { runtime: BrowserViewerRuntime; sourceRef: string; sessionId: string };
type ViewerAccessMode = 'read_only' | 'interactive';

/** Browser endpoints are derived exclusively from the active server-registered MCP source. */
export function createBrowserViewerClient(options: {
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
}) {
  async function post(
    session: Session,
    path: string,
    body: object,
    signal: AbortSignal,
    grant?: string,
    expectedStatus = grant ? 201 : 200,
  ) {
    signal.throwIfAborted();
    const config = session.runtime.getViewerSource(session);
    if (
      typeof config.url !== 'string' ||
      !(await isMCPDomainAllowed(config, options.allowedDomains, options.allowedAddresses))
    ) {
      throw new Error('BROWSER_VIEWER_UNAVAILABLE');
    }
    const source = new URL(config.url);
    if (
      !['http:', 'https:'].includes(source.protocol) ||
      source.username ||
      source.password ||
      source.hash
    ) {
      throw new Error('BROWSER_VIEWER_UNAVAILABLE');
    }
    signal.throwIfAborted();
    session.runtime.getViewerSource(session);
    const agents = createSSRFSafeAgents(options.allowedAddresses, undefined, {
      blockLiteralHosts: true,
    });
    try {
      const response = await axios.post(new URL(path, source).toString(), body, {
        ...agents,
        proxy: false,
        maxRedirects: 0,
        maxContentLength: 16384,
        maxBodyLength: 16384,
        signal,
        headers: grant ? { 'X-Capability-Grant': grant } : undefined,
      });
      if (response.status !== expectedStatus) throw new Error('BROWSER_VIEWER_UNAVAILABLE');
      return response.data as Record<string, unknown>;
    } catch (error) {
      if (
        grant &&
        axios.isAxiosError<{ error?: string }>(error) &&
        ((error.response?.status === 404 && error.response.data?.error === 'SESSION_NOT_FOUND') ||
          (error.response?.status === 410 && error.response.data?.error === 'SESSION_NOT_RUNNING'))
      ) {
        throw new BrowserViewerExchangeError('BROWSER_SESSION_ENDED');
      }
      throw error;
    } finally {
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
    }
  }
  return {
    async renewLease(session: Session, grant: string, signal: AbortSignal) {
      const data = await post(
        session,
        `/v1/sessions/${encodeURIComponent(session.sessionId)}/lease`,
        {},
        signal,
        grant,
        200,
      );
      if (
        data.version !== 1 ||
        typeof data.session_id !== 'string' ||
        typeof data.run_id !== 'string' ||
        typeof data.renewal_id !== 'string' ||
        typeof data.deadline_at !== 'string'
      ) {
        throw new Error('BROWSER_LEASE_INVALID_ACK');
      }
      return {
        version: data.version,
        session_id: data.session_id,
        run_id: data.run_id,
        renewal_id: data.renewal_id,
        deadline_at: data.deadline_at,
      };
    },
    async issueTicket(session: Session, grant: string, signal: AbortSignal) {
      const data = await post(session, '/v1/viewer/tickets', {}, signal, grant);
      if (typeof data?.ticket !== 'string') throw new Error('BROWSER_VIEWER_UNAVAILABLE');
      return { ticket: data.ticket };
    },
    async redeemTicket(session: Session, ticket: string, signal: AbortSignal) {
      const data = await post(session, '/v1/viewer/tickets/redeem', { ticket }, signal);
      const accessMode = data?.access_mode;
      if (
        typeof data?.viewer_token !== 'string' ||
        typeof data.session_id !== 'string' ||
        typeof data.expires_at !== 'string'
      ) {
        throw new Error('BROWSER_VIEWER_UNAVAILABLE');
      }
      let validatedAccessMode: ViewerAccessMode;
      if (accessMode === 'read_only') validatedAccessMode = 'read_only';
      else if (accessMode === 'interactive') validatedAccessMode = 'interactive';
      else throw new Error('BROWSER_VIEWER_UNAVAILABLE');
      return {
        viewerToken: data.viewer_token,
        sessionId: data.session_id,
        expiresAt: data.expires_at,
        accessMode: validatedAccessMode,
      };
    },
  };
}
