const mockAuthorizeFilexRole = jest.fn();
const mockIsFilexProjectEnabled = jest.fn();
const mockIsProjectMember = jest.fn();
const mockRouteHandler = jest.fn();
const mockCreateFilexHandlers = jest.fn(() => ({
  listEntries: mockRouteHandler,
  searchEntries: mockRouteHandler,
  readFile: mockRouteHandler,
}));
const mockCreateFilexNativeHandlers = jest.fn(() => ({
  session: mockRouteHandler,
  pluginActions: mockRouteHandler,
  write: mockRouteHandler,
  operations: mockRouteHandler,
  read: mockRouteHandler,
}));
const mockCreateFilexUploadHandlers = jest.fn(() => ({
  capability: mockRouteHandler,
  multipart: mockRouteHandler,
  native: mockRouteHandler,
}));
const mockCreateFilexRealtimeHandlers = jest.fn(() => ({
  ticket: mockRouteHandler,
  attach: jest.fn(),
  close: jest.fn(),
}));
const mockCreateFilexAccess = jest.fn(() => jest.fn());
const mockCreateOnlyOfficeRouter = jest.fn(() => require('express').Router());
const mockGetFilexConfigForRequest = jest.fn();

jest.mock(
  '@librechat/api',
  () => ({
    createFilexHandlers: (...args) => mockCreateFilexHandlers(...args),
    createFilexNativeHandlers: (...args) => mockCreateFilexNativeHandlers(...args),
    createFilexUploadHandlers: (...args) => mockCreateFilexUploadHandlers(...args),
    createFilexRealtimeHandlers: (...args) => mockCreateFilexRealtimeHandlers(...args),
    createFilexRealtimeAuthenticator: jest.fn(),
    createFilexAccess: (...args) => mockCreateFilexAccess(...args),
    createOnlyOfficeStorage: jest.fn(() => ({})),
    createOnlyOfficeRouter: (...args) => mockCreateOnlyOfficeRouter(...args),
  }),
  { virtual: true },
);
jest.mock('librechat-data-provider', () => ({
  configSchema: { shape: { filex: { parse: jest.fn() } } },
}));
jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn() } }));
jest.mock('~/server/middleware', () => ({ requireJwtAuth: jest.fn() }));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));
jest.mock('~/server/services/leaf', () => ({
  resolveFilexPrincipal: jest.fn(),
  getFilexConfigForRequest: mockGetFilexConfigForRequest,
  authorizeFilexRole: mockAuthorizeFilexRole,
  isFilexProjectEnabled: mockIsFilexProjectEnabled,
  isFilexProjectMember: mockIsProjectMember,
}));
jest.mock('~/models', () => ({}));
jest.mock('~/server/services/Files/strategies', () => ({ getStrategyFunctions: jest.fn() }));
jest.mock('~/server/utils/getFileStrategy', () => ({ getFileStrategy: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
});

it('injects project role and membership authorization into every FileX route factory', () => {
  jest.isolateModules(() => require('../filex'));

  for (const createHandlers of [
    mockCreateFilexHandlers,
    mockCreateFilexNativeHandlers,
    mockCreateFilexUploadHandlers,
    mockCreateFilexRealtimeHandlers,
  ]) {
    expect(createHandlers).toHaveBeenCalledTimes(1);
    expect(createHandlers.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        authorizeFilexRole: mockAuthorizeFilexRole,
        isFilexProjectEnabled: mockIsFilexProjectEnabled,
        isProjectMember: mockIsProjectMember,
      }),
    );
  }
});

it('loads FileX configuration from the authenticated project request for native routes', async () => {
  const request = { user: { _id: 'river-user' } };
  const config = { resources: [{ id: 'project-764', rootPath: 'LEAF AI://Projects/764' }] };
  mockGetFilexConfigForRequest.mockResolvedValue(config);
  jest.isolateModules(() => require('../filex'));

  const getConfig = mockCreateFilexNativeHandlers.mock.calls[0][0].getConfig;
  await expect(getConfig(request)).resolves.toBe(config);
  expect(mockGetFilexConfigForRequest).toHaveBeenCalledWith(request, undefined);
});

it('loads FileX configuration from the authenticated project request for Office routes', async () => {
  const request = { user: { _id: 'river-user' } };
  const config = { resources: [{ id: 'project-764', rootPath: 'LEAF AI://Projects/764' }] };
  mockGetFilexConfigForRequest.mockResolvedValue(config);
  jest.isolateModules(() => require('../onlyoffice'));

  const getConfig = mockCreateFilexAccess.mock.calls[0][0].getConfig;
  await expect(getConfig(request)).resolves.toBe(config);
  expect(mockGetFilexConfigForRequest).toHaveBeenCalledWith(request, undefined);
});

it('routes the native FileX plugin action list through the project-scoped handler', () => {
  jest.isolateModules(() => {
    const router = require('../filex');
    const layer = router.stack.find(
      ({ route }) => route?.path instanceof RegExp && route.path.test('/native/764/api/files/plugins/actions'),
    );

    expect(layer?.route?.methods.get).toBe(true);
    expect(layer?.route?.stack[0]?.handle).toBe(mockRouteHandler);
  });
});

it('injects project role and membership authorization into OnlyOffice FileX access', () => {
  jest.isolateModules(() => require('../onlyoffice'));

  expect(mockCreateFilexAccess).toHaveBeenCalledTimes(1);
  expect(mockCreateFilexAccess.mock.calls[0][0]).toEqual(
    expect.objectContaining({
      authorizeFilexRole: mockAuthorizeFilexRole,
      isFilexProjectEnabled: mockIsFilexProjectEnabled,
      isProjectMember: mockIsProjectMember,
    }),
  );
  expect(mockCreateOnlyOfficeRouter).toHaveBeenCalledTimes(1);
});
