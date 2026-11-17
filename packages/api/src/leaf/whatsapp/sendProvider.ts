import { z } from 'zod';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { basename, isAbsolute, join } from 'node:path';
import { mkdtemp, readFile, realpath, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type {
  WhatsAppResolvedUpload,
  WhatsAppVoiceArtifact,
  WhatsAppVoiceEncoderConfig,
} from './contracts';
import type { WhatsAppBinding } from './types';
import {
  inspectWhatsAppSendUpload,
  verifyWhatsAppVoiceUpload,
  WHATSAPP_VOICE_MIME,
  whatsappVoiceNeedsConversion,
  readWhatsAppUploadBytes,
} from './uploads';
import {
  cleanupWhatsAppVoiceArtifact,
  convertWhatsAppVoice,
  verifyWhatsAppVoiceArtifact,
} from './voice';
import { whatsappRecipientInputSchema, whatsappRecipientIdSchema } from './recipient';
import { FoundationError } from '../foundation/types';

interface WhatsAppApprovalReference {
  kind: 'task' | 'subtask' | 'work_order' | 'unit' | 'resident' | 'group_user';
  groupId: string;
  id: number;
  taskId?: number;
  houseId?: number;
  sourceId: string;
  label: string;
}

type WhatsAppApprovalShape = {
  conversationId: z.ZodType<string>;
  assistantMessageId: z.ZodType<string>;
  text: z.ZodType<string>;
  recipients: z.ZodType<string[]>;
  references: z.ZodType<WhatsAppApprovalReference[]>;
};

const isTrimmedWithoutControlCharacters = (value: string): boolean =>
  value === value.trim() &&
  Array.from(value).every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127;
  });

const replyIdentity = z.string().min(1).max(256).refine(isTrimmedWithoutControlCharacters);
const recipientChatId = whatsappRecipientIdSchema;
const workReference = z
  .object({
    kind: z.enum(['task', 'subtask', 'work_order', 'unit', 'resident', 'group_user']),
    groupId: z
      .string()
      .regex(/^[1-9]\d{0,17}$/)
      .refine((value) => Number.isSafeInteger(Number(value))),
    id: z.number().int().positive().safe(),
    taskId: z.number().int().positive().safe().optional(),
    houseId: z.number().int().positive().safe().optional(),
    sourceId: z.string().min(1).max(256).refine(isTrimmedWithoutControlCharacters),
    label: z.string().min(1).max(512).refine(isTrimmedWithoutControlCharacters),
  })
  .strict();

export const whatsappApprovalInputSchema: z.ZodObject<WhatsAppApprovalShape, 'strict'> = z
  .object({
    conversationId: replyIdentity,
    assistantMessageId: replyIdentity,
    text: z
      .string()
      .min(1)
      .max(65536)
      .refine((value) => !value.includes('\0') && value.trim().length > 0),
    recipients: z
      .array(whatsappRecipientInputSchema)
      .min(1)
      .max(256)
      .refine((value) => new Set(value).size === value.length),
    references: z.array(workReference).max(100),
  })
  .strict();

export const whatsappSendInputSchema: z.ZodType<WhatsAppSendRequest> = z
  .object({
    chatId: whatsappRecipientInputSchema,
    text: z
      .string()
      .max(65536)
      .refine((value) => !value.includes('\0')),
    clientRequestId: z.string().uuid(),
    retryOfRequestId: z.string().uuid().optional(),
    approvedReply: z
      .object({
        approvalId: z.string().uuid(),
        conversationId: replyIdentity,
        assistantMessageId: replyIdentity,
      })
      .strict()
      .optional(),
    replyTo: z
      .object({
        messageId: z
          .string()
          .min(1)
          .max(256)
          .refine(
            (value) =>
              value === value.trim() &&
              Array.from(value).every((character) => character.charCodeAt(0) >= 32),
          ),
        senderId: z
          .string()
          .regex(/^\d+@(?:s\.whatsapp\.net|lid)$/)
          .optional(),
      })
      .strict()
      .optional(),
    mentions: z
      .array(z.string().regex(/^\d+@(?:s\.whatsapp\.net|lid)$/))
      .max(256)
      .refine((values) => new Set(values).size === values.length)
      .optional(),
    attachment: z
      .object({ uploadId: z.string().uuid(), voice: z.literal(true).optional() })
      .strict()
      .optional(),
    forward: z
      .object({
        chatId: z.string().regex(/^\d+(?:-\d+)?@(?:s\.whatsapp\.net|g\.us|lid)$/),
        messageId: z
          .string()
          .min(1)
          .max(256)
          .refine(
            (value) =>
              value === value.trim() &&
              Array.from(value).every(
                (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
              ),
          ),
        confirmed: z.literal(true),
        previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((value) => !value.retryOfRequestId || !value.approvedReply)
  .refine(
    (value) =>
      value.forward !== undefined || value.attachment !== undefined || value.text.trim().length > 0,
  )
  .refine((value) => value.attachment === undefined || !value.mentions?.length)
  .refine(
    (value) =>
      value.approvedReply === undefined ||
      (value.text.trim().length > 0 &&
        value.forward === undefined &&
        value.attachment === undefined &&
        value.replyTo === undefined &&
        value.mentions === undefined),
  )
  .refine((value) => !value.attachment?.voice || (value.text === '' && !value.mentions?.length))
  .refine(
    (value) =>
      value.forward === undefined ||
      (value.text === '' &&
        value.attachment === undefined &&
        value.replyTo === undefined &&
        value.mentions === undefined),
  );

export interface WhatsAppSendAcknowledgement {
  id: string;
  to: string;
  providerHistory: 'stored' | 'failed';
}

export interface WhatsAppSendProvider {
  prepare: (binding: WhatsAppBinding) => Promise<void>;
  deleteForEveryone?: (
    binding: WhatsAppBinding,
    chatId: string,
    messageId: string,
    authorizeImmediatelyBeforeSpawn: () => Promise<void>,
  ) => Promise<void>;
  send: (
    binding: WhatsAppBinding,
    input: WhatsAppSendRequest,
    authorizeImmediatelyBeforeSpawn: (voiceArtifact?: WhatsAppVoiceArtifact) => Promise<void>,
    attachment?: WhatsAppResolvedUpload,
  ) => Promise<WhatsAppSendAcknowledgement>;
}

export interface WhatsAppSendProviderConfig {
  executablePath: string;
  executableSha256: string;
  voiceEncoder?: WhatsAppVoiceEncoderConfig;
  onCleanupFailure?: (code: 'WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED') => void;
  removePinnedFile?: (path: string) => Promise<void>;
  removePinnedDirectory?: (path: string) => Promise<void>;
}

const acknowledgementData = z.object({
  to: z.string().min(1),
  id: z.string().min(1).max(256),
  store_warning: z.string().min(1).optional(),
  file: z
    .object({
      name: z.string().min(1),
      mime_type: z.string().min(1),
      media: z.enum(['image', 'video', 'audio', 'document']),
      ptt: z.enum(['false', 'true']),
    })
    .strict()
    .optional(),
});
const acknowledgement = z
  .object({
    success: z.literal(true),
    error: z.null(),
    data: z.union([
      acknowledgementData.extend({ sent: z.literal(true) }).strict(),
      acknowledgementData
        .extend({ forwarded: z.literal(true), source: z.string().min(1).max(256) })
        .strict(),
    ]),
  })
  .strict();

export function parseWhatsAppSendAcknowledgement(
  stdout: string,
  chatId: string,
  storePath?: string,
  attachment?: WhatsAppResolvedUpload,
  forwardSourceId?: string,
): WhatsAppSendAcknowledgement {
  try {
    const value = acknowledgement.parse(JSON.parse(stdout));
    if (forwardSourceId !== undefined) {
      if (
        !('forwarded' in value.data) ||
        value.data.source !== forwardSourceId ||
        value.data.file !== undefined
      )
        throw new Error('forward acknowledgement mismatch');
    } else if (!('sent' in value.data)) throw new Error('send acknowledgement mismatch');
    if (
      attachment &&
      (value.data.file?.name !==
        (attachment.voice
          ? basename(attachment.derivedVoice?.path ?? attachment.path)
          : attachment.filename) ||
        value.data.file.mime_type !==
          (attachment.voice ? WHATSAPP_VOICE_MIME : attachment.mimeType) ||
        value.data.file.media !== (attachment.voice ? 'audio' : attachment.mediaType) ||
        value.data.file.ptt !== (attachment.voice ? 'true' : 'false'))
    )
      throw new Error('attachment acknowledgement mismatch');
    if (!attachment && value.data.file !== undefined)
      throw new Error('unexpected file acknowledgement');
    if (value.data.id !== value.data.id.trim()) throw new Error('acknowledgement mismatch');
    if (value.data.to !== chatId) {
      // wacli warmupRecipient can return a LID for a requested phone JID (or vice versa).
      // Only the exact account's persisted, unambiguous WhatsApp mapping is evidence.
      const phone = [chatId, value.data.to].find((jid) => /^\d+@s\.whatsapp\.net$/.test(jid));
      const lid = [chatId, value.data.to].find((jid) => /^\d+@lid$/.test(jid));
      if (!phone || !lid || !storePath || !isAbsolute(storePath) || storePath.includes('\0'))
        throw new Error('recipient evidence missing');
      const database = new DatabaseSync(join(storePath, 'session.db'), { readOnly: true });
      try {
        const rows = z
          .array(z.object({ pn: z.string(), lid: z.string() }))
          .parse(
            database
              .prepare('SELECT pn,lid FROM whatsmeow_lid_map WHERE pn=? OR lid=?')
              .all(phone.split('@')[0], lid.split('@')[0]),
          );
        if (
          rows.length !== 1 ||
          `${rows[0].pn}@s.whatsapp.net` !== phone ||
          `${rows[0].lid}@lid` !== lid
        )
          throw new Error('recipient evidence mismatch');
      } finally {
        database.close();
      }
    }
    return {
      id: value.data.id,
      to: chatId,
      providerHistory: value.data.store_warning === undefined ? 'stored' : 'failed',
    };
  } catch {
    throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
  }
}

export function whatsappSendArguments(
  storePath: string,
  input: WhatsAppSendRequest,
  attachment?: WhatsAppResolvedUpload,
  allowSelf = false,
): string[] {
  if (typeof storePath !== 'string' || !isAbsolute(storePath) || storePath.includes('\0'))
    throw new FoundationError('WHATSAPP_SEND_CONFIG_INVALID');
  const parsedInput = whatsappSendInputSchema.safeParse(input);
  if (!parsedInput.success) throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
  input = parsedInput.data;
  if (
    (input.attachment !== undefined) !== (attachment !== undefined) ||
    (attachment && attachment.uploadId !== input.attachment?.uploadId)
  )
    throw new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND');
  if (attachment && Boolean(input.attachment?.voice) !== Boolean(attachment.voice))
    throw new FoundationError('WHATSAPP_VOICE_INPUT_INVALID');
  const prefix = ['--store', storePath, '--json', '--timeout', '45s'];
  if (input.forward)
    return [
      ...prefix,
      'messages',
      'forward',
      '--chat',
      input.forward.chatId,
      '--id',
      input.forward.messageId,
      '--to',
      input.chatId,
    ];
  let command = 'text';
  if (attachment) command = 'file';
  if (attachment?.voice) command = 'voice';
  const args = [...prefix, 'send', command, '--to', input.chatId];
  if (attachment?.voice) {
    const voice = attachment.derivedVoice ?? attachment;
    if (
      voice.mediaType !== 'audio' ||
      !['audio/ogg', 'audio/opus', WHATSAPP_VOICE_MIME].includes(voice.mimeType)
    )
      throw new FoundationError('WHATSAPP_VOICE_TYPE_UNSUPPORTED');
    args.push('--file', voice.path, '--mime', WHATSAPP_VOICE_MIME);
  } else if (attachment)
    args.push(
      '--file',
      attachment.path,
      '--filename',
      attachment.filename,
      '--mime',
      attachment.mimeType,
      '--as',
      fileMediaType(attachment, input.text),
      '--caption',
      input.text,
    );
  else {
    args.push('--message', input.text, '--no-preview');
    if (allowSelf) args.push('--allow-self');
  }
  if (input.replyTo) {
    if (!input.replyTo.senderId) throw new FoundationError('WHATSAPP_REPLY_SOURCE_INVALID');
    args.push('--reply-to', input.replyTo.messageId, '--reply-to-sender', input.replyTo.senderId);
  }
  for (const jid of input.mentions ?? []) args.push('--mention', jid);
  return args;
}

/** wacli audio messages omit captions; document mode preserves an accompanying user text. */
function fileMediaType(
  attachment: WhatsAppResolvedUpload,
  text: string,
): WhatsAppResolvedUpload['mediaType'] {
  return attachment.mediaType === 'audio' && text.length > 0 ? 'document' : attachment.mediaType;
}

/** No shell, inherited account defaults, link-preview fetch, output logging, or retry. */
function run(
  executable: string,
  args: string[],
  timeout: number,
  mediaRoot?: string,
): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  if (mediaRoot) env.WACLI_MEDIA_ROOTS = mediaRoot;
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        env,
      },
      (error, stdout) => {
        if (error) reject(new FoundationError('WHATSAPP_SEND_UNCERTAIN'));
        else resolve(stdout);
      },
    );
  });
}

export function createWhatsAppSendProvider(
  config: WhatsAppSendProviderConfig,
): WhatsAppSendProvider {
  const reportCleanupFailure = (): void => {
    try {
      if (config.onCleanupFailure)
        config.onCleanupFailure('WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED');
      else process.emitWarning('WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED');
    } catch {
      process.emitWarning('WHATSAPP_SEND_EXECUTABLE_CLEANUP_REPORT_FAILED');
    }
  };
  const cleanup = async (path?: string, directory?: string): Promise<boolean> => {
    let failed = false;
    if (path) {
      try {
        await (config.removePinnedFile ?? unlink)(path);
      } catch {
        failed = true;
      }
    }
    if (directory) {
      try {
        await (config.removePinnedDirectory ?? rmdir)(directory);
      } catch {
        failed = true;
      }
    }
    if (failed) reportCleanupFailure();
    return !failed;
  };
  const pin = async (
    binding: WhatsAppBinding,
  ): Promise<{ path: string; cleanup: () => Promise<boolean> }> => {
    if (
      typeof config.executablePath !== 'string' ||
      !isAbsolute(config.executablePath) ||
      !/^[a-fA-F0-9]{64}$/.test(config.executableSha256) ||
      typeof binding.storePath !== 'string' ||
      !isAbsolute(binding.storePath) ||
      binding.storePath.includes('\0')
    )
      throw new FoundationError('WHATSAPP_SEND_CONFIG_INVALID');
    let directory: string | undefined;
    let pinnedPath: string | undefined;
    try {
      const executable = await realpath(config.executablePath);
      if (
        !(await stat(executable)).isFile() ||
        !(await stat(await realpath(binding.storePath))).isDirectory()
      )
        throw new FoundationError('WHATSAPP_SEND_PIN_INVALID');
      const bytes = await readFile(executable);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hash !== config.executableSha256.toLowerCase())
        throw new FoundationError('WHATSAPP_SEND_PIN_INVALID');
      directory = await mkdtemp(join(tmpdir(), 'leaf-whatsapp-exec-'));
      pinnedPath = join(directory, basename(executable));
      await writeFile(pinnedPath, bytes, { flag: 'wx', mode: 0o700 });
      const [privateDirectory, privateFile, privateBytes] = await Promise.all([
        stat(directory),
        stat(pinnedPath),
        readFile(pinnedPath),
      ]);
      if (
        !privateDirectory.isDirectory() ||
        !privateFile.isFile() ||
        createHash('sha256').update(privateBytes).digest('hex') !== hash ||
        (process.platform !== 'win32' &&
          ((privateDirectory.mode & 0o077) !== 0 || (privateFile.mode & 0o077) !== 0))
      )
        throw new FoundationError('WHATSAPP_SEND_PIN_INVALID');
      const version = await run(pinnedPath, ['--version'], 5000);
      if (!/^wacli (?:version )?v?0\.20\.0(?:\s|$)/.test(version.trim()))
        throw new FoundationError('WHATSAPP_SEND_PIN_INVALID');
      const path = pinnedPath;
      const root = directory;
      return {
        path,
        cleanup: () => cleanup(path, root),
      };
    } catch (error) {
      await cleanup(pinnedPath, directory);
      if (error instanceof FoundationError && error.code !== 'WHATSAPP_SEND_UNCERTAIN') throw error;
      throw new FoundationError('WHATSAPP_SEND_PIN_INVALID');
    }
  };
  return {
    prepare: async (binding) => {
      const pinned = await pin(binding);
      if (!(await pinned.cleanup()))
        throw new FoundationError('WHATSAPP_SEND_EXECUTABLE_CLEANUP_FAILED');
    },
    async deleteForEveryone(binding, chatId, messageId, authorizeImmediatelyBeforeSpawn) {
      if (!recipientChatId.safeParse(chatId).success || !replyIdentity.safeParse(messageId).success)
        throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
      const pinned = await pin(binding);
      try {
        const path = await realpath(binding.storePath);
        await authorizeImmediatelyBeforeSpawn();
        const stdout = await run(
          pinned.path,
          ['--store', path, '--json', 'messages', 'delete', '--chat', chatId, '--id', messageId],
          55000,
        );
        const receipt = z
          .object({
            success: z.literal(true),
            error: z.null(),
            data: z.object({
              revoked: z.literal(true),
              to: z.string(),
              target: z.string(),
              id: z.string().min(1),
            }),
          })
          .safeParse(JSON.parse(stdout));
        if (
          !receipt.success ||
          receipt.data.data.to !== chatId ||
          receipt.data.data.target !== messageId
        )
          throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
      } catch (error) {
        if (error instanceof FoundationError) throw error;
        throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
      } finally {
        await pinned.cleanup();
      }
    },
    async send(binding, input, authorizeImmediatelyBeforeSpawn, attachment) {
      const parsedInput = whatsappSendInputSchema.safeParse(input);
      if (!parsedInput.success) throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
      input = parsedInput.data;
      if (
        (input.attachment !== undefined) !== (attachment !== undefined) ||
        (attachment && attachment.uploadId !== input.attachment?.uploadId)
      )
        throw new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND');
      if (
        attachment &&
        (attachment.derivedVoice !== undefined ||
          Boolean(attachment.voice) !== Boolean(input.attachment?.voice))
      )
        throw new FoundationError('WHATSAPP_VOICE_INPUT_INVALID');
      const pinned = await pin(binding);
      try {
        const path = await realpath(binding.storePath);
        if (attachment) {
          const evidence = await inspectWhatsAppSendUpload(
            attachment.stagingRoot,
            attachment.uploadId,
            attachment.detectFileType,
          );
          if (
            evidence.sha256 !== attachment.sha256 ||
            evidence.byteLength !== attachment.byteLength ||
            evidence.mimeType !== attachment.mimeType ||
            evidence.path !== attachment.path
          )
            throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
        }
        let derived: WhatsAppVoiceArtifact | undefined;
        try {
          if (attachment?.voice) {
            if (whatsappVoiceNeedsConversion(attachment))
              derived = await convertWhatsAppVoice(
                binding,
                input.clientRequestId,
                attachment,
                config.voiceEncoder,
              );
            else await verifyWhatsAppVoiceUpload(attachment);
          }
          const resolved =
            attachment && derived ? { ...attachment, derivedVoice: derived } : attachment;
          let linkedJid: string;
          try {
            const status = z
              .object({
                success: z.literal(true),
                data: z.object({ authenticated: z.literal(true), linked_jid: z.string().min(1) }),
              })
              .parse(
                JSON.parse(
                  await run(
                    pinned.path,
                    ['--store', path, '--read-only', '--json', 'auth', 'status'],
                    5000,
                  ),
                ),
              );
            linkedJid = status.data.linked_jid;
          } catch {
            throw new FoundationError('WHATSAPP_SEND_IDENTITY_UNAVAILABLE');
          }
          const args = whatsappSendArguments(
            path,
            input,
            resolved,
            !attachment && !input.forward && input.chatId === linkedJid,
          );
          if (derived) await verifyWhatsAppVoiceArtifact(derived);
          await authorizeImmediatelyBeforeSpawn(derived);
          if (attachment?.voice) await readWhatsAppUploadBytes(attachment);
          if (derived) await verifyWhatsAppVoiceArtifact(derived);
          const stdout = await run(
            pinned.path,
            args,
            55000,
            derived?.directory ?? attachment?.directory,
          );
          return parseWhatsAppSendAcknowledgement(
            stdout,
            input.chatId,
            path,
            resolved ? { ...resolved, mediaType: fileMediaType(resolved, input.text) } : undefined,
            input.forward?.messageId,
          );
        } finally {
          if (derived) await cleanupWhatsAppVoiceArtifact(derived);
        }
      } finally {
        await pinned.cleanup();
      }
    },
  };
}
