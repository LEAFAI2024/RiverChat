/** Synthetic historical wire format; contains no captured user or PMS data. */
export function legacyWorkOutput(output: string): string {
  const marker = '\n\n… [truncated: 4000 chars exceeded 2000 limit] …\n\n';
  const withDetail = output.replace(
    '"selectableReferences":',
    `"rows":[{"source_json":"head${marker}tail"}],"selectableReferences":`,
  );
  if (withDetail === output || withDetail.length > 2000) throw new Error('Invalid legacy fixture');
  return withDetail.replace('head', 'h'.repeat(2000 - withDetail.length + 4));
}
