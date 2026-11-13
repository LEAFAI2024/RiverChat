import { forceSaveReceiptId } from './forceSaveReceipt';

const requestId = '034b75fe-2f8b-4b00-b110-a65be6452745';
it('binds a receipt to both the exact request and document', () => {
  const id = forceSaveReceiptId(requestId, 'document-one');
  expect(id).toMatch(/^[a-f0-9]{64}$/);
  expect(forceSaveReceiptId(requestId, 'document-one')).toBe(id);
  expect(forceSaveReceiptId(requestId, 'document-two')).not.toBe(id);
  expect(forceSaveReceiptId('c75a4486-d324-4de9-878a-6fc39bb5a441', 'document-one')).not.toBe(id);
});
it('rejects invalid request IDs and document keys', () => {
  expect(() => forceSaveReceiptId('not-a-request-id', 'document-one')).toThrow(
    'ONLYOFFICE_FORCE_SAVE_RECEIPT_INVALID',
  );
  expect(() => forceSaveReceiptId(requestId, '')).toThrow('ONLYOFFICE_FORCE_SAVE_RECEIPT_INVALID');
  expect(() => forceSaveReceiptId(requestId, 'document\nother')).toThrow(
    'ONLYOFFICE_FORCE_SAVE_RECEIPT_INVALID',
  );
});
