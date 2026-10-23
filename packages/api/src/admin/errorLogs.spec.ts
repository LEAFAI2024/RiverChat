import path from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { createAdminErrorLogHandlers } from './errorLogs';

function createResponse() {
  const response = {
    status: jest.fn(),
    json: jest.fn(),
  };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  return response as unknown as Response & typeof response;
}

describe('createAdminErrorLogHandlers', () => {
  let root: string;
  let logs: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'admin-error-logs-'));
    logs = path.join(root, 'logs');
    await mkdir(logs);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('returns paginated safe metadata without raw messages or stacks', async () => {
    const rawMessage = 'resident phone +60123456789 and private request text';
    await writeFile(
      path.join(logs, 'error-2026-10-21.log'),
      [
        JSON.stringify({
          level: 'error',
          timestamp: '2026-10-21T08:00:00.000Z',
          message: `[whatsapp] ${rawMessage}`,
          name: 'ProviderError',
          code: 'UPSTREAM_TIMEOUT',
          request_id: 'req-123',
          stack: 'private stack',
        }),
        JSON.stringify({
          level: 'warn',
          timestamp: '2026-10-21T08:01:00.000Z',
          message: 'ignored',
        }),
        '{malformed',
      ].join('\n'),
    );
    const handlers = createAdminErrorLogHandlers({
      logDirectory: logs,
      now: () => new Date('2026-10-22T12:00:00.000Z'),
    });
    const res = createResponse();

    await handlers.getErrorLogs(
      { query: { from: '2026-10-21', to: '2026-10-21' } } as Pick<ServerRequest, 'query'>,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      records: [
        {
          timestamp: '2026-10-21T08:00:00.000Z',
          source: 'whatsapp',
          errorName: 'ProviderError',
          errorCode: 'UPSTREAM_TIMEOUT',
          requestId: 'req-123',
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
      retentionDays: 14,
      rawDetailsExposed: false,
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain(rawMessage);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('private stack');
  });

  it('reads valid compressed daily error logs as binary before decompressing', async () => {
    await writeFile(
      path.join(logs, 'error-2026-10-21.log.gz'),
      gzipSync(
        JSON.stringify({
          level: 'error',
          timestamp: '2026-10-21T08:00:00.000Z',
          message: '[scheduler] scheduled task failed',
          name: 'SchedulerError',
          code: 'TASK_FAILED',
        }),
      ),
    );
    const handlers = createAdminErrorLogHandlers({
      logDirectory: logs,
      now: () => new Date('2026-10-22T12:00:00.000Z'),
    });
    const res = createResponse();

    await handlers.getErrorLogs(
      { query: { from: '2026-10-21', to: '2026-10-21' } } as Pick<ServerRequest, 'query'>,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        records: [
          {
            timestamp: '2026-10-21T08:00:00.000Z',
            source: 'scheduler',
            errorName: 'SchedulerError',
            errorCode: 'TASK_FAILED',
            requestId: null,
          },
        ],
        total: 1,
      }),
    );
  });

  it('fails closed without exposing details when a compressed log is corrupt', async () => {
    await writeFile(path.join(logs, 'error-2026-10-21.log.gz'), Buffer.from('not a gzip file'));
    const handlers = createAdminErrorLogHandlers({
      logDirectory: logs,
      now: () => new Date('2026-10-22T12:00:00.000Z'),
    });
    const res = createResponse();

    await handlers.getErrorLogs(
      { query: { from: '2026-10-21', to: '2026-10-21' } } as Pick<ServerRequest, 'query'>,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ code: 'ERROR_LOGS_UNAVAILABLE' });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('gzip');
  });

  it('rejects invalid ranges and unknown query fields without reading logs', async () => {
    const handlers = createAdminErrorLogHandlers({
      logDirectory: path.join(root, 'missing'),
      now: () => new Date('2026-10-22T12:00:00.000Z'),
    });
    const res = createResponse();

    await handlers.getErrorLogs(
      {
        query: { from: '2026-10-01', to: '2026-10-22', secret: 'unexpected' },
      } as Pick<ServerRequest, 'query'>,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ code: 'ERROR_LOG_QUERY_INVALID' });
  });

  it('returns an empty page when no matching daily file exists', async () => {
    const handlers = createAdminErrorLogHandlers({
      logDirectory: logs,
      now: () => new Date('2026-10-22T12:00:00.000Z'),
    });
    const res = createResponse();

    await handlers.getErrorLogs(
      { query: { from: '2026-10-21', to: '2026-10-21' } } as Pick<ServerRequest, 'query'>,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ records: [], total: 0, rawDetailsExposed: false }),
    );
  });

  it('fails closed with a stable response if the log directory cannot be read', async () => {
    const handlers = createAdminErrorLogHandlers({
      logDirectory: path.join(root, 'missing'),
      now: () => new Date('2026-10-22T12:00:00.000Z'),
    });
    const res = createResponse();

    await handlers.getErrorLogs({ query: {} } as ServerRequest, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ code: 'ERROR_LOGS_UNAVAILABLE' });
  });
});
