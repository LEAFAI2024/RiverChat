import path from 'path';
import axios from 'axios';
import { createHash } from 'crypto';
import { randomUUID } from 'crypto';
import { tenantStorage } from '@librechat/data-schemas';
import type { OnlyOfficeSessionRecord } from './http';
import type { ServerRequest } from '~/types';
import { applySSRFSafeAgentIfDirect } from '~/auth/agent';
import { getStorageMetadata } from '~/storage/metadata';
import { resolveDownloadPath } from '~/storage/path';

interface StoredOfficeFile {
  file_id: string;
  user: string;
  tenantId?: string;
  conversationId?: string;
  updatedAt?: Date;
  bytes: number;
  filename: string;
  filepath: string;
  source: string;
  type: string;
  storageKey?: string;
  storageRegion?: string;
}

interface StorageStrategy {
  getDownloadStream?: (request: ServerRequest, path: string) => Promise<NodeJS.ReadableStream>;
  saveBuffer?: (input: {
    userId: string;
    buffer: Buffer;
    fileName: string;
    basePath: string;
    tenantId?: string;
  }) => Promise<string>;
}

export interface OnlyOfficeStorageDependencies {
  findFileById: (
    fileId: string,
    filter: Record<string, unknown>,
  ) => Promise<StoredOfficeFile | null>;
  createFile: (record: Record<string, unknown>, disableTTL: boolean) => Promise<unknown>;
  getStrategyFunctions: (source: string) => StorageStrategy;
  getFileStrategy: (request: ServerRequest) => string;
  readFilexSource?: (request: ServerRequest, session: OnlyOfficeSessionRecord) => Promise<Buffer>;
}

interface OnlyOfficeStorage {
  readSource: (request: ServerRequest, session: OnlyOfficeSessionRecord) => Promise<Buffer>;
  fetchEditedFile: typeof fetchEditedFile;
  saveEditedCopy: (
    request: ServerRequest,
    session: OnlyOfficeSessionRecord,
    buffer: Buffer,
    complete: boolean,
  ) => Promise<{ fileId: string }>;
}

const OFFICE_MIME_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

async function streamToBuffer(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new Error('ONLYOFFICE_FILE_TOO_LARGE');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

export function resolveOnlyOfficeDownloadUrl(
  callbackUrl: string,
  documentServerUrl: string,
  documentServerInternalUrl?: string,
): string {
  const callback = new URL(callbackUrl);
  const publicServer = new URL(documentServerUrl);
  if (callback.origin !== publicServer.origin || !['http:', 'https:'].includes(callback.protocol)) {
    throw new Error('ONLYOFFICE_CALLBACK_URL_INVALID');
  }
  const downloadServer = documentServerInternalUrl
    ? new URL(documentServerInternalUrl)
    : publicServer;
  if (
    !['http:', 'https:'].includes(downloadServer.protocol) ||
    downloadServer.username ||
    downloadServer.password
  ) {
    throw new Error('ONLYOFFICE_INTERNAL_URL_INVALID');
  }
  return new URL(`${callback.pathname}${callback.search}`, downloadServer).toString();
}

function sessionFileFilter(session: OnlyOfficeSessionRecord): Record<string, unknown> {
  return {
    user: session.userId,
    context: 'message_attachment',
    $or: [{ conversationId: session.conversationId }, { conversationId: null }],
    ...(session.tenantId ? { tenantId: session.tenantId } : {}),
  };
}

async function fetchEditedFile(
  url: string,
  maxBytes: number,
  documentServerUrl: string,
  documentServerInternalUrl?: string,
): Promise<Buffer> {
  const downloadUrl = resolveOnlyOfficeDownloadUrl(
    url,
    documentServerUrl,
    documentServerInternalUrl,
  );
  const downloadTarget = new URL(downloadUrl);
  const host = downloadTarget.hostname.replace(/^\[|\]$/g, '');
  const port = downloadTarget.port || (downloadTarget.protocol === 'https:' ? '443' : '80');
  const requestConfig = applySSRFSafeAgentIfDirect(
    {
      responseType: 'arraybuffer',
      timeout: 30_000,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
    },
    downloadTarget.toString(),
    [`${host}:${port}`],
  );
  const response = await axios.get(downloadTarget.toString(), requestConfig);
  const buffer = Buffer.from(response.data);
  if (buffer.length > maxBytes) throw new Error('ONLYOFFICE_FILE_TOO_LARGE');
  return buffer;
}

export function createOnlyOfficeStorage(deps: OnlyOfficeStorageDependencies): OnlyOfficeStorage {
  return {
    readSource: async (request: ServerRequest, session: OnlyOfficeSessionRecord) => {
      if (session.sourceKind === 'filex') {
        if (!deps.readFilexSource) throw new Error('ONLYOFFICE_SOURCE_UNAVAILABLE');
        const buffer = await deps.readFilexSource(request, session);
        if (
          buffer.length !== session.sourceBytes ||
          (session.sourceSha256 &&
            createHash('sha256').update(buffer).digest('hex') !== session.sourceSha256)
        ) {
          throw new Error('ONLYOFFICE_SOURCE_REVISION_CHANGED');
        }
        return buffer;
      }
      const file = await deps.findFileById(session.sourceFileId, sessionFileFilter(session));
      if (
        !file ||
        !file.updatedAt ||
        file.updatedAt.getTime() !== session.sourceUpdatedAt.getTime() ||
        file.bytes !== session.sourceBytes
      ) {
        throw new Error('ONLYOFFICE_SOURCE_REVISION_CHANGED');
      }
      const { getDownloadStream } = deps.getStrategyFunctions(file.source);
      if (!getDownloadStream) throw new Error('ONLYOFFICE_SOURCE_UNAVAILABLE');
      const stream = await getDownloadStream(request, resolveDownloadPath(file));
      return streamToBuffer(stream, session.sourceBytes);
    },
    fetchEditedFile,
    saveEditedCopy: async (
      request: ServerRequest,
      session: OnlyOfficeSessionRecord,
      buffer: Buffer,
      complete: boolean,
    ) => {
      const extension = path.extname(session.sourceFilename).toLowerCase().slice(1);
      const contentType = OFFICE_MIME_TYPES[extension];
      const source = deps.getFileStrategy(request);
      const { saveBuffer } = deps.getStrategyFunctions(source);
      if (!saveBuffer || !contentType) throw new Error('ONLYOFFICE_STORAGE_UNAVAILABLE');
      const fileId = randomUUID();
      const filename = `Edited ${path.basename(session.sourceFilename)}`;
      const filepath = await saveBuffer({
        userId: session.userId,
        buffer,
        fileName: `${fileId}__${filename}`,
        basePath: 'uploads',
        tenantId: session.tenantId,
      });
      const storageMetadata = getStorageMetadata({ filepath, source });
      const createEditedFile = async () =>
        deps.createFile(
          {
            file_id: fileId,
            user: session.userId,
            tenantId: session.tenantId,
            conversationId: session.conversationId,
            filename,
            filepath,
            ...storageMetadata,
            source,
            bytes: buffer.length,
            type: contentType,
            object: 'file',
            context: 'message_attachment',
            metadata: { onlyOfficeSourceFileId: session.sourceFileId },
          },
          complete,
        );
      // Document Server callbacks authenticate the session, not a RiverChat user request.
      const savedFile = session.tenantId
        ? await tenantStorage.run(
            {
              ...tenantStorage.getStore(),
              tenantId: session.tenantId,
              userId: session.userId,
              nativeDataScope: { kind: 'tenant', tenantId: session.tenantId },
            },
            createEditedFile,
          )
        : await createEditedFile();
      if (!savedFile) throw new Error('ONLYOFFICE_FILE_SAVE_FAILED');
      return { fileId };
    },
  };
}
