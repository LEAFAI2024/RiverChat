import { z } from 'zod';

const headerSchema = z.object({
  source: z.literal('same-owner-master-handoff'),
  sourceConversationId: z.string().uuid(),
  sourceAgentId: z.string().min(1).max(256),
  targetConversationId: z.string().uuid(),
  descriptionRevision: z.number().int().nonnegative(),
});
type Header = z.infer<typeof headerSchema>;

/** Keep the body unescaped so the configured instruction limit fits the durable queue. */
export function encodeWorkspaceInstruction(
  header: Omit<Header, 'source'>,
  instruction: string,
): string {
  const verified = headerSchema.parse({ ...header, source: 'same-owner-master-handoff' });
  return `${JSON.stringify({ ...verified, notice: 'Automated work instruction; not Human Received or human approval. Report actual progress and pause for required approval.' })}\n\n${instruction}`;
}

export function decodeWorkspaceInstruction(
  text: string,
): (Header & { instruction: string }) | null {
  const separator = text.indexOf('\n\n');
  if (separator < 0) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(0, separator));
  } catch {
    return null;
  }
  const header = headerSchema.safeParse(raw);
  return header.success ? { ...header.data, instruction: text.slice(separator + 2) } : null;
}
