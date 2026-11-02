/** Exact native channel tools only; MCP names and unrelated actions keep their own UI. */
export function isCompanyWhatsAppTool(name: string | undefined): boolean {
  return (
    name != null &&
    [
      'leaf_company_whatsapp_send',
      'leaf_company_whatsapp_lines',
      'leaf_company_whatsapp_chats',
      'leaf_company_whatsapp_messages',
    ].includes(name)
  );
}

export function isWhatsAppBatch(requests: readonly { name: string }[]): boolean {
  return (
    requests.length > 0 &&
    requests.every((request) => request.name === 'leaf_company_whatsapp_send')
  );
}

/** Keep the complete server action and call identities in the conversation-scoped host. */
export function whatsappSurfaceKey(
  actionId: string,
  requests: readonly { tool_call_id: string }[],
): string {
  return JSON.stringify([
    'whatsapp-draft',
    actionId,
    ...requests.map((request) => request.tool_call_id),
  ]);
}

/** Exact pending arguments remain authoritative; only the message text is editable. */
export function whatsappDraft(
  toolName: string | undefined,
  args: string | Record<string, unknown> | undefined,
): (Record<string, unknown> & { text: string; chatId: string; imageFileId?: string }) | null {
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
  const imageFileId = 'imageFileId' in value ? value.imageFileId : undefined;
  if (imageFileId !== undefined && (typeof imageFileId !== 'string' || !imageFileId.trim()))
    return null;
  return {
    ...value,
    text: value.text,
    chatId: value.chatId,
    ...(typeof imageFileId === 'string' ? { imageFileId } : {}),
  };
}

/** Matches the existing manual-send text boundary; content itself is not filtered. */
export function validWhatsAppDraftText(text: string, hasPhoto = false): boolean {
  return (text.trim().length > 0 || hasPhoto) && text.length <= 65536 && !text.includes('\0');
}

/** Display the recipient without changing the authoritative chat identifier. */
export function whatsappRecipient(chatId: string): string {
  const phone = /^(\d+)@s\.whatsapp\.net$/.exec(chatId);
  return phone ? `+${phone[1]}` : chatId;
}
