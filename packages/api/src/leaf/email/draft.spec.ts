import { createPrivateEmailDraftWriter } from './draft';

const create = {
  operation: 'create',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  to: ['recipient@example.test'],
  cc: [],
  subject: 'Draft',
  text: 'Draft body',
};
const scope = {
  tenantId: 't',
  userId: 'u',
  sessionId: 'a'.repeat(64),
  projectId: 'p',
  conversationId: 'c',
  mailboxId: 'm',
  mailboxRevision: 1,
};
const draft = { uid: 2, uidValidity: 1 };

function setup() {
  const authorize = jest.fn().mockResolvedValue(scope);
  const reserve = jest.fn().mockResolvedValue({ status: 'acquired' });
  const releaseBeforeDispatch = jest.fn().mockResolvedValue(undefined);
  const complete = jest.fn().mockResolvedValue(undefined);
  const save = jest.fn(
    async (
      ...[_scope, _input, markDispatched]: Parameters<
        Parameters<typeof createPrivateEmailDraftWriter>[0]['save']
      >
    ): Promise<unknown> => {
      markDispatched();
      return draft;
    },
  );
  const write = createPrivateEmailDraftWriter({
    authorize,
    reserve,
    releaseBeforeDispatch,
    complete,
    save,
  });
  return { authorize, reserve, releaseBeforeDispatch, complete, save, write };
}

it('authorizes and records creation without persisting the message in the journal', async () => {
  const { authorize, reserve, save, complete, write } = setup();
  await expect(write(create)).resolves.toEqual({ ok: true, draft });
  expect(authorize.mock.calls).toEqual([['create'], ['create'], ['create']]);
  expect(save).toHaveBeenCalledWith(
    scope,
    create,
    expect.any(Function),
    expect.objectContaining(scope),
    undefined,
    undefined,
  );
  expect(reserve).toHaveBeenCalledWith({
    ...scope,
    operationId: create.operationId,
    attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    digest: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(complete).toHaveBeenCalledWith(reserve.mock.calls[0][0], draft);
});

it('passes update input and UPDATE permission to the mock writer', async () => {
  const { authorize, save, write } = setup();
  const edit = { ...create, operation: 'update', previous: { uid: 1, uidValidity: 1 } };
  await expect(write(edit)).resolves.toEqual({ ok: true, draft });
  expect(authorize).toHaveBeenCalledWith('update');
  expect(save).toHaveBeenCalledWith(
    scope,
    edit,
    expect.any(Function),
    expect.objectContaining(scope),
    undefined,
    undefined,
  );
});

it.each([
  { ...create, operation: 'update' },
  { ...create, mailboxId: 'other' },
  { ...create, send: true },
  { ...create, subject: 'Draft\r\nBcc: user@example.test' },
])('rejects invalid or extraneous draft input', async (input) => {
  const { authorize, write } = setup();
  await expect(write(input)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_INVALID' });
  expect(authorize).not.toHaveBeenCalled();
});

it('releases the reservation if authority changes before dispatch', async () => {
  const { authorize, releaseBeforeDispatch, save, write } = setup();
  authorize.mockResolvedValueOnce(scope).mockResolvedValueOnce({ ...scope, mailboxRevision: 2 });
  await expect(write(create)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(releaseBeforeDispatch).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it('does not dispatch when cancelled while the provider prepares the write', async () => {
  const { save, releaseBeforeDispatch, complete, write } = setup();
  const controller = new AbortController();
  let finishPreparing!: () => void;
  let startedPreparing!: () => void;
  const started = new Promise<void>((resolve) => {
    startedPreparing = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    finishPreparing = resolve;
  });
  const dispatch = jest.fn();
  save.mockImplementationOnce(async (_scope, _input, markDispatched) => {
    startedPreparing();
    await resume;
    markDispatched();
    dispatch();
    return draft;
  });
  const pending = write(create, controller.signal);
  await started;
  controller.abort();
  finishPreparing();
  await expect(pending).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_CANCELLED' });
  expect(dispatch).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
  expect(releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('retains an uncertain reservation when cancelled after dispatch', async () => {
  const { save, releaseBeforeDispatch, write } = setup();
  const controller = new AbortController();
  save.mockImplementationOnce(async (_scope, _input, markDispatched) => {
    markDispatched();
    controller.abort();
    throw new Error('connection lost');
  });
  await expect(write(create, controller.signal)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN',
  });
  expect(releaseBeforeDispatch).not.toHaveBeenCalled();
});

it.each([
  { ...scope, projectId: '' },
  { ...scope, conversationId: '' },
  { ...scope, sessionId: 'invalid' },
  { ...scope, mailboxId: '' },
  { ...scope, tenantId: ' tenant ' },
  { ...scope, mailboxRevision: 0 },
])('rejects an incomplete authorized scope before reserving or writing', async (invalid) => {
  const { authorize, reserve, save, write } = setup();
  authorize.mockResolvedValue(invalid);
  await expect(write(create)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(reserve).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it('does not dispatch again if an earlier write may have reached Roundcube', async () => {
  const { reserve, save, releaseBeforeDispatch, write } = setup();
  reserve
    .mockResolvedValueOnce({ status: 'acquired' })
    .mockResolvedValueOnce({ status: 'pending' });
  save.mockImplementationOnce(async (_scope, _input, markDispatched) => {
    markDispatched();
    throw new Error('timeout');
  });
  for (let i = 0; i < 2; i++) {
    await expect(write(create)).resolves.toEqual({
      ok: false,
      code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN',
    });
  }
  expect(save).toHaveBeenCalledTimes(1);
  expect(releaseBeforeDispatch).not.toHaveBeenCalled();
});

it('keeps the reservation when a provider returns without reporting dispatch', async () => {
  const { save, releaseBeforeDispatch, write } = setup();
  save.mockResolvedValueOnce(draft);
  await expect(write(create)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN',
  });
  expect(releaseBeforeDispatch).not.toHaveBeenCalled();
});

it('returns a saved replay with current permission and does not dispatch', async () => {
  const { reserve, save, write } = setup();
  reserve.mockResolvedValue({ status: 'saved', draft });
  await expect(write(create)).resolves.toEqual({ ok: true, draft });
  expect(save).not.toHaveBeenCalled();
});

it('releases the reservation when an aborted provider request fails before dispatch', async () => {
  const { save, releaseBeforeDispatch, complete, write } = setup();
  const controller = new AbortController();
  save.mockImplementationOnce(async () => {
    controller.abort();
    throw new DOMException('Aborted', 'AbortError');
  });
  await expect(write(create, controller.signal)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_CANCELLED',
  });
  expect(releaseBeforeDispatch).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
});

it('keeps the reservation when the provider aborts after dispatch', async () => {
  const { save, releaseBeforeDispatch, complete, write } = setup();
  const controller = new AbortController();
  save.mockImplementationOnce(async (_scope, _input, markDispatched) => {
    markDispatched();
    controller.abort();
    throw new DOMException('Aborted', 'AbortError');
  });
  await expect(write(create, controller.signal)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN',
  });
  expect(releaseBeforeDispatch).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

it('rejects an invalid journal receipt without re-dispatching the write', async () => {
  const { reserve, save, releaseBeforeDispatch, write } = setup();
  reserve.mockResolvedValue({ status: 'saved', draft: { uid: 0, uidValidity: 1 } });
  await expect(write(create)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN',
  });
  expect(save).not.toHaveBeenCalled();
  expect(releaseBeforeDispatch).not.toHaveBeenCalled();
});

it('does not call Roundcube when the operation id was reserved for different content', async () => {
  const { reserve, save, write } = setup();
  reserve.mockResolvedValue({ status: 'conflict' });
  await expect(write(create)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_CONFLICT' });
  expect(save).not.toHaveBeenCalled();
});

it('records a completed write but withholds the receipt if authorization is revoked', async () => {
  const { authorize, complete, releaseBeforeDispatch, write } = setup();
  authorize.mockResolvedValueOnce(scope).mockResolvedValueOnce(scope).mockResolvedValueOnce(null);
  await expect(write(create)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(releaseBeforeDispatch).not.toHaveBeenCalled();
});
