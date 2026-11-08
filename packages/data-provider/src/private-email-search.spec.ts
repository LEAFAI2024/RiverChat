/** @jest-environment node */
import axios from 'axios';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import {
  listPrivateEmailSearchMailboxes,
  listPrivateEmailSearchFolders,
  searchPrivateEmail,
  issuePrivateEmailSearchReference,
} from './private-email-search';

const mailboxId = 'a'.repeat(24);

describe('Email search transport deadlines', () => {
  let server: Server;
  let respond = false;
  const originalBaseURL = axios.defaults.baseURL;
  const originalProxy = axios.defaults.proxy;

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on('end', () => {
        if (!respond) return;
        response.setHeader('Content-Type', 'application/json');
        if (request.method === 'GET') {
          response.end(
            JSON.stringify({
              mailboxes: [
                {
                  id: mailboxId,
                  emailAddress: 'owner@example.test',
                  active: true,
                  revision: 1,
                },
              ],
            }),
          );
          return;
        }
        const input: unknown = JSON.parse(body);
        const folders =
          input != null &&
          typeof input === 'object' &&
          'operation' in input &&
          input.operation === 'folders';
        response.end(
          JSON.stringify({
            data: folders
              ? { folders: ['INBOX'] }
              : {
                  messages: [
                    { uid: '42', subject: '維修報告', from: 'sender@example.test', date: '' },
                  ],
                  truncated: false,
                  uidValidity: '7',
                },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address == null || typeof address === 'string') throw new Error('Missing test port');
    axios.defaults.baseURL = `http://127.0.0.1:${address.port}`;
    axios.defaults.proxy = false;
  });

  afterAll(async () => {
    axios.defaults.baseURL = originalBaseURL;
    axios.defaults.proxy = originalProxy;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it('terminates stalled mailbox, folder and search reads, then permits retry', async () => {
    const reads = [
      () => listPrivateEmailSearchMailboxes(),
      () => listPrivateEmailSearchFolders(mailboxId),
      () => searchPrivateEmail(mailboxId, 'INBOX', '維修'),
    ];
    const results = await Promise.allSettled(reads.map((read) => read()));
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') {
        expect(axios.isAxiosError(result.reason)).toBe(true);
        expect(result.reason.code).toBe('ECONNABORTED');
      }
    }
    respond = true;
    const [mailboxes, folders, messages] = await Promise.all(reads.map((read) => read()));
    expect(mailboxes).toEqual([
      { id: mailboxId, emailAddress: 'owner@example.test', active: true, revision: 1 },
    ]);
    expect(folders).toEqual(['INBOX']);
    expect(messages).toEqual({
      messages: [{ uid: '42', subject: '維修報告', from: 'sender@example.test', date: '' }],
      truncated: false,
      uidValidity: '7',
    });
  }, 45_000);

  it('honors cancellation without converting it into an empty successful search', async () => {
    respond = false;
    const controller = new AbortController();
    const arrived = new Promise<void>((resolve) => server.once('request', () => resolve()));
    const result = searchPrivateEmail(mailboxId, 'INBOX', '維修', controller.signal).catch(
      (error: Error) => error,
    );
    await arrived;
    controller.abort();
    expect(axios.isCancel(await result)).toBe(true);
  });
});

it('passes the server UIDVALIDITY and selected mailbox when requesting a signed reference', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValueOnce({
    data: { handle: 'signed', sourceId: 'source:test', sourceRevision: 'revision:test' },
  });
  const signal = new AbortController().signal;
  try {
    await expect(
      issuePrivateEmailSearchReference(
        mailboxId,
        { folder: 'INBOX', uid: '42', uidValidity: '7' },
        signal,
      ),
    ).resolves.toEqual({
      handle: 'signed',
      sourceId: 'source:test',
      sourceRevision: 'revision:test',
    });
    expect(post).toHaveBeenCalledWith(
      expect.stringMatching(/\/source-references$/),
      JSON.stringify({ folder: 'INBOX', uid: '42', uidValidity: '7' }),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Leaf-Private-Mailbox-Id': mailboxId }),
        signal,
        timeout: 30000,
      }),
    );
  } finally {
    post.mockRestore();
  }
});

it('rejects search results without server UIDVALIDITY instead of inventing a reference identity', async () => {
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: { data: { messages: [], truncated: false } } });
  try {
    await expect(searchPrivateEmail(mailboxId, 'INBOX', '中文')).rejects.toThrow();
  } finally {
    post.mockRestore();
  }
});
