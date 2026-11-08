import type { AppConfig } from '@librechat/data-schemas';

type InterfaceConfig = NonNullable<AppConfig['interfaceConfig']>;
type Result =
  | { ok: true; projectId: string | null; interfaceConfig: InterfaceConfig }
  | {
      ok: false;
      status: 503;
      code: 'EMAIL_PROJECT_CONTEXT_UNAVAILABLE' | 'EMAIL_ADMISSION_UNAVAILABLE';
      error: string;
    };

/** A chat folder is optional; failed or invalid project lookups must still deny the turn. */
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
  if (project !== null && (!project.projectId || project.projectId.trim() !== project.projectId))
    return {
      ok: false,
      status: 503,
      code: 'EMAIL_PROJECT_CONTEXT_UNAVAILABLE',
      error: 'The selected chat project could not be verified. Please retry shortly.',
    };
  return {
    ok: true,
    projectId: project === null ? null : project.projectId,
    interfaceConfig: input.interfaceConfig,
  };
}
