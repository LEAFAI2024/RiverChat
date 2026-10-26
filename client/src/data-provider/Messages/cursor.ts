import type { TMessage } from 'librechat-data-provider';

/** Encodes the existing v1 createdAt/messageId boundary, or no boundary for an unsaved row. */
export function messageCursor(message: TMessage, order: 1 | -1): string | null {
  if (
    !message.messageId ||
    message.messageId.length > 512 ||
    message.messageId.endsWith('_') ||
    message.createdAt == null
  ) {
    return null;
  }
  const date = new Date(message.createdAt);
  if (Number.isNaN(date.getTime())) return null;
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      field: 'createdAt',
      order,
      value: date.toISOString(),
      id: message.messageId,
    }),
  );
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  const cursor = `v1.${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  return cursor.length <= 1024 ? cursor : null;
}
