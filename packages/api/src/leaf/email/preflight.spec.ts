import { resolvePrivateEmailAdmissionContext } from './preflight';

const input = {
  hostAvailable: true,
  claimToken: 'server-owned-claim',
  clientRequestId: 'new-email-turn',
  interfaceConfig: {},
  project: Promise.resolve({ projectId: 'a'.repeat(24) }),
};

it('returns the loaded owner project and interface configuration without inventing either', async () => {
  await expect(resolvePrivateEmailAdmissionContext(input)).resolves.toEqual({
    ok: true,
    projectId: 'a'.repeat(24),
    interfaceConfig: input.interfaceConfig,
  });
});

it('distinguishes a confirmed missing project from an operational failure', async () => {
  await expect(
    resolvePrivateEmailAdmissionContext({ ...input, project: Promise.resolve(null) }),
  ).resolves.toMatchObject({ ok: false, status: 409, code: 'EMAIL_PROJECT_REQUIRED' });
  const result = await resolvePrivateEmailAdmissionContext({
    ...input,
    project: Promise.reject(new Error('secret database content')),
  });
  expect(result).toMatchObject({
    ok: false,
    status: 503,
    code: 'EMAIL_PROJECT_CONTEXT_UNAVAILABLE',
  });
  expect(JSON.stringify(result)).not.toContain('secret');
});

it.each([
  { hostAvailable: false },
  { claimToken: undefined },
  { clientRequestId: undefined },
  { interfaceConfig: undefined },
])('does not admit an unavailable execution dependency: %j', async (override) => {
  await expect(
    resolvePrivateEmailAdmissionContext({ ...input, ...override }),
  ).resolves.toMatchObject({ ok: false, status: 503, code: 'EMAIL_ADMISSION_UNAVAILABLE' });
});
