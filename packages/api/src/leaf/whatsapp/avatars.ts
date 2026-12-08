import { z } from 'zod';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  lstat,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { whatsappChatJidRegex } from './identifiers';

const targetId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/);
const maxTargets = 50;
const nonProfileChatId = /^(?:(?:status|[0-9]+(?:-[0-9]+)?)@broadcast|[0-9]+@newsletter)$/;
const maxImageBytes = 1024 * 1024;
const refreshMs = 3 * 24 * 60 * 60 * 1000;
const metadataSchema = z
  .object({
    jid: targetId,
    id: z.string().max(256).optional(),
    url: z.string().url().max(4096).optional(),
    unchanged: z.boolean().optional(),
  })
  .passthrough();
const cacheSchema = z
  .object({
    version: z.literal(1),
    chatId: targetId,
    fetchedAt: z.number().int().nonnegative().safe(),
    pictureId: z.string().max(256).optional(),
    errorCode: z.literal('WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING').optional(),
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
    image: z
      .string()
      .max(Math.ceil((maxImageBytes * 4) / 3))
      .regex(/^[A-Za-z0-9+/]+=*$/)
      .optional(),
  })
  .strict()
  .refine((entry) => (entry.image === undefined) === (entry.mimeType === undefined));

export interface WhatsAppAvatarConfig {
  executablePath: string;
  executableSha256: string;
}

export interface WhatsAppAvatar {
  chatId: string;
  dataUrl?: string;
  errorCode?: 'WHATSAPP_AVATAR_JID_UNSUPPORTED' | 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING';
}

type PictureTarget = { jid: string; existingId?: string };
type CacheEntry = z.infer<typeof cacheSchema>;
const activeBatches = new Map<string, Promise<WhatsAppAvatar[]>>();

class MissingProfilePictureError extends Error {
  constructor(readonly chatId: string) {
    super('WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING');
  }
}

function digest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function runBatch(
  executable: string,
  storePath: string,
  targets: readonly PictureTarget[],
): Promise<string> {
  const args = ['--store', storePath, '--json', 'profile', 'picture-info-batch'];
  for (const target of targets) {
    args.push('--jid', target.jid, '--existing-id', target.existingId ?? '');
  }
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 180000,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        env,
      },
      (error, stdout) => {
        if (typeof stdout !== 'string' || stdout.length > 1024 * 1024)
          reject(new FoundationError('WHATSAPP_AVATAR_PROVIDER_FAILED'));
        else if (error) {
          let response: unknown;
          try {
            response = JSON.parse(stdout);
          } catch {
            reject(new FoundationError('WHATSAPP_AVATAR_PROVIDER_FAILED'));
            return;
          }
          const parsed = z
            .object({ success: z.literal(false), error: z.string() })
            .passthrough()
            .safeParse(response);
          const match = parsed.success
            ? /^get profile picture info for ([^:]+): (?:that user or group does not have a profile picture|the user has hidden their profile picture from you)$/.exec(
                parsed.data.error,
              )
            : null;
          const failedJid = match?.[1];
          if (failedJid && targets.some((target) => target.jid === failedJid))
            reject(new MissingProfilePictureError(failedJid));
          else reject(new FoundationError('WHATSAPP_AVATAR_PROVIDER_FAILED'));
        } else resolve(stdout);
      },
    );
  });
}

async function readProfilePictureInfo(
  config: WhatsAppAvatarConfig,
  binding: WhatsAppBinding,
  targets: readonly PictureTarget[],
): Promise<z.infer<typeof metadataSchema>[]> {
  if (
    !/^[a-fA-F0-9]{64}$/.test(config.executableSha256) ||
    targets.length === 0 ||
    targets.length > maxTargets
  )
    throw new FoundationError('WHATSAPP_AVATAR_CONFIG_INVALID');
  try {
    const executable = await realpath(config.executablePath);
    if (!(await stat(executable)).isFile()) throw new Error();
    if (digest(await readFile(executable)) !== config.executableSha256.toLowerCase())
      throw new Error();
    const version = await new Promise<string>((resolve, reject) => {
      execFile(
        executable,
        ['--version'],
        { shell: false, windowsHide: true, encoding: 'utf8', timeout: 5000, maxBuffer: 65536 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    });
    if (!/^wacli (?:version )?v?0\.20\.0(?:\s|$)/.test(version.trim())) throw new Error();
    const stdout = await runBatch(executable, binding.storePath, targets);
    let value: unknown = JSON.parse(stdout);
    for (let depth = 0; depth < 3; depth++) {
      const envelope = z.record(z.unknown()).safeParse(value);
      if (!envelope.success) break;
      if (envelope.data.success === false) throw new Error();
      if (Array.isArray(envelope.data.items)) break;
      if (envelope.data.data === undefined) break;
      value = envelope.data.data;
    }
    const parsed = z.object({ items: z.array(metadataSchema).max(maxTargets) }).safeParse(value);
    if (!parsed.success || parsed.data.items.length !== targets.length) throw new Error();
    for (let i = 0; i < targets.length; i++)
      if (parsed.data.items[i].jid !== targets[i].jid) throw new Error();
    return parsed.data.items;
  } catch (error) {
    if (error instanceof FoundationError || error instanceof MissingProfilePictureError)
      throw error;
    throw new FoundationError('WHATSAPP_AVATAR_PROVIDER_FAILED');
  }
}

function allowedPictureUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FoundationError('WHATSAPP_AVATAR_SOURCE_INVALID');
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    (url.port !== '' && url.port !== '443') ||
    url.username !== '' ||
    url.password !== '' ||
    !(host === 'whatsapp.net' || host.endsWith('.whatsapp.net'))
  )
    throw new FoundationError('WHATSAPP_AVATAR_SOURCE_INVALID');
  return url;
}

async function downloadPicture(
  raw: string,
): Promise<{ mimeType: CacheEntry['mimeType']; image: string }> {
  let url = allowedPictureUrl(raw);
  let response: Response | undefined;
  for (let redirects = 0; redirects <= 2; redirects++) {
    try {
      response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    } catch {
      throw new FoundationError('WHATSAPP_AVATAR_DOWNLOAD_FAILED');
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('location');
    if (!location || redirects === 2) throw new FoundationError('WHATSAPP_AVATAR_DOWNLOAD_FAILED');
    try {
      url = allowedPictureUrl(new URL(location, url).toString());
    } catch {
      throw new FoundationError('WHATSAPP_AVATAR_SOURCE_INVALID');
    }
  }
  if (!response?.ok || !response.body) throw new FoundationError('WHATSAPP_AVATAR_DOWNLOAD_FAILED');
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxImageBytes)
    throw new FoundationError('WHATSAPP_AVATAR_IMAGE_INVALID');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxImageBytes) throw new FoundationError('WHATSAPP_AVATAR_IMAGE_INVALID');
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, length);
  const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  let signature: 'image/jpeg' | 'image/png' | 'image/webp' | undefined;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    signature = 'image/jpeg';
  else if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    signature = 'image/png';
  else if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    signature = 'image/webp';
  if (!signature || mime !== signature) throw new FoundationError('WHATSAPP_AVATAR_IMAGE_INVALID');
  return { mimeType: signature, image: bytes.toString('base64') };
}

async function cacheDirectory(storePath: string): Promise<string> {
  let root: string;
  try {
    root = await realpath(storePath);
  } catch {
    throw new FoundationError('WHATSAPP_AVATAR_STORE_UNAVAILABLE');
  }
  const directory = join(root, '.leaf-avatar-cache');
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      throw new FoundationError('WHATSAPP_AVATAR_CACHE_FAILED');
  }
  try {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error();
    const canonical = await realpath(directory);
    if (canonical !== directory) throw new Error();
  } catch {
    throw new FoundationError('WHATSAPP_AVATAR_CACHE_FAILED');
  }
  return directory;
}

function cachePath(directory: string, chatId: string): string {
  return join(directory, `${digest(chatId)}.json`);
}

async function readCache(filename: string, chatId: string): Promise<CacheEntry | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new FoundationError('WHATSAPP_AVATAR_CACHE_FAILED');
  }
  if (bytes.length > 2 * maxImageBytes) throw new FoundationError('WHATSAPP_AVATAR_CACHE_INVALID');
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new FoundationError('WHATSAPP_AVATAR_CACHE_INVALID');
  }
  const parsed = cacheSchema.safeParse(raw);
  if (!parsed.success || parsed.data.chatId !== chatId)
    throw new FoundationError('WHATSAPP_AVATAR_CACHE_INVALID');
  if (parsed.data.image && Buffer.from(parsed.data.image, 'base64').length > maxImageBytes)
    throw new FoundationError('WHATSAPP_AVATAR_CACHE_INVALID');
  return parsed.data;
}

async function writeCache(directory: string, entry: CacheEntry): Promise<void> {
  const filename = cachePath(directory, entry.chatId);
  const temporary = join(directory, `${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
    await rename(temporary, filename);
  } catch {
    try {
      await unlink(temporary);
    } catch {
      // The write failure is reported below; a missing temp file is expected after rename.
    }
    throw new FoundationError('WHATSAPP_AVATAR_CACHE_FAILED');
  }
}

async function loadBatch(
  config: WhatsAppAvatarConfig,
  binding: WhatsAppBinding,
  chatIds: readonly string[],
): Promise<WhatsAppAvatar[]> {
  const directory = await cacheDirectory(binding.storePath);
  const now = Date.now();
  const entries = new Map<string, CacheEntry | undefined>();
  for (const chatId of chatIds)
    entries.set(chatId, await readCache(cachePath(directory, chatId), chatId));
  const stale = chatIds.filter((chatId) => {
    const entry = entries.get(chatId);
    return !entry || now - entry.fetchedAt >= refreshMs;
  });
  for (let offset = 0; offset < stale.length; offset += maxTargets) {
    const batch = stale.slice(offset, offset + maxTargets);
    const targets = batch.map((jid) => ({ jid, existingId: entries.get(jid)?.pictureId }));
    const pending = [...targets];
    const missing = new Set<string>();
    let metadata: z.infer<typeof metadataSchema>[] = [];
    while (pending.length > 0) {
      try {
        metadata = await readProfilePictureInfo(config, binding, pending);
        break;
      } catch (error) {
        if (!(error instanceof MissingProfilePictureError)) throw error;
        const index = pending.findIndex((target) => target.jid === error.chatId);
        if (index < 0) throw new FoundationError('WHATSAPP_AVATAR_RESPONSE_INVALID');
        missing.add(error.chatId);
        pending.splice(index, 1);
      }
    }
    const byId = new Map(metadata.map((item) => [item.jid, item]));
    for (let i = 0; i < batch.length; i++) {
      const chatId = batch[i];
      const current = entries.get(chatId);
      const item = byId.get(chatId);
      if (!item && !missing.has(chatId))
        throw new FoundationError('WHATSAPP_AVATAR_RESPONSE_INVALID');
      let next: CacheEntry;
      if (item?.unchanged) {
        if (!current) throw new FoundationError('WHATSAPP_AVATAR_RESPONSE_INVALID');
        next = { ...current, fetchedAt: now };
      } else if (item?.url) {
        const picture = await downloadPicture(item.url);
        next = {
          version: 1,
          chatId,
          fetchedAt: now,
          ...(item?.id ? { pictureId: item.id } : {}),
          ...picture,
        };
      } else {
        next = {
          version: 1,
          chatId,
          fetchedAt: now,
          ...(item?.id ? { pictureId: item.id } : {}),
          ...(missing.has(chatId)
            ? { errorCode: 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING' as const }
            : {}),
        };
      }
      await writeCache(directory, next);
      entries.set(chatId, next);
    }
  }
  return chatIds.map((chatId) => {
    const entry = entries.get(chatId);
    return {
      chatId,
      ...(entry?.errorCode ? { errorCode: entry.errorCode } : {}),
      ...(entry?.image && entry.mimeType
        ? { dataUrl: `data:${entry.mimeType};base64,${entry.image}` }
        : {}),
    };
  });
}

export async function readWhatsAppAvatars(
  config: WhatsAppAvatarConfig,
  binding: WhatsAppBinding,
  requestedIds: readonly string[],
): Promise<WhatsAppAvatar[]> {
  if (
    requestedIds.length < 1 ||
    requestedIds.length > 50 ||
    requestedIds.some(
      (id) =>
        id.length > 256 ||
        id !== id.trim() ||
        id.includes('\0') ||
        (!whatsappChatJidRegex.test(id) && !nonProfileChatId.test(id)),
    ) ||
    new Set(requestedIds).size !== requestedIds.length
  )
    throw new FoundationError('WHATSAPP_AVATAR_INPUT_INVALID');
  const storePath = await realpath(binding.storePath).catch(() => '');
  if (!storePath) throw new FoundationError('WHATSAPP_AVATAR_STORE_UNAVAILABLE');
  const key = JSON.stringify([binding.tenantId, binding.accountId, storePath, requestedIds]);
  const active = activeBatches.get(key);
  if (active) return active;
  const supported = requestedIds.filter((id) => targetId.safeParse(id).success);
  const batch = (async () => {
    const supportedItems = supported.length ? await loadBatch(config, binding, supported) : [];
    const byId = new Map(supportedItems.map((item) => [item.chatId, item]));
    return requestedIds.map(
      (chatId) =>
        byId.get(chatId) ?? {
          chatId,
          errorCode: 'WHATSAPP_AVATAR_JID_UNSUPPORTED' as const,
        },
    );
  })().finally(() => activeBatches.delete(key));
  activeBatches.set(key, batch);
  return batch;
}
