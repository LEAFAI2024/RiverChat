import { spawnSync } from 'node:child_process';

jest.mock('@librechat/client', () => ({ useToastContext: jest.fn() }));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetCustomConfigSpeechQuery: jest.fn(),
}));
jest.mock('~/hooks', () => ({ useLocalize: jest.fn() }));
jest.mock('~/store', () => ({ __esModule: true, default: {} }));

describe('browser speech module startup', () => {
  it('reproduces the dependency import failure without Jest transforming it', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        'delete globalThis.regeneratorRuntime; try { require(process.argv[1]); process.exitCode = 2; } catch (error) { process.stdout.write(error.message); if (!/regeneratorRuntime/.test(error.message)) process.exitCode = 1; }',
        require.resolve('react-speech-recognition'),
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('regeneratorRuntime is not defined');
  });

  it('loads the real speech dependency with no pre-existing generator runtime', () => {
    const browserGlobal = globalThis as typeof globalThis & { regeneratorRuntime?: unknown };
    const previous = browserGlobal.regeneratorRuntime;
    delete browserGlobal.regeneratorRuntime;
    try {
      jest.isolateModules(() => {
        // Do not mock speech recognition: it reads regeneratorRuntime during import.
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- load inside the isolated registry
        expect(() => require('./useSpeechToTextBrowser')).not.toThrow();
        expect(browserGlobal.regeneratorRuntime).toBeDefined();
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- inspect the same isolated dependency
        const speech = require('react-speech-recognition').default;
        expect(typeof speech.startListening).toBe('function');
      });
    } finally {
      if (previous === undefined) delete browserGlobal.regeneratorRuntime;
      else browserGlobal.regeneratorRuntime = previous;
    }
  });
});
