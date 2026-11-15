import { beginOnlyOfficeFilexSave, dataService } from 'librechat-data-provider';
import type { FilexUploadReceipt, OnlyOfficeFilexOperation } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';

export interface OfficeFilexSaveInput {
  userId: string;
  projectId: string;
  resourceId: string;
  sourcePath: string;
  resultFileId: string;
  sessionId: string;
  pendingOperation?: OnlyOfficeFilexOperation;
  signal: AbortSignal;
}

export class OfficeFilexSaveUnconfirmedError extends Error {
  constructor(public readonly destination: string) {
    super('ONLYOFFICE_FILEX_SAVE_UNCONFIRMED');
  }
}

/** Store the exact confirmed Office result as a new file beside its FileX source. */
export async function saveOfficeResultToFilex(
  input: OfficeFilexSaveInput,
): Promise<{ receipt: FilexUploadReceipt; operationId: string }> {
  const {
    userId,
    projectId,
    resourceId,
    sourcePath,
    resultFileId,
    sessionId,
    pendingOperation,
    signal,
  } = input;
  const parts = sourcePath.split('/');
  const originalName = parts.pop();
  if (
    !userId ||
    userId.length > 256 ||
    !/^[1-9]\d{0,15}$/.test(projectId) ||
    !resourceId ||
    !sessionId ||
    resourceId.length > 256 ||
    sourcePath.length > 2048 ||
    sourcePath.includes('\0') ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(resultFileId) ||
    !originalName ||
    originalName === '.' ||
    originalName === '..' ||
    sourcePath.includes('\\') ||
    parts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error('ONLYOFFICE_FILEX_SAVE_INPUT_INVALID');
  }
  const filename = `Edited ${resultFileId} ${originalName}`;
  if (filename.length > 255) throw new Error('ONLYOFFICE_FILEX_SAVE_INPUT_INVALID');
  const destination = [...parts, filename].join('/');
  const operationSessionId = pendingOperation?.sessionId ?? sessionId;
  const session = captureLeafSession(userId);
  const checkSession = () => {
    if (signal.aborted || !isLeafSessionCurrent(session)) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
    }
  };

  checkSession();
  if (pendingOperation?.status === 'complete') {
    if (
      pendingOperation.resultFileId !== resultFileId ||
      pendingOperation.destinationPath !== destination
    ) {
      throw new OfficeFilexSaveUnconfirmedError(destination);
    }
    return {
      operationId: pendingOperation.operationId,
      receipt: {
        name: filename,
        path: destination,
        size: pendingOperation.bytes,
        sha256: pendingOperation.sha256,
      },
    };
  }
  const response = await dataService.getFileDownload(userId, resultFileId);
  checkSession();
  if (!response || !(response.data instanceof Blob) || response.data.size === 0) {
    throw new Error('ONLYOFFICE_FILEX_SAVE_RESULT_INVALID');
  }
  const file = new File([response.data], filename, { type: response.data.type });
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  checkSession();
  if (
    pendingOperation &&
    (pendingOperation.resultFileId !== resultFileId ||
      pendingOperation.destinationPath !== destination ||
      pendingOperation.sha256 !== sha256 ||
      pendingOperation.bytes !== file.size)
  ) {
    throw new OfficeFilexSaveUnconfirmedError(destination);
  }
  const operation = await beginOnlyOfficeFilexSave(
    operationSessionId,
    {
      operationId: pendingOperation?.operationId ?? crypto.randomUUID(),
      resultFileId,
      destinationPath: destination,
      sha256,
      bytes: file.size,
    },
    signal,
  );
  checkSession();
  if (operation.destinationPath !== destination || operation.status !== 'pending') {
    throw new OfficeFilexSaveUnconfirmedError(destination);
  }
  let receipt: FilexUploadReceipt;
  try {
    receipt = await dataService.uploadFilexFile(projectId, resourceId, file, destination, signal, {
      operationId: operation.operationId,
      sessionId: operationSessionId,
      currentSessionId: sessionId,
    });
  } catch {
    // A lost response can follow a successful upload; never silently retry it.
    throw new OfficeFilexSaveUnconfirmedError(destination);
  }
  if (signal.aborted || !isLeafSessionCurrent(session)) {
    throw new OfficeFilexSaveUnconfirmedError(destination);
  }
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    receipt.name !== filename ||
    receipt.path !== destination ||
    receipt.size !== file.size ||
    receipt.sha256 !== sha256
  ) {
    throw new OfficeFilexSaveUnconfirmedError(destination);
  }
  return { receipt, operationId: operation.operationId };
}
