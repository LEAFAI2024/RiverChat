/**
 * FileX share prompts carry an authenticated, project-scoped route back to the
 * original document. Keep that route clickable even when the user disables
 * Markdown for ordinary user-authored messages.
 */
export function shouldRenderUserMarkdown(text: string, preference: boolean): boolean {
  if (preference) return true;

  return /\[[^\]\n]+\]\(<\/files\/open\?[^>]*projectId=[^>]+>\)/.test(text);
}
