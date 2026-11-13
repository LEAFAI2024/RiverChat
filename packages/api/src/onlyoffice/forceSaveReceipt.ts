import { createHash } from 'crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Bind a force-save receipt to both the document and the exact request. */
export function forceSaveReceiptId(requestId: string, documentKey: string): string {
  if (
    !UUID.test(requestId) ||
    !documentKey ||
    documentKey.length > 256 ||
    /[\r\n\0]/.test(documentKey)
  ) {
    throw new Error('ONLYOFFICE_FORCE_SAVE_RECEIPT_INVALID');
  }
  return createHash('sha256').update(`force-save\n${documentKey}\n${requestId}`).digest('hex');
}
