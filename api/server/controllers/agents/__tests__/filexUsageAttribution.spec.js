const mockFilexTools = new Set([
  'leaf_filex_list',
  'leaf_filex_search',
  'leaf_filex_info',
  'leaf_filex_read',
  'leaf_filex_open_folder',
  'leaf_filex_copy',
  'leaf_filex_move',
  'leaf_filex_delete',
  'leaf_filex_create_folder',
  'leaf_filex_create_file',
  'leaf_filex_operation_status',
]);

jest.mock('@librechat/api', () => ({
  HOST_FILE_AUTHORING_ARTIFACT_KEY: '__host_file_authoring__',
  isFilexCapabilityToolName: (name) => mockFilexTools.has(name),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('librechat-data-provider', () => ({
  Tools: {},
  StepTypes: {},
  StepEvents: {},
  ContentTypes: {},
  FileContext: {},
  ErrorTypes: {},
  UsageEvents: {},
  getRunStepDurationMs: jest.fn(),
  getRunStepCloseMetadata: jest.fn(),
}));

jest.mock('@librechat/agents', () => ({
  GraphEvents: {},
  GraphNodeKeys: {},
  createContentAggregator: jest.fn(),
  summarizeEvent: jest.fn(),
}));

jest.mock('nanoid', () => ({ nanoid: jest.fn(() => 'mock-id') }));
jest.mock('~/server/services/Files/Citations', () => ({ processFileCitations: jest.fn() }));
jest.mock('~/server/services/Files/Code/process', () => ({
  processCodeOutput: jest.fn(),
  runPreviewFinalize: jest.fn(),
}));
jest.mock('~/server/services/Files/Code/preflight', () => ({ preflightCodeOutputBatch: jest.fn() }));
jest.mock('~/server/services/Files/process', () => ({ saveBase64Image: jest.fn() }));

const {
  createToolEndCallback,
  createResponsesToolEndCallback,
} = require('../callbacks');

describe('FileX usage attribution from server tool-end results', () => {
  it.each([
    ['Agent', createToolEndCallback],
    ['Responses', createResponsesToolEndCallback],
  ])('%s marks FileX output and ignores Browser, unknown, and absent output', async (_, factory) => {
    const req = { user: { id: 'user-1' } };
    const res = { headersSent: false, write: jest.fn() };
    const params = { req, res, artifactPromises: [] };
    const callback = factory(params);

    await callback({ output: { name: 'browser' } });
    await callback({ output: { name: 'leaf_filex_unknown' } });
    await callback({});
    expect(req._serverFilexToolExecuted).toBeUndefined();

    await callback({ output: { name: 'leaf_filex_read', error: { code: 'FILEX_UNAVAILABLE' } } });
    expect(req._serverFilexToolExecuted).toBe(true);
  });
});
