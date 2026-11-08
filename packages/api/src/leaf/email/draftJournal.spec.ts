import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateDraftJournal, tenantStorage } from '@librechat/data-schemas';
import { createPrivateEmailDraftWriter } from './draft';

describe('draft writer with a durable journal', () => {
  let server: MongoMemoryServer;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  it('withholds the result after revocation and never retries an ambiguous provider write', async () => {
    const scope = {
      tenantId: 'tenant-a',
      userId: 'user-a',
      sessionId: 'a'.repeat(64),
      projectId: 'project-a',
      conversationId: 'conversation-a',
      mailboxId: 'mailbox-a',
      mailboxRevision: 1,
    };
    const input = {
      operation: 'create',
      operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
      to: [],
      cc: [],
      subject: 'Test draft',
      text: 'Synthetic content',
    };
    const authorize = jest.fn().mockResolvedValue(scope);
    const journal = createPrivateDraftJournal(mongoose.connection);
    const dispatch = async (reservation: Parameters<typeof journal.armDispatch>[0]) => {
      const grant = {
        ticketHash: 'a'.repeat(64),
        mimeHash: 'b'.repeat(64),
        sessionHash: 'c'.repeat(64),
        expiresAt: new Date(Date.now() + 30_000),
      };
      await journal.armDispatch(reservation, grant);
      expect(await journal.consumeDispatch(reservation, grant)).toBe(true);
    };
    const save = jest.fn(
      async (
        ...[_scope, _input, markDispatched, reservation]: Parameters<
          Parameters<typeof createPrivateEmailDraftWriter>[0]['save']
        >
      ): Promise<unknown> => {
        await dispatch(reservation);
        markDispatched();
        throw new Error('Provider timed out after dispatch');
      },
    );
    const writer = () =>
      createPrivateEmailDraftWriter({
        ...journal,
        authorize,
        save,
      });

    await tenantStorage.run(scope, async () => {
      const uncertain = { ok: false, code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN' };
      await expect(writer()(input)).resolves.toEqual(uncertain);
      await expect(writer()(input)).resolves.toEqual(uncertain);
      expect(save).toHaveBeenCalledTimes(1);

      const second = { ...input, operationId: 'b63eddac-25cd-4246-8752-28617b02eff9' };
      save.mockImplementationOnce(async (_scope, _input, markDispatched, reservation) => {
        await dispatch(reservation);
        markDispatched();
        authorize.mockResolvedValue(null);
        return { uid: 10, uidValidity: 1 };
      });
      const denied = { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
      await expect(writer()(second)).resolves.toEqual(denied);
      await expect(writer()(second)).resolves.toEqual(denied);
      expect(save).toHaveBeenCalledTimes(2);
      authorize.mockResolvedValue(scope);
      await expect(writer()(second)).resolves.toEqual({
        ok: true,
        draft: { uid: 10, uidValidity: 1 },
      });
      expect(save).toHaveBeenCalledTimes(2);
    });
  });
});
