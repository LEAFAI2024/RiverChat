/** Reads only terminal response text and refuses conflicting or split text sources. */
export function getTerminalResponseText(response: unknown): string | undefined {
  if (response == null || typeof response !== 'object') return undefined;

  const terminal = response as { text?: unknown; content?: unknown };
  const responseText = terminal.text;
  if (responseText !== undefined && typeof responseText !== 'string') return undefined;

  let contentText: string | undefined;
  if (Array.isArray(terminal.content)) {
    const textParts = terminal.content.filter(
      (part): part is { type: 'text'; text?: unknown } =>
        part != null && typeof part === 'object' && (part as { type?: unknown }).type === 'text',
    );
    if (textParts.length > 1) return undefined;
    if (textParts.length === 1) {
      if (typeof textParts[0].text !== 'string') return undefined;
      contentText = textParts[0].text;
    }
  }

  const hasResponseText = responseText !== undefined && responseText.length > 0;
  const hasContentText = contentText !== undefined && contentText.length > 0;
  if (hasResponseText && contentText !== undefined && responseText !== contentText)
    return undefined;
  if (hasContentText) return contentText;
  if (hasResponseText) return responseText;
  return undefined;
}
