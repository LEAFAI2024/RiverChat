import type { Readable } from 'node:stream';
import type { ServerRequest, StrategyFunctions } from '~/types';
import { FoundationError } from '../leaf/foundation/types';
import { resolveDownloadPath } from '~/storage/path';

export interface NativeInstructionImageStorage {
  source: string;
  filepath: string;
  storageKey?: string;
  storageRegion?: string;
}

/** The application supplies storage strategies; this adapter never selects a global provider. */
export function createNativeInstructionImageOpener(
  getStrategyFunctions: (source: string) => StrategyFunctions,
): (request: ServerRequest, storage: NativeInstructionImageStorage) => Promise<Readable> {
  return async (request, storage) => {
    if (
      !storage.source ||
      !storage.filepath ||
      storage.filepath.includes('\0') ||
      storage.storageKey?.includes('\0')
    )
      throw new FoundationError('WHATSAPP_PHOTO_SOURCE_INVALID');
    const strategy = getStrategyFunctions(storage.source);
    if (typeof strategy.getDownloadStream !== 'function')
      throw new FoundationError('WHATSAPP_PHOTO_SOURCE_INVALID');
    return strategy.getDownloadStream(request, resolveDownloadPath(storage));
  };
}
