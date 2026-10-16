import { z } from 'zod';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { FoundationError } from '../foundation/types';

export interface WhatsAppConnectionConfig {
  executablePath: string;
  executableSha256: string;
  storeRoot: string;
  maxReceivers: number;
}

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
}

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

export function connectionArguments(storePath: string, pair: boolean): string[] {
  assertWhatsAppStorePath(storePath);
  return [
    '--store',
    storePath,
    '--events',
    ...(pair
      ? ['auth', '--follow']
      : [
          'sync',
          '--follow',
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
  return spawn(config.executablePath, connectionArguments(storePath, pair), {
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
    env,
  });
}

/** Terminate only the server-owned CLI process tree; never uses a shell or process-name kill. */
export async function stopWhatsAppReceiver(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (!child.pid) throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot || !isAbsolute(systemRoot))
      throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
    await new Promise<void>((resolve, reject) => {
      execFile(
        join(systemRoot, 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 },
        (error) => {
          if (error && child.exitCode === null && child.signalCode === null)
            reject(new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED'));
          else resolve();
        },
      );
    });
  } else if (!child.kill('SIGTERM')) {
    throw new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED');
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED')),
          5000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
