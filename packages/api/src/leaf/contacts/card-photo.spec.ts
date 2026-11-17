import { MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES } from 'librechat-data-provider';
import type { AuthContext } from '../foundation/types';
import type { ServerRequest } from '~/types';
import {
  createPersonalContactCardPhotoResolver,
  type PersonalContactCardPhotoFile,
} from './card-photo';

const owner: AuthContext = {
  tenantId: 'contacts-test-tenant',
  riverUserId: 'synthetic-owner',
  leafUserId: '42',
  sessionId: 'synthetic-session',
};
const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const file: PersonalContactCardPhotoFile = {
  file_id: 'owned-card-image',
  filepath: '/private/contact-card.jpg',
  source: 'local',
  type: 'image/jpeg',
  bytes: bytes.byteLength,
};

function request(options?: {
  userId?: string;
  tenantId?: string;
  files?: unknown[];
  maxBytes?: number;
}) {
  return {
    user: {
      id: options?.userId ?? owner.riverUserId,
      tenantId: options?.tenantId ?? owner.tenantId,
    },
    body: { files: options?.files ?? [{ file_id: file.file_id }] },
    config:
      options?.maxBytes === undefined
        ? undefined
        : { config: { leafContacts: { personalCardImageMaxBytes: options.maxBytes } } },
  } as unknown as ServerRequest;
}

async function* imageBytes() {
  yield bytes;
}

async function* noBytes() {}

describe('personal contact card photo resolver', () => {
  test('copies one authenticated attachment only after validating its actual image bytes', async () => {
    const findOwnedFiles = jest.fn(async () => [file]);
    const openFile = jest.fn(async () => imageBytes());
    const detectMimeType = jest.fn(async () => 'image/jpeg');
    const resolve = createPersonalContactCardPhotoResolver({
      findOwnedFiles,
      openFile,
      detectMimeType,
    });

    await expect(resolve(request(), owner)).resolves.toEqual({ mimeType: 'image/jpeg', bytes });
    expect(findOwnedFiles).toHaveBeenCalledWith(owner.riverUserId, owner.tenantId, [file.file_id]);
    expect(openFile).toHaveBeenCalledWith(expect.anything(), file);
    expect(detectMimeType).toHaveBeenCalledWith(bytes);
  });

  test('rejects attachments outside the authenticated user or tenant before lookup', async () => {
    const findOwnedFiles = jest.fn(async () => [file]);
    const resolve = createPersonalContactCardPhotoResolver({
      findOwnedFiles,
      openFile: async () => imageBytes(),
      detectMimeType: async () => 'image/jpeg',
    });

    await expect(resolve(request({ tenantId: 'another-tenant' }), owner)).resolves.toBeNull();
    await expect(resolve(request({ userId: 'another-user' }), owner)).resolves.toBeNull();
    expect(findOwnedFiles).not.toHaveBeenCalled();
  });

  test('rejects ambiguous, incomplete, and content-type-spoofed image attachments', async () => {
    const findOwnedFiles = jest.fn(async (_userId: string, _tenantId: string, ids: string[]) =>
      ids.length === 1 ? [file] : [file, { ...file, file_id: 'second-image' }],
    );
    const ambiguous = createPersonalContactCardPhotoResolver({
      findOwnedFiles,
      openFile: async () => imageBytes(),
      detectMimeType: async () => 'image/jpeg',
    });

    await expect(
      ambiguous(
        request({ files: [{ file_id: file.file_id }, { file_id: 'second-image' }] }),
        owner,
      ),
    ).resolves.toBeNull();

    const spoofed = createPersonalContactCardPhotoResolver({
      findOwnedFiles: async () => [file],
      openFile: async () => imageBytes(),
      detectMimeType: async () => 'application/octet-stream',
    });
    await expect(spoofed(request(), owner)).resolves.toBeNull();

    const incomplete = createPersonalContactCardPhotoResolver({
      findOwnedFiles: async () => [file],
      openFile: async () => noBytes(),
      detectMimeType: async () => 'image/jpeg',
    });
    await expect(
      incomplete(request({ files: [{ file_id: file.file_id }] }), owner),
    ).resolves.toBeNull();
  });

  test('rejects files above the configured image ceiling before opening the stream', async () => {
    const oversized = { ...file, bytes: 2 * 1024 * 1024 };
    const findOwnedFiles = jest.fn(async () => [oversized]);
    const openFile = jest.fn(async () => imageBytes());
    const resolve = createPersonalContactCardPhotoResolver({
      findOwnedFiles,
      openFile,
      detectMimeType: async () => 'image/jpeg',
      maxBytes: (req) =>
        req.config?.config?.leafContacts?.personalCardImageMaxBytes ??
        MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES,
    });

    await expect(resolve(request({ maxBytes: 1024 * 1024 }), owner)).resolves.toBeNull();
    expect(openFile).not.toHaveBeenCalled();
  });
});
