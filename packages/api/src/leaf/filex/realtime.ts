import { z } from 'zod';
import { STATUS_CODES } from 'node:http';
import { randomBytes } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import type { Request, Response, RequestHandler } from 'express';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FilexDependencies, FilexActorRequest } from '../filex';
import {
  authorizeFilexProject,
  createFilexAccess,
  FilexAccessError,
  filexRelativePath,
  readFilexBytes,
} from '../filex';
import { getSafeErrorMetadata } from '~/utils/errors';
import { createSSRFSafeAgents } from '~/auth/agent';
import { isSafeFilexPath } from './path';

const endpoint = /^\/api\/filex\/native\/([1-9]\d{0,15})\/api\/ws$/;
const upstreamTicket = z.object({ ticket: z.string().min(1).max(2048), ws_url: z.string() });
const clientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }).strict(),
  z.object({ type: z.literal('subscribe'), path: z.string().min(1).max(2048) }).strict(),
  z.object({ type: z.literal('focus'), file: z.string().min(1).max(255).nullable() }).strict(),
]);

type Reauthenticate = (req: FilexActorRequest) => Promise<FilexActorRequest['user'] | null>;
type PassportPort = {
  authenticate: (
    strategy: 'jwt',
    options: { session: false },
    callback: (error: Error | null, user?: FilexActorRequest['user'] | false) => void,
  ) => RequestHandler;
};

function safeRealtimeErrorMetadata(error: unknown) {
  return {
    ...getSafeErrorMetadata(error),
    ...(error instanceof FilexAccessError && { error_code: error.code }),
  };
}

/** Reuse the JWT strategy's expiry, account state and bearer-retirement checks. */
export function createFilexRealtimeAuthenticator(passport: PassportPort): Reauthenticate {
  return (req) =>
    new Promise((resolve, reject) => {
      if (!req.res) {
        reject(new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401));
        return;
      }
      passport.authenticate('jwt', { session: false }, (error, user) => {
        if (error) reject(error);
        else resolve(user || null);
      })(req, req.res, (error) => {
        if (error) reject(error);
        else resolve(null);
      });
    });
}

function scopedPath(root: string, path: string): string {
  const storage = root.slice(0, root.indexOf('://'));
  const prefix = `brf://${storage}/`;
  const canonical = path.startsWith(prefix) ? `${storage}://${path.slice(prefix.length)}` : path;
  filexRelativePath(root, canonical);
  return canonical;
}

/** The browser receives a one-use RiverChat ticket, never the upstream credential. */
export function createFilexRealtimeHandlers(
  deps: FilexDependencies,
  authenticate: Reauthenticate,
): {
  ticket: (req: Request, res: Response) => Promise<unknown>;
  attach: (server: Server) => void;
  close: () => void;
} {
  async function refresh(req: FilexActorRequest): Promise<FilexActorRequest> {
    const user = await authenticate(req);
    if (!user?._id || user._id.toString() !== req.user?._id?.toString())
      throw new FilexAccessError('AUTHENTICATED_ACTOR_REQUIRED', 401);
    return Object.assign(Object.create(req), { user });
  }
  const access = createFilexAccess(deps, 'upload');
  type Admission = Awaited<ReturnType<typeof authorizeFilexProject>>;
  type Ticket = {
    request: FilexActorRequest;
    admission: Admission;
    expires: number;
    origin: string;
    timer: ReturnType<typeof setTimeout>;
  };
  const tickets = new Map<string, Ticket>();
  const clients = new Set<WebSocket>();
  const connecting = new Set<Duplex>();
  let stopping = false;

  const sameAdmission = (before: Admission, after: Admission) =>
    before.principal.riverUserId === after.principal.riverUserId &&
    before.principal.tenantId === after.principal.tenantId &&
    before.principal.email === after.principal.email &&
    before.config.proxyAuthEmailHeader === after.config.proxyAuthEmailHeader &&
    JSON.stringify(before.config.allowedAddresses) ===
      JSON.stringify(after.config.allowedAddresses) &&
    JSON.stringify(before.resource) === JSON.stringify(after.resource);

  async function ticket(req: Request, res: Response): Promise<unknown> {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (stopping) throw new FilexAccessError('FILEX_REALTIME_UNAVAILABLE', 503);
      const groupId = req.params[0];
      // The HTTP route already ran requireJwtAuth; reuse its loaded actor here.
      const request = req as FilexActorRequest;
      const admission = await authorizeFilexProject(deps, request, groupId);
      if (stopping) throw new FilexAccessError('FILEX_REALTIME_UNAVAILABLE', 503);
      const now = Date.now();
      if (tickets.size + clients.size + connecting.size >= admission.config.realtimeMaxConnections)
        throw new FilexAccessError('FILEX_REALTIME_BUSY', 503);
      const host = req.get('host');
      if (!host) throw new FilexAccessError('FILEX_INVALID_REQUEST', 400);
      const origin = new URL(`${req.protocol}://${host}`).origin;
      const key = randomBytes(32).toString('base64url');
      const timer = setTimeout(() => tickets.delete(key), admission.config.realtimeTicketTtlMs);
      timer.unref();
      tickets.set(key, {
        request,
        admission: structuredClone(admission),
        origin,
        expires: now + admission.config.realtimeTicketTtlMs,
        timer,
      });
      return res.json({
        ticket: key,
        ws_url: `${origin.replace(/^http/, 'ws')}/api/filex/native/${groupId}/api/ws`,
      });
    } catch (error) {
      deps.logError('[filex] Realtime admission failed', safeRealtimeErrorMetadata(error));
      return res.status(error instanceof FilexAccessError ? error.status : 503).json({
        success: false,
        error_code: error instanceof FilexAccessError ? error.code : 'FILEX_UNAVAILABLE',
      });
    }
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (!endpoint.test((req.url ?? '').split('?')[0])) return;
    const url = new URL(req.url ?? '/', 'http://riverchat.invalid');
    const match = endpoint.exec(url.pathname);
    if (!match) return;
    const key = url.searchParams.get('ticket') ?? '';
    const entry = tickets.get(key);
    tickets.delete(key);
    if (entry) clearTimeout(entry.timer);
    let upstream: WebSocket | undefined;
    try {
      if (
        stopping ||
        !entry ||
        entry.expires <= Date.now() ||
        req.method !== 'GET' ||
        req.headers.origin !== entry.origin ||
        entry.admission.resource.groupId !== match[1]
      )
        throw new FilexAccessError('FILEX_ACCESS_DENIED', 403);
      connecting.add(socket);
      socket.once('close', () => connecting.delete(socket));
      const resourceId = `${entry.admission.resource.id}:${entry.admission.resource.revision}`;
      const request = await refresh(entry.request);
      const authorized = structuredClone(
        await authorizeFilexProject(deps, request, match[1], resourceId),
      );
      if (stopping || socket.destroyed) return;
      if (!sameAdmission(entry.admission, authorized))
        throw new FilexAccessError('FILEX_RESOURCE_CHANGED', 409);
      const destination = await access(
        request,
        match[1],
        async (session) => {
          const response = await session.request('/api/files/ws-ticket', undefined, {
            method: 'POST',
          });
          if (!response.ok) {
            deps.logError('[filex] Realtime provider ticket rejected', {
              type: 'FilexUpstreamResponse',
              status: response.status,
            });
            await response.body?.cancel();
            throw new FilexAccessError('FILEX_REALTIME_UNAVAILABLE', 502);
          }
          const data = upstreamTicket.parse(
            JSON.parse(
              (await readFilexBytes(response, session.config.maxDirectoryResponseBytes)).toString(
                'utf8',
              ),
            ),
          );
          // Ignore an upstream-supplied host; the configured and SSRF-checked resource owns routing.
          const target = new URL(session.resource.serverUrl);
          target.pathname = `${target.pathname.replace(/\/$/, '')}/api/ws`;
          target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
          target.search = new URLSearchParams({ ticket: data.ticket }).toString();
          return target;
        },
        resourceId,
      );
      if (stopping || socket.destroyed) return;
      const agents = createSSRFSafeAgents(authorized.config.allowedAddresses, null, {
        blockLiteralHosts: true,
      });
      upstream = new WebSocket(destination, {
        agent: destination.protocol === 'wss:' ? agents.httpsAgent : agents.httpAgent,
        followRedirects: false,
        handshakeTimeout: authorized.config.requestTimeoutMs,
        maxPayload: authorized.config.maxDirectoryResponseBytes,
        perMessageDeflate: false,
      });
      const provider = upstream;
      const destroyAgents = () => {
        agents.httpAgent.destroy();
        agents.httpsAgent.destroy();
      };
      let providerOpened = false;
      const failDownstream = () => {
        if (socket.destroyed) return;
        if (!providerOpened && !socket.writableEnded) {
          socket.end(
            'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
          );
        } else {
          socket.destroy();
        }
      };
      provider.once('close', destroyAgents);
      provider.once('unexpected-response', (_request, response) => {
        deps.logError('[filex] Realtime provider handshake rejected', {
          type: 'FilexUpstreamResponse',
          status: response.statusCode,
        });
        response.resume();
        failDownstream();
        provider.terminate();
      });
      provider.once('error', (error) => {
        deps.logError(
          providerOpened
            ? '[filex] Realtime provider connection failed'
            : '[filex] Realtime provider handshake failed',
          safeRealtimeErrorMetadata(error),
        );
        failDownstream();
        provider.terminate();
        destroyAgents();
      });
      socket.once('close', () => provider.terminate());
      provider.once('open', async () => {
        providerOpened = true;
        try {
          if (stopping || socket.destroyed) {
            provider.terminate();
            return;
          }
          try {
            const latest = await authorizeFilexProject(
              deps,
              await refresh(entry.request),
              match[1],
              resourceId,
            );
            if (stopping || socket.destroyed) {
              provider.terminate();
              return;
            }
            if (!sameAdmission(authorized, latest))
              throw new FilexAccessError('FILEX_RESOURCE_CHANGED', 409);
          } catch (error) {
            deps.logError('[filex] Realtime upgrade denied', safeRealtimeErrorMetadata(error));
            socket.destroy();
            provider.terminate();
            return;
          }
          const sockets = new WebSocketServer({
            noServer: true,
            maxPayload: authorized.config.realtimeMaxMessageBytes,
            perMessageDeflate: false,
          });
          sockets.handleUpgrade(req, socket, head, (client) => {
            connecting.delete(socket);
            clients.add(client);
            let checking = false;
            let closed = false;
            let brfPaths = false;
            const stop = () => {
              if (closed) return;
              closed = true;
              clearInterval(timer);
              clearTimeout(lifetime);
              clients.delete(client);
              client.close(1008, 'filex_session_closed');
              provider.terminate();
              sockets.close();
            };
            const check = async () => {
              if (checking || closed) return;
              checking = true;
              try {
                const latest = await authorizeFilexProject(
                  deps,
                  await refresh(entry.request),
                  match[1],
                  resourceId,
                );
                if (!sameAdmission(authorized, latest)) stop();
              } catch (error) {
                deps.logError('[filex] Realtime authorization failed', getSafeErrorMetadata(error));
                stop();
              } finally {
                checking = false;
              }
            };
            const timer = setInterval(() => void check(), authorized.config.realtimeRecheckMs);
            const lifetime = setTimeout(stop, authorized.config.realtimeSessionTtlMs);
            timer.unref();
            lifetime.unref();
            client.on('message', (data, binary) => {
              if (
                closed ||
                binary ||
                provider.readyState !== WebSocket.OPEN ||
                provider.bufferedAmount > authorized.config.maxDirectoryResponseBytes
              ) {
                stop();
                return;
              }
              try {
                const message = clientMessage.parse(JSON.parse(data.toString()));
                if (message.type === 'subscribe') {
                  brfPaths = message.path.startsWith('brf://');
                  message.path = scopedPath(authorized.resource.rootPath, message.path);
                }
                if (
                  message.type === 'focus' &&
                  message.file !== null &&
                  (!isSafeFilexPath(message.file) || message.file.includes('/'))
                ) {
                  stop();
                  return;
                }
                provider.send(JSON.stringify(message), (error) => {
                  if (error) stop();
                });
              } catch {
                stop();
              }
            });
            provider.on('message', (data, binary) => {
              if (
                closed ||
                binary ||
                client.readyState !== WebSocket.OPEN ||
                client.bufferedAmount > authorized.config.maxDirectoryResponseBytes
              ) {
                stop();
                return;
              }
              try {
                const message = z
                  .object({ type: z.string(), path: z.string().optional() })
                  .passthrough()
                  .parse(JSON.parse(data.toString()));
                if (message.path !== undefined) {
                  const canonical = scopedPath(authorized.resource.rootPath, message.path);
                  const separator = canonical.indexOf('://');
                  message.path = brfPaths
                    ? `brf://${canonical.slice(0, separator)}/${canonical.slice(separator + 3)}`
                    : canonical;
                }
                client.send(JSON.stringify(message), (error) => {
                  if (error) stop();
                });
              } catch {
                stop();
              }
            });
            client.once('close', stop);
            client.once('error', stop);
            provider.once('close', stop);
            provider.once('error', stop);
          });
        } catch (error) {
          deps.logError('[filex] Realtime upgrade failed', safeRealtimeErrorMetadata(error));
          socket.destroy();
          provider.terminate();
        }
      });
    } catch (error) {
      upstream?.terminate();
      connecting.delete(socket);
      deps.logError('[filex] Realtime connection failed', safeRealtimeErrorMetadata(error));
      const status = error instanceof FilexAccessError ? error.status : 502;
      const statusText = STATUS_CODES[status] ?? 'Bad Gateway';
      if (!socket.destroyed)
        socket.end(
          `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
    }
  }

  function attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => {
      if (!endpoint.test((req.url ?? '').split('?')[0]) && server.listenerCount('upgrade') === 1) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      void upgrade(req, socket, head);
    });
    server.once('close', close);
  }
  function close(): void {
    stopping = true;
    for (const entry of tickets.values()) clearTimeout(entry.timer);
    tickets.clear();
    for (const socket of connecting) socket.destroy();
    for (const client of clients) client.terminate();
  }
  return { ticket, attach, close };
}
