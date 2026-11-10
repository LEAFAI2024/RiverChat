import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createOnlyOfficeSessionModel } from '~/models/onlyOfficeSession';
import { createOnlyOfficeSessionMethods } from './onlyOfficeSession';
import { createConversationModel } from '~/models/convo';
import { createFileModel } from '~/models/file';

const db = mongoose;
const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const conversationId = 'office-chat';
const fileId = 'sample-docx';
let methods: ReturnType<typeof createOnlyOfficeSessionMethods>;
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await db.connect(mongo.getUri());
  createConversationModel(mongoose);
  createFileModel(mongoose);
  createOnlyOfficeSessionModel(mongoose);
  methods = createOnlyOfficeSessionMethods(mongoose);
});

beforeEach(async () => {
  await Promise.all([
    mongoose.models.Conversation.deleteMany({}),
    mongoose.models.File.deleteMany({}),
    mongoose.models.OnlyOfficeSession.deleteMany({}),
  ]);
  await mongoose.models.Conversation.collection.insertOne({
    conversationId,
    user: userId,
    files: [fileId],
  });
  await mongoose.models.File.create({
    user: userId,
    file_id: fileId,
    filename: 'sample.docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    context: 'message_attachment',
    filepath: `/uploads/${userId}/sample.docx`,
    bytes: 1024,
    updatedAt: new Date('2026-11-10T00:00:00.000Z'),
  });
});

afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});

const input = {
  userId,
  accessScopeId: 'scope-1',
  conversationId,
  sourceFileId: fileId,
  ttlSeconds: 600,
  maxFileBytes: 10_000,
};

it('opens an owned chat attachment when its file record has no conversationId', async () => {
  const session = await methods.createOnlyOfficeSession(input);

  expect(session).toMatchObject({
    userId,
    conversationId,
    sourceFileId: fileId,
    sourceFilename: 'sample.docx',
    state: 'open',
  });
  await expect(
    methods.getActiveOnlyOfficeSession(
      { sessionId: session.sessionId, userId, accessScopeId: 'scope-1' },
    ),
  ).resolves.toMatchObject({ sessionId: session.sessionId });
});

it('rejects attachments absent from the owned conversation or bound to another conversation', async () => {
  await mongoose.models.Conversation.updateOne(
    { conversationId },
    { $set: { files: [] } },
  );
  await expect(methods.createOnlyOfficeSession(input)).rejects.toThrow(
    'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
  );

  await mongoose.models.Conversation.updateOne(
    { conversationId },
    { $set: { files: [fileId] } },
  );
  await mongoose.models.File.updateOne(
    { file_id: fileId },
    { $set: { conversationId: 'different-chat' } },
  );
  await expect(methods.createOnlyOfficeSession(input)).rejects.toThrow(
    'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
  );
});

it('rejects another user even when the file id is present in their conversation', async () => {
  await mongoose.models.Conversation.updateOne(
    { conversationId },
    { $set: { user: 'bbbbbbbbbbbbbbbbbbbbbbbb' } },
  );
  await expect(methods.createOnlyOfficeSession(input)).rejects.toThrow(
    'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
  );
});
