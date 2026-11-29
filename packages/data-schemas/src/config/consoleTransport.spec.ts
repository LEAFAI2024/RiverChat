import type winston from 'winston';

type ConsoleTransport = winston.transport & { silent?: boolean };

/**
 * The console transport is built once at module load from the environment, so
 * each case re-imports the logger with the env it is describing.
 */
const loadConsoleTransport = async (
  env: Record<string, string | undefined>,
): Promise<ConsoleTransport> => {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    previous[key] = process.env[key];
    if (value === undefined) {
      delete process.env[key];
      continue;
    }
    process.env[key] = value;
  }

  try {
    jest.resetModules();
    const { default: logger } = await import('./winston');
    return logger.transports.find(
      (candidate) => candidate.constructor.name === 'Console',
    ) as ConsoleTransport;
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
        continue;
      }
      process.env[key] = value;
    }
  }
};

describe('console transport level', () => {
  const baseEnv = { LOG_TO_FILE: 'false', CONSOLE_JSON: undefined, DEBUG_CONSOLE: undefined };

  it('preserves existing plain-console handling of BigInt and circular messages', async () => {
    const transport = await loadConsoleTransport(baseEnv);
    const format = transport.format!;
    const circular: { label: string; self?: object } = { label: 'cycle' };
    circular.self = circular;
    for (const message of [{ value: BigInt(1) }, circular, BigInt(1)]) {
      expect(() =>
        format.transform({ level: 'info', [Symbol.for('level')]: 'info', message }, format.options),
      ).not.toThrow();
    }
  });

  it.each(['plain', 'debug', 'json'])(
    'keeps structured lifecycle records complete in %s output',
    async (mode) => {
      const transport = await loadConsoleTransport({
        ...baseEnv,
        CONSOLE_JSON: mode === 'json' ? 'true' : undefined,
        DEBUG_CONSOLE: mode === 'debug' ? 'true' : undefined,
      });
      const format = transport.format!;
      const result = format.transform(
        {
          level: 'info',
          [Symbol.for('level')]: 'info',
          message: {
            event: 'browser_lifecycle',
            schema_version: 1,
            correlation_id: 'a8f3a11a-64a2-4cc3-935c-502171f21d08',
            request_ref: 'a3bd74cc-40a5-4ddf-b397-30c7f1758b42',
            stage: 'cleanup_verified',
            owner_bound: true,
            password: 'private-password-canary',
          },
        },
        format.options,
      );
      if (!result || typeof result !== 'object')
        throw new Error('Formatter did not produce a record');
      const text = String(result[Symbol.for('message')]);
      expect(text).toContain('"request_ref":"a3bd74cc-40a5-4ddf-b397-30c7f1758b42"');
      expect(text).toContain('"stage":"cleanup_verified"');
      expect(text).toContain('"owner_bound":true');
      expect(text).not.toContain('private-password-canary');
      expect(text).not.toContain('[truncated]');
      const uncolored = text.replace(/\u001b\[[0-9;]*m/g, '');
      const record = JSON.parse(
        uncolored.slice(uncolored.indexOf('{'), uncolored.lastIndexOf('}') + 1),
      );
      expect(mode === 'json' ? record.message : record).toMatchObject({
        event: 'browser_lifecycle',
        request_ref: 'a3bd74cc-40a5-4ddf-b397-30c7f1758b42',
        stage: 'cleanup_verified',
        owner_bound: true,
        password: '[REDACTED]',
      });
    },
  );

  it('defaults to info when nothing is set', async () => {
    const transport = await loadConsoleTransport({ ...baseEnv, CONSOLE_LOG_LEVEL: undefined });
    expect(transport.level).toBe('info');
    expect(transport.silent).toBeFalsy();
  });

  it('honors an explicit level', async () => {
    const transport = await loadConsoleTransport({ ...baseEnv, CONSOLE_LOG_LEVEL: 'error' });
    expect(transport.level).toBe('error');
  });

  it('silences the transport without handing winston an invalid level', async () => {
    const transport = await loadConsoleTransport({ ...baseEnv, CONSOLE_LOG_LEVEL: 'silent' });
    expect(transport.silent).toBe(true);
    expect(transport.level).toBe('info');
  });

  it('still defaults to debug under DEBUG_CONSOLE', async () => {
    const transport = await loadConsoleTransport({
      ...baseEnv,
      DEBUG_CONSOLE: 'true',
      CONSOLE_LOG_LEVEL: undefined,
    });
    expect(transport.level).toBe('debug');
  });

  it('lets an explicit level win over DEBUG_CONSOLE', async () => {
    const transport = await loadConsoleTransport({
      ...baseEnv,
      DEBUG_CONSOLE: 'true',
      CONSOLE_LOG_LEVEL: 'error',
    });
    expect(transport.level).toBe('error');
  });

  it('can be silenced under DEBUG_CONSOLE too', async () => {
    const transport = await loadConsoleTransport({
      ...baseEnv,
      DEBUG_CONSOLE: 'true',
      CONSOLE_LOG_LEVEL: 'silent',
    });
    expect(transport.silent).toBe(true);
  });

  it('falls back to the default rather than muting on an unknown level', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const transport = await loadConsoleTransport({ ...baseEnv, CONSOLE_LOG_LEVEL: 'warning' });
      expect(transport.level).toBe('info');
      expect(transport.silent).toBeFalsy();
    } finally {
      warn.mockRestore();
    }
  });
});
