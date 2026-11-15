export type VoiceInputContext = {
  source: 'livekit-chat-context-v1';
  selected_item_id: string;
  items: { item_id: string; text: string }[];
  revision_of_request_id?: string;
};

/** Preserve SDK message identities; a context is never a concatenated transcript. */
export function isVoiceInputContext(
  value: unknown,
  selectedText: string,
): value is VoiceInputContext {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const context = value as { [key: string]: unknown };
  if (
    Object.keys(context).some(
      (key) => !['source', 'selected_item_id', 'items', 'revision_of_request_id'].includes(key),
    ) ||
    context.source !== 'livekit-chat-context-v1' ||
    typeof context.selected_item_id !== 'string' ||
    !Array.isArray(context.items) ||
    context.items.length < 1 ||
    context.items.length > 16 ||
    (context.revision_of_request_id !== undefined &&
      (typeof context.revision_of_request_id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          context.revision_of_request_id,
        )))
  )
    return false;
  const ids = new Set<string>();
  let totalBytes = 0;
  for (const value of context.items) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const item = value as { [key: string]: unknown };
    if (
      Object.keys(item).some((key) => key !== 'item_id' && key !== 'text') ||
      typeof item.item_id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(item.item_id) ||
      ids.has(item.item_id) ||
      typeof item.text !== 'string' ||
      !item.text.trim()
    )
      return false;
    ids.add(item.item_id);
    totalBytes += new TextEncoder().encode(item.text).length;
    if (totalBytes > 8192) return false;
  }
  const selected = context.items[context.items.length - 1];
  return selected.item_id === context.selected_item_id && selected.text === selectedText;
}
