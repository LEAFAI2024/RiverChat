const mockHasCapability = jest.fn().mockResolvedValue(true);
let mockBoundNativeNamespaceResolver;
const mockBindRegisteredLeafNamespaceResolver = jest.fn((resolver) => {
  mockBoundNativeNamespaceResolver = resolver;
});
let mockRuntimeOptions;
const mockResolveRegisteredNativeNamespace = jest.fn();

const mockCreateLeafRuntime = jest.fn((options) => {
  mockRuntimeOptions = options;
  return { resolveRegisteredNativeNamespace: mockResolveRegisteredNativeNamespace };
});

const mockCreateWhatsAppCompanyLineAdminAccess = jest.fn(() => ({
  authorize: jest.fn().mockResolvedValue(true),
}));

const mockDataSchemas = new Proxy(
  {
    logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
    runAsSystem: jest.fn(),
    tenantStorage: { run: (_context, callback) => callback(), getStore: () => undefined },
    SystemCapabilities: { READ_AGENTS: 'read:agents', MANAGE_AGENTS: 'manage:agents' },
  },
  {
    get(target, key) {
      if (Reflect.has(target, key)) return Reflect.get(target, key);
      return jest.fn();
    },
  },
);

const mockApi = new Proxy(
  {
    createLeafRuntime: mockCreateLeafRuntime,
    createWhatsAppCompanyLineAdminAccess: mockCreateWhatsAppCompanyLineAdminAccess,
    createWhatsAppCompanyLineAdminUserResolvers: jest.fn(() => ({})),
  },
  {
    get(target, key) {
      if (Reflect.has(target, key)) return Reflect.get(target, key);
      return jest.fn();
    },
  },
);

const mockGenericModule = () =>
  new Proxy({}, { get: (_target, key) => (key === '__esModule' ? false : jest.fn()) });

jest.mock('mongoose', () => ({
  Types: {
    ObjectId: class ObjectId {
      toString() {
        return 'test-id';
      }
    },
  },
  connection: {},
  model: jest.fn(() => ({})),
}));
jest.mock('@librechat/data-schemas', () => mockDataSchemas);
jest.mock('@librechat/api', () => mockApi);
jest.mock('librechat-data-provider', () => mockGenericModule());
jest.mock('~/models', () => mockGenericModule());
jest.mock('~/server/middleware/roles/capabilities', () => ({ hasCapability: mockHasCapability }));
jest.mock('~/server/services/Agents/triggers', () => mockGenericModule());
jest.mock('~/server/services/PermissionService', () => mockGenericModule());
jest.mock('~/server/controllers/ModelController', () => mockGenericModule());
jest.mock('~/server/services/Config', () => mockGenericModule());
jest.mock('~/server/controllers/agents/steer', () => mockGenericModule());
jest.mock('~/server/controllers/agents/agentMessageActionAccess', () => mockGenericModule());
jest.mock('~/server/controllers/auth/LoginController', () => mockGenericModule());
jest.mock('~/cache/getLogStores', () => mockGenericModule());
jest.mock('~/server/middleware', () => mockGenericModule());
jest.mock('~/server/services/Files/strategies', () => mockGenericModule());
jest.mock('~/server/controllers/assistants/helpers', () => mockGenericModule());
jest.mock('../voiceConversation', () => mockGenericModule());
jest.mock('../../../utils/whatsappStatusLog', () => mockGenericModule());
jest.mock('../leafNamespaceResolver', () => ({ bind: mockBindRegisteredLeafNamespaceResolver }));
jest.mock('../projectAssistantPermissions', () => mockGenericModule());

const { SystemCapabilities } = require('@librechat/data-schemas');
require('../leaf');

describe('LEAF project assistant assignment capabilities', () => {
  it('binds the composed native namespace resolver before serving requests', () => {
    expect(mockBoundNativeNamespaceResolver).toBe(mockResolveRegisteredNativeNamespace);
  });

  beforeEach(() => {
    mockHasCapability.mockReset().mockResolvedValue(true);
  });

  it.each([
    ['read', { id: 'tenant-user', tenantId: 'tenant-a' }, SystemCapabilities.READ_AGENTS, false],
    ['manage', { id: 'platform-user' }, SystemCapabilities.MANAGE_AGENTS, true],
  ])(
    'checks the %s capability for the matching principal scope',
    async (permission, user, capability, platformOnly) => {
      const allowed =
        await mockRuntimeOptions.whatsappCompanyLineAdmin.authorizeProjectAssistantAssignments(
          { user },
          { tenantId: 'tenant-a' },
          permission,
        );

      expect(allowed).toBe(true);
      expect(mockCreateWhatsAppCompanyLineAdminAccess).toHaveBeenCalled();
      expect(mockHasCapability).toHaveBeenCalledWith(user, capability, { platformOnly });
    },
  );
});
