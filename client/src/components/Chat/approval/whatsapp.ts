/** Exact pending arguments remain authoritative; only the message text is editable. */
export function whatsappDraft(
  toolName: string | undefined,
  args: string | Record<string, unknown> | undefined,
): (Record<string, unknown> & { text: string; chatId: string }) | null {
  if (toolName !== 'leaf_company_whatsapp_send') return null;
  let value: unknown = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  if (
    !('text' in value) ||
    typeof value.text !== 'string' ||
    !('chatId' in value) ||
    typeof value.chatId !== 'string' ||
    !value.chatId.trim()
  )
    return null;
  return { ...value, text: value.text, chatId: value.chatId };
}

/** Matches the existing manual-send text boundary; content itself is not filtered. */
export function validWhatsAppDraftText(text: string): boolean {
  return text.trim().length > 0 && text.length <= 65536 && !text.includes('\0');
}
