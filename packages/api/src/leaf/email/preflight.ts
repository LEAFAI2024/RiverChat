import type { AppConfig } from '@librechat/data-schemas';

type InterfaceConfig = NonNullable<AppConfig['interfaceConfig']>;
type Result =
  | { ok: true; projectId: string; interfaceConfig: InterfaceConfig }
  | {
      ok: false;
      status: 409 | 503;
      code:
        | 'EMAIL_PROJECT_REQUIRED'
        | 'EMAIL_PROJECT_CONTEXT_UNAVAILABLE'
        | 'EMAIL_ADMISSION_UNAVAILABLE';
      error: string;
    };

/** Distinguish an absent owner-selected chat project from an unavailable host or failed lookup. */
export async function resolvePrivateEmailAdmissionContext(input: {
  hostAvailable: boolean;
  claimToken: string | undefined;
  clientRequestId: string | undefined;
  interfaceConfig: InterfaceConfig | undefined;
  project: Promise<{ projectId: string } | null>;
}): Promise<Result> {
  let project;
  try {
    project = await input.project;
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'EMAIL_PROJECT_CONTEXT_UNAVAILABLE',
      error: 'The selected chat project could not be verified. Please retry shortly.',
    };
  }
  if (!input.hostAvailable || !input.claimToken || !input.clientRequestId || !input.interfaceConfig)
    return {
      ok: false,
      status: 503,
      code: 'EMAIL_ADMISSION_UNAVAILABLE',
      error: 'Private Email admission is unavailable. Please retry shortly.',
    };
  if (!project?.projectId || project.projectId.trim() !== project.projectId)
    return {
      ok: false,
      status: 409,
      code: 'EMAIL_PROJECT_REQUIRED',
      error: 'Select a chat project before asking the Email assistant.',
    };
  return { ok: true, projectId: project.projectId, interfaceConfig: input.interfaceConfig };
}
