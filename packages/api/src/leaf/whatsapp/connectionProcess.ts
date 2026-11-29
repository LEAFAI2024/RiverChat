import { z } from 'zod';
import { createHash } from 'node:crypto';
import { isAbsolute, join, win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { spawn, execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import type { WhatsAppOfflineSyncPreview } from 'librechat-data-provider';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { FoundationError } from '../foundation/types';

export interface WhatsAppConnectionConfig {
  executablePath: string;
  executableSha256: string;
  storeRoot: string;
  maxReceivers: number;
  receiverStaleThresholdMs?: number;
}

export const defaultReceiverStaleThresholdMs = 90_000;
const maximumReceiverStaleThresholdMs = 139_000;
const whatsappDeviceLabel = 'AI server';

/** Envelope matches wacli v0.20.0 internal/out/events.go (event, data?, ts). */
const envelope = z
  .object({
    event: z.string().min(1),
    ts: z.number().int().nonnegative().safe(),
    data: z
      .object({ code: z.string().min(1).max(4096).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

export interface ConnectionEvent {
  event: string;
  ts: number;
  code?: string;
  offlineSyncPreview?: WhatsAppOfflineSyncPreview;
  offlineSyncCount?: number;
}

const count = z.number().int().nonnegative().safe();
const offlineSyncPreview = z.object({
  total: count,
  messages: count,
  receipts: count,
  notifications: count,
  app_data_changes: count,
});
const offlineSyncCompleted = z.object({ count });

/** Lines are bounded, never logged, and unstructured stderr can never verify connection. */
export class WhatsAppEventDecoder {
  private pending = '';
  private readonly decoder = new StringDecoder('utf8');

  push(chunk: Buffer): ConnectionEvent[] {
    this.pending += this.decoder.write(chunk);
    const events: ConnectionEvent[] = [];
    let newline: number;
    while ((newline = this.pending.indexOf('\n')) !== -1) {
      const line = this.pending.slice(0, newline).trim();
      this.pending = this.pending.slice(newline + 1);
      if (line.length > 65536) throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
      if (!line.startsWith('{')) continue;
      let value: z.infer<typeof envelope>;
      try {
        value = envelope.parse(JSON.parse(line));
      } catch {
        throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
      }
      if (value.event === 'qr_code' && !value.data?.code)
        throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
      if (value.event === 'offline_sync_preview') {
        const parsed = offlineSyncPreview.safeParse(value.data);
        if (!parsed.success) throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
        events.push({
          event: value.event,
          ts: value.ts,
          offlineSyncPreview: {
            total: parsed.data.total,
            messages: parsed.data.messages,
            receipts: parsed.data.receipts,
            notifications: parsed.data.notifications,
            appDataChanges: parsed.data.app_data_changes,
          },
        });
        continue;
      }
      if (value.event === 'offline_sync_completed') {
        const parsed = offlineSyncCompleted.safeParse(value.data);
        if (!parsed.success) throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
        events.push({ event: value.event, ts: value.ts, offlineSyncCount: parsed.data.count });
        continue;
      }
      events.push({
        event: value.event,
        ts: value.ts,
        ...(['qr_code', 'warning'].includes(value.event) && value.data?.code
          ? { code: value.data.code }
          : {}),
      });
    }
    if (this.pending.length > 65536) throw new FoundationError('WHATSAPP_CONNECTION_EVENT_INVALID');
    return events;
  }
}

export async function verifyWhatsAppExecutable(config: WhatsAppConnectionConfig): Promise<void> {
  if (
    !isAbsolute(config.executablePath) ||
    !isAbsolute(config.storeRoot) ||
    !/^[a-fA-F0-9]{64}$/.test(config.executableSha256)
  )
    throw new FoundationError('WHATSAPP_CONNECTION_CONFIG_INVALID');
  try {
    const canonical = await realpath(config.executablePath);
    if (!(await stat(canonical)).isFile())
      throw new FoundationError('WHATSAPP_CONNECTION_PIN_INVALID');
    const digest = createHash('sha256')
      .update(await readFile(canonical))
      .digest('hex');
    if (digest !== config.executableSha256.toLowerCase())
      throw new FoundationError('WHATSAPP_CONNECTION_PIN_INVALID');
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_CONNECTION_PIN_INVALID');
  }
}

export function assertWhatsAppStorePath(storePath: string): void {
  if (!isAbsolute(storePath) || storePath.includes('\0'))
    throw new FoundationError('WHATSAPP_CONNECTION_CONFIG_INVALID');
  if (
    process.platform === 'win32' &&
    Buffer.byteLength(join(storePath, '.send.sock'), 'utf8') >= 108
  )
    throw new FoundationError('WHATSAPP_CONNECTION_SOCKET_PATH_TOO_LONG');
}

export function connectionArguments(
  storePath: string,
  pair: boolean,
  receiverStaleThresholdMs: number = defaultReceiverStaleThresholdMs,
): string[] {
  assertWhatsAppStorePath(storePath);
  if (
    !Number.isSafeInteger(receiverStaleThresholdMs) ||
    receiverStaleThresholdMs < 1_000 ||
    receiverStaleThresholdMs > maximumReceiverStaleThresholdMs
  )
    throw new FoundationError('WHATSAPP_CONNECTION_CONFIG_INVALID');
  return [
    '--store',
    storePath,
    '--events',
    ...(pair
      ? ['auth', '--follow']
      : [
          'sync',
          '--follow',
          '--stale-threshold',
          `${receiverStaleThresholdMs}ms`,
          '--presence-mode',
          'quiet',
          '--max-messages',
          '0',
          '--max-db-size',
          '0',
        ]),
  ];
}

/** Read-only wacli status flags are placed before the command as required by the pinned CLI. */
export function providerStatusArguments(storePath: string): string[] {
  assertWhatsAppStorePath(storePath);
  return ['--store', storePath, '--read-only', '--json', 'auth', 'status'];
}

/** Reads the linked identity without starting a receiver or mutating the provider store. */
export async function readWhatsAppProviderAuthStatus(
  config: WhatsAppConnectionConfig,
  storePath: string,
): Promise<string> {
  await verifyWhatsAppExecutable(config);
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return new Promise((resolve, reject) => {
    execFile(
      config.executablePath,
      providerStatusArguments(storePath),
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: 65536,
        env,
      },
      (error, stdout) => {
        if (error) {
          reject(new FoundationError('WHATSAPP_PROVIDER_STATUS_UNAVAILABLE'));
          return;
        }
        if (typeof stdout !== 'string' || stdout.length === 0 || stdout.length > 65536) {
          reject(new FoundationError('WHATSAPP_PROVIDER_STATUS_INVALID'));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

export function spawnWhatsAppReceiver(
  config: WhatsAppConnectionConfig,
  storePath: string,
  pair: boolean,
): ChildProcessWithoutNullStreams {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  if (pair) env.WACLI_DEVICE_LABEL = whatsappDeviceLabel;
  const child = spawn(
    config.executablePath,
    connectionArguments(storePath, pair, config.receiverStaleThresholdMs),
    {
      shell: false,
      windowsHide: true,
      stdio: 'pipe',
      env,
    },
  );
  ownedReceiverProcesses.add(child);
  return child;
}

const receiverStopWaitMs = 5000;
const ownedReceiverProcesses = new WeakSet<ChildProcessWithoutNullStreams>();

function terminateWindowsReceiverTree(pid: number): Promise<void> {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !win32.isAbsolute(systemRoot))
    return Promise.reject(new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED'));

  return new Promise((resolve, reject) => {
    execFile(
      win32.join(systemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'],
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 65536,
        timeout: receiverStopWaitMs,
      },
      (error) => {
        if (error) {
          reject(new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED'));
          return;
        }
        resolve();
      },
    );
  });
}

/** Stop only a receiver spawned and retained by this service. */
export async function stopWhatsAppReceiver(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const receiverPid = child.pid;
  if (!receiverPid || !ownedReceiverProcesses.has(child))
    throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
  let closed = false;
  const closedPromise = new Promise<void>((resolve) =>
    child.once('close', () => {
      closed = true;
      resolve();
    }),
  );
  const waitForClose = async (timeoutMs: number): Promise<boolean> => {
    if (closed) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        closedPromise.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  if (process.platform === 'win32') {
    try {
      await terminateWindowsReceiverTree(receiverPid);
    } catch (error) {
      // taskkill may report that the PID is gone when the owned receiver exits
      // naturally during the request. Accept that race only after observing
      // this exact ChildProcess close; otherwise keep the stop fail-closed.
      if (!closed && !(await waitForClose(receiverStopWaitMs))) throw error;
    }
  } else if (!child.kill('SIGTERM') && child.exitCode === null && child.signalCode === null)
    throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
  if (!(await waitForClose(receiverStopWaitMs))) {
    if (
      process.platform === 'win32' ||
      (!child.kill('SIGKILL') && child.exitCode === null && child.signalCode === null)
    )
      throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
    if (!(await waitForClose(receiverStopWaitMs)))
      throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
  }
}
