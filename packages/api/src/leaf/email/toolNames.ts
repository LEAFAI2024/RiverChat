export const PRIVATE_EMAIL_READ_TOOL_NAMES = [
  'leaf_private_email_search',
  'leaf_private_email_message_read',
] as const;

export const PRIVATE_EMAIL_HUB_TOOL_NAMES = [
  ...PRIVATE_EMAIL_READ_TOOL_NAMES,
  'leaf_private_email_draft_create',
  'leaf_private_email_draft_update',
  'leaf_private_email_send',
] as const;

export function isPrivateEmailHubToolName(name: string): boolean {
  return (PRIVATE_EMAIL_HUB_TOOL_NAMES as readonly string[]).includes(name);
}

export function isPrivateEmailReadToolName(name: string): boolean {
  return (PRIVATE_EMAIL_READ_TOOL_NAMES as readonly string[]).includes(name);
}
