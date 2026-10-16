import { z } from 'zod';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { lstat, mkdtemp, open, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import type { WhatsAppUploadEvidence } from './uploadSecurity';
import type { WhatsAppBinding } from './types';
import type { WhatsAppResolvedUpload } from './uploads';
import { whatsappUploadDirectory, WHATSAPP_UPLOAD_MAX_BYTES } from './uploadSecurity';
import {
  readWhatsAppUploadBytes,
  validateWhatsAppVoiceBytes,
  whatsappVoiceNeedsConversion,
  WHATSAPP_VOICE_MIME,
} from './uploads';
import { FoundationError } from '../foundation/types';

export interface WhatsAppVoiceEncoderConfig {
  executablePath: string;
  executableSha256: string;
  /** Conversion deadline only: 30 seconds when omitted, maximum 60 seconds. */
  timeoutMs?: number;
}

export interface WhatsAppVoiceArtifact extends WhatsAppUploadEvidence {
  tenantId: string;
  riverUserId: string;
  accountId: string;
  uploadId: string;
  clientRequestId: string;
  stagingRoot: string;
  sourceSha256: string;
  sourceByteLength: number;
  encoderSha256: string;
}

const configSchema = z
  .object({
    executablePath: z
      .string()
      .min(1)
      .refine((value) => isAbsolute(value) && value === value.trim() && !value.includes('\0')),
    executableSha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
    timeoutMs: z.number().int().min(1).max(60000).optional(),
  })
  .strict();

function samePath(first: string, second: string): boolean {
  return process.platform === 'win32'
    ? first.toLowerCase() === second.toLowerCase()
    : first === second;
}

async function encoderPath(config: WhatsAppVoiceEncoderConfig | undefined): Promise<string> {
  if (config === undefined) throw new FoundationError('WHATSAPP_VOICE_ENCODER_NOT_CONFIGURED');
  if (!configSchema.safeParse(config).success)
    throw new FoundationError('WHATSAPP_VOICE_ENCODER_CONFIG_INVALID');
  try {
    const path = await realpath(config.executablePath);
    if (
      !(await lstat(path)).isFile() ||
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex') !== config.executableSha256.toLowerCase()
    )
      throw new FoundationError('WHATSAPP_VOICE_ENCODER_PIN_INVALID');
    return path;
  } catch {
    throw new FoundationError('WHATSAPP_VOICE_ENCODER_PIN_INVALID');
  }
}

export function whatsappVoiceConversionArguments(sourcePath: string, mimeType: string): string[] {
  if (!isAbsolute(sourcePath) || sourcePath.includes('\0'))
    throw new FoundationError('WHATSAPP_VOICE_PATH_UNSAFE');
  const webm = mimeType === 'audio/webm' || mimeType === 'video/webm';
  if (!webm && mimeType !== 'audio/mp4' && mimeType !== 'video/mp4')
    throw new FoundationError('WHATSAPP_VOICE_TYPE_UNSUPPORTED');
  return [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-xerror',
    '-max_error_rate',
    '0',
    '-abort_on',
    'empty_output',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    webm ? 'matroska,webm' : 'mov',
    ...(!webm ? ['-enable_drefs', '0'] : []),
    '-err_detect',
    'explode',
    '-i',
    sourcePath,
    '-map',
    '0:a:0',
    '-vn',
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-threads',
    '1',
    '-c:a',
    'libopus',
    '-application',
    'voip',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-f',
    'ogg',
    'pipe:1',
  ];
}

function encode(executable: string, args: string[], timeout: number): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        shell: false,
        windowsHide: true,
        encoding: 'buffer',
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: WHATSAPP_UPLOAD_MAX_BYTES,
        env,
      },
      (error, output) => {
        if (!error) {
          resolve(output);
          return;
        }
        let code = 'WHATSAPP_VOICE_CONVERSION_FAILED';
        if (error.killed) code = 'WHATSAPP_VOICE_CONVERSION_TIMEOUT';
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          code = 'WHATSAPP_VOICE_OUTPUT_TOO_LARGE';
        reject(new FoundationError(code));
      },
    );
  });
}

async function cleanupJob(parent: string, directory: string, requestId: string): Promise<void> {
  try {
    if (
      !samePath(dirname(directory), parent) ||
      !basename(directory).startsWith(`voice-${requestId}-`)
    )
      throw new FoundationError('WHATSAPP_VOICE_PATH_UNSAFE');
    const info = await lstat(directory);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      !samePath(await realpath(directory), directory)
    )
      throw new FoundationError('WHATSAPP_VOICE_PATH_UNSAFE');
    for (const name of ['source', 'voice.ogg']) {
      const path = join(directory, name);
      try {
        const file = await lstat(path);
        if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1)
          throw new FoundationError('WHATSAPP_VOICE_PATH_UNSAFE');
        await unlink(path);
      } catch (error) {
        // Native fs errors may originate in a different VM realm (including isolated test runners).
        if (!(
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'ENOENT'
        ))
          throw error;
      }
    }
    await rmdir(directory);
  } catch {
    throw new FoundationError('WHATSAPP_VOICE_CLEANUP_FAILED');
  }
}

/** Snapshot only the receipt's fixed payload; no browser path, PATH lookup, network input, or source overwrite. */
export async function convertWhatsAppVoice(
  binding: WhatsAppBinding,
  requestId: string,
  original: WhatsAppResolvedUpload,
  config: WhatsAppVoiceEncoderConfig | undefined,
): Promise<WhatsAppVoiceArtifact> {
  if (
    !z.string().uuid().safeParse(requestId).success ||
    !z.string().uuid().safeParse(binding.accountId).success ||
    ![binding.tenantId, binding.riverUserId].every(
      (value) => typeof value === 'string' && value.length > 0 && value === value.trim(),
    )
  )
    throw new FoundationError('WHATSAPP_VOICE_INPUT_INVALID');
  if (!original.voice || !whatsappVoiceNeedsConversion(original))
    throw new FoundationError('WHATSAPP_VOICE_TYPE_UNSUPPORTED');
  const parent = await whatsappUploadDirectory(original.stagingRoot, original.uploadId);
  if (!samePath(original.path, join(parent, 'payload')) || !samePath(original.directory, parent))
    throw new FoundationError('WHATSAPP_VOICE_PATH_UNSAFE');
  if (config === undefined) throw new FoundationError('WHATSAPP_VOICE_ENCODER_NOT_CONFIGURED');
  await encoderPath(config);
  const sourceBytes = await readWhatsAppUploadBytes(original);
  const directory = await mkdtemp(join(parent, `voice-${requestId}-`));
  try {
    const sourcePath = join(directory, 'source');
    const handle = await open(sourcePath, 'wx', 0o600);
    try {
      await handle.writeFile(sourceBytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const bytes = await encode(
      // Recheck the exact binary pin after staging, immediately before launching the encoder.
      await encoderPath(config),
      whatsappVoiceConversionArguments(sourcePath, original.mimeType),
      config.timeoutMs ?? 30000,
    );
    if (bytes.length === 0 || bytes.length > WHATSAPP_UPLOAD_MAX_BYTES)
      throw new FoundationError('WHATSAPP_VOICE_OUTPUT_TOO_LARGE');
    validateWhatsAppVoiceBytes(bytes);
    await readWhatsAppUploadBytes(original);
    const path = join(directory, 'voice.ogg');
    const output = await open(path, 'wx', 0o600);
    try {
      await output.writeFile(bytes);
      await output.sync();
    } finally {
      await output.close();
    }
    await unlink(sourcePath);
    const artifact: WhatsAppVoiceArtifact = {
      path,
      directory,
      byteLength: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      mimeType: WHATSAPP_VOICE_MIME,
      mediaType: 'audio',
      stagingRoot: original.stagingRoot,
      tenantId: binding.tenantId,
      riverUserId: binding.riverUserId,
      accountId: binding.accountId,
      uploadId: original.uploadId,
      clientRequestId: requestId,
      sourceSha256: original.sha256,
      sourceByteLength: original.byteLength,
      encoderSha256: config.executableSha256.toLowerCase(),
    };
    await verifyWhatsAppVoiceArtifact(artifact);
    return artifact;
  } catch (error) {
    await cleanupJob(parent, directory, requestId);
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_VOICE_CONVERSION_FAILED');
  }
}

export async function verifyWhatsAppVoiceArtifact(artifact: WhatsAppVoiceArtifact): Promise<void> {
  if (
    !z.string().uuid().safeParse(artifact.clientRequestId).success ||
    artifact.mimeType !== WHATSAPP_VOICE_MIME ||
    artifact.mediaType !== 'audio'
  )
    throw new FoundationError('WHATSAPP_VOICE_DERIVATION_INVALID');
  const parent = await whatsappUploadDirectory(artifact.stagingRoot, artifact.uploadId);
  const info = await lstat(artifact.directory);
  if (
    !samePath(dirname(artifact.directory), parent) ||
    !basename(artifact.directory).startsWith(`voice-${artifact.clientRequestId}-`) ||
    !samePath(artifact.path, join(artifact.directory, 'voice.ogg')) ||
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    !samePath(await realpath(artifact.directory), artifact.directory)
  )
    throw new FoundationError('WHATSAPP_VOICE_PATH_UNSAFE');
  validateWhatsAppVoiceBytes(await readWhatsAppUploadBytes(artifact));
}

export async function cleanupWhatsAppVoiceArtifact(artifact: WhatsAppVoiceArtifact): Promise<void> {
  try {
    const parent = await whatsappUploadDirectory(artifact.stagingRoot, artifact.uploadId);
    await cleanupJob(parent, artifact.directory, artifact.clientRequestId);
  } catch {
    throw new FoundationError('WHATSAPP_VOICE_CLEANUP_FAILED');
  }
}
