import mongoose from 'mongoose';
import { createMethods } from '../index';

describe('createMethods notebook and todo registration', () => {
  it('exposes notebook and todo methods through the package method API', () => {
    const methods = createMethods(mongoose);

    expect(methods).toEqual(
      expect.objectContaining({
        createNotebookNote: expect.any(Function),
        listNotebookRecords: expect.any(Function),
        listNotebookCategoryPaths: expect.any(Function),
        searchNotebookNotes: expect.any(Function),
        updateNotebookRecord: expect.any(Function),
        deleteNotebookRecord: expect.any(Function),
        deleteAllNotebookRecordsForUser: expect.any(Function),
        listTodos: expect.any(Function),
        createTodo: expect.any(Function),
        updateTodo: expect.any(Function),
        deleteAllTodosForUser: expect.any(Function),
        createWorkHandoff: expect.any(Function),
        listReceivedWorkHandoffs: expect.any(Function),
        claimWorkHandoff: expect.any(Function),
        renewWorkHandoffClaim: expect.any(Function),
        cancelWorkHandoff: expect.any(Function),
        acknowledgeWorkHandoffCancellation: expect.any(Function),
        escalateWorkHandoffCancellation: expect.any(Function),
        updateWorkHandoff: expect.any(Function),
        saveWorkHandoffDraft: expect.any(Function),
        verifyWorkHandoffDraft: expect.any(Function),
      }),
    );
    expect(methods.privateMailboxes).toEqual(
      expect.objectContaining({
        create: expect.any(Function),
        find: expect.any(Function),
        readCredential: expect.any(Function),
        issueSignInTicket: expect.any(Function),
        consumeSignInTicket: expect.any(Function),
        replaceCredential: expect.any(Function),
        revoke: expect.any(Function),
      }),
    );
  });
});
