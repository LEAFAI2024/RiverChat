import { randomUUID } from 'crypto';
import path from 'path';
import axios from 'axios';
import type { ServerRequest } from '~/types';
import { applySSRFSafeAgentIfDirect } from '~/auth/agent';
import { resolveDownloadPath } from '~/storage/path';
import { getStorageMetadata } from '~/storage/metadata';
import type { OnlyOfficeSessionRecord } from './http';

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

function sessionFileFilter(session: OnlyOfficeSessionRecord): Record<string, unknown> {
  return {
    user: session.userId,
    conversationId: session.conversationId,
    context: 'message_attachment',
    ...(session.tenantId ? { tenantId: session.tenantId } : {}),
  };
}

async function fetchEditedFile(
  url: string,
  maxBytes: number,
  documentServerUrl: string,
): Promise<Buffer> {
  const target = new URL(url);
  const server = new URL(documentServerUrl);
  if (target.origin !== server.origin || !['http:', 'https:'].includes(target.protocol)) {
    throw new Error('ONLYOFFICE_CALLBACK_URL_INVALID');
  }
  const host = server.hostname.replace(/^\[|\]$/g, '');
  const port = server.port || (server.protocol === 'https:' ? '443' : '80');
  const requestConfig = applySSRFSafeAgentIfDirect(
    {
      responseType: 'arraybuffer',
      timeout: 30_000,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
    },
    target.toString(),
    [`${host}:${port}`],
  );
  const response = await axios.get(target.toString(), requestConfig);
  const buffer = Buffer.from(response.data);
  if (buffer.length > maxBytes) throw new Error('ONLYOFFICE_FILE_TOO_LARGE');
  return buffer;
}

export function createOnlyOfficeStorage(deps: OnlyOfficeStorageDependencies): OnlyOfficeStorage {
  return {
    readSource: async (request: ServerRequest, session: OnlyOfficeSessionRecord) => {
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
      const savedFile = await deps.createFile(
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
        },
        complete,
      );
      if (!savedFile) throw new Error('ONLYOFFICE_FILE_SAVE_FAILED');
      return { fileId };
    },
  };
}
