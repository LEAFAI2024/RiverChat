import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { logger } from '@librechat/data-schemas';
import { lstat, readdir } from 'node:fs/promises';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { getSafeErrorMetadata } from '~/utils/errors';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LOG_DAYS = 14;
const MAX_LIMIT = 100;
const MAX_OFFSET = 1000;
const LOG_FILE_PATTERN = /^error-(\d{4}-\d{2}-\d{2})\.log(?:\.\d+)?(?:\.gz)?$/;
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/;
const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,100}$/;
const SAFE_REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface AdminErrorLogQuery {
  from: Date;
  to: Date;
  source?: string;
  limit: number;
  offset: number;
}

export interface AdminErrorLogRecord {
  timestamp: string;
  source: string;
  errorName: string;
  errorCode: string | null;
  requestId: string | null;
}

export interface AdminErrorLogPage {
  records: AdminErrorLogRecord[];
  total: number;
  limit: number;
  offset: number;
  retentionDays: number;
  rawDetailsExposed: false;
}

function safeString(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

/** Only structured identifiers are returned; raw messages and stacks can contain user data. */
function toSafeRecord(value: unknown): AdminErrorLogRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const entry = value as Record<string, unknown>;
  if (entry.level !== 'error' || typeof entry.timestamp !== 'string') {
    return null;
  }
  const timestamp = new Date(entry.timestamp);
  if (Number.isNaN(timestamp.getTime())) {
    return null;
  }

  const message = typeof entry.message === 'string' ? entry.message : '';
  const sourceMatch = /^\[([A-Za-z0-9_-]{1,40})\]/.exec(message);
  const errorName = safeString(entry.name, SAFE_NAME) ?? 'ApplicationError';
  return {
    timestamp: timestamp.toISOString(),
    source: sourceMatch?.[1] ?? 'application',
    errorName,
    errorCode: safeString(entry.code, SAFE_CODE),
    requestId: safeString(entry.request_id ?? entry.requestId, SAFE_REQUEST_ID),
  };
}

function parseDay(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const result = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(result.getTime()) || result.toISOString().slice(0, 10) !== value
    ? null
    : result;
}

function parseNonNegativeInt(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) {
    return null;
  }
  const number = Number(value);
  return number <= max ? number : null;
}

type ParsedQuery = { ok: true; value: AdminErrorLogQuery } | { ok: false };

function parseQuery(query: Record<string, unknown>, now: Date): ParsedQuery {
  const allowed = new Set(['from', 'to', 'source', 'limit', 'offset']);
  if (Object.keys(query).some((key) => !allowed.has(key))) {
    return { ok: false };
  }
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const toDay = query.to === undefined ? today : parseDay(query.to);
  const fromDay =
    query.from === undefined
      ? new Date(toDay?.getTime() ?? today.getTime() - 6 * DAY_MS)
      : parseDay(query.from);
  const to = toDay && new Date(toDay.getTime() + DAY_MS);
  if (!fromDay || !to || fromDay >= to || to.getTime() - fromDay.getTime() > MAX_LOG_DAYS * DAY_MS) {
    return { ok: false };
  }

  let source: string | undefined;
  if (query.source !== undefined) {
    if (typeof query.source !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(query.source)) {
      return { ok: false };
    }
    source = query.source;
  }
  const limit = parseNonNegativeInt(query.limit, 50, MAX_LIMIT);
  const offset = parseNonNegativeInt(query.offset, 0, MAX_OFFSET);
  if (limit === null || limit < 1 || offset === null) {
    return { ok: false };
  }
  return { ok: true, value: { from: fromDay, to, source, limit, offset } };
}

async function readLines(filePath: string, compressed: boolean): Promise<AsyncIterable<string>> {
  const file = createReadStream(filePath, { encoding: 'utf8' });
  const stream = compressed ? file.pipe(createGunzip()) : file;
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  return lines;
}

/** Reads the existing 14-day, rotating Winston error files and emits only safe metadata. */
export function createAdminErrorLogHandlers(deps: {
  logDirectory: string;
  now?: () => Date;
}): {
  getErrorLogs: (req: Pick<ServerRequest, 'query'>, res: Response) => Promise<Response>;
} {
  async function getErrorLogs(
    req: Pick<ServerRequest, 'query'>,
    res: Response,
  ): Promise<Response> {
    const query = parseQuery(req.query, (deps.now ?? (() => new Date()))());
    if (!query.ok) {
      return res.status(400).json({ code: 'ERROR_LOG_QUERY_INVALID' });
    }

    try {
      const names = await readdir(deps.logDirectory);
      const candidates = names
        .map((name) => ({ name, match: LOG_FILE_PATTERN.exec(name) }))
        .filter((entry) => entry.match !== null)
        .filter((entry) => {
          const day = parseDay(entry.match?.[1]);
          return day !== null && day >= query.value.from && day < query.value.to;
        })
        .sort((left, right) => right.name.localeCompare(left.name));
      const files: typeof candidates = [];
      for (const candidate of candidates) {
        const filePath = path.join(deps.logDirectory, candidate.name);
        try {
          const stats = await lstat(filePath);
          if (stats.isFile()) {
            files.push(candidate);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
          }
        }
      }

      const keepCount = query.value.offset + query.value.limit + 1;
      const newest: AdminErrorLogRecord[] = [];
      let total = 0;
      for (const file of files) {
        const filePath = path.join(deps.logDirectory, file.name);
        try {
          for await (const line of await readLines(filePath, file.name.endsWith('.gz'))) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(line);
            } catch {
              continue;
            }
            const record = toSafeRecord(parsed);
            if (
              !record ||
              record.timestamp < query.value.from.toISOString() ||
              record.timestamp >= query.value.to.toISOString() ||
              (query.value.source && record.source !== query.value.source)
            ) {
              continue;
            }
            total++;
            newest.push(record);
            if (newest.length > keepCount) {
              newest.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
              newest.length = keepCount;
            }
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
          }
        }
      }
      newest.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
      return res.status(200).json({
        records: newest.slice(query.value.offset, query.value.offset + query.value.limit),
        total,
        limit: query.value.limit,
        offset: query.value.offset,
        retentionDays: MAX_LOG_DAYS,
        rawDetailsExposed: false,
      } satisfies AdminErrorLogPage);
    } catch (error) {
      logger.error('[adminErrorLogs] Failed to read error logs', getSafeErrorMetadata(error));
      return res.status(500).json({ code: 'ERROR_LOGS_UNAVAILABLE' });
    }
  }

  return { getErrorLogs };
}
