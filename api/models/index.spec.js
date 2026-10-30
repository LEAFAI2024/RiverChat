jest.mock('@librechat/data-schemas', () => ({
  createMethods: jest.fn(() => ({ withSystemRoleWritersFenced: jest.fn() })),
  createUserRoleMergeRuntimeOperator: jest.fn(),
}));
jest.mock('@librechat/api', () => ({
  matchModelName: jest.fn(),
  findMatchingPattern: jest.fn(),
  isDeploymentSkillId: jest.fn(),
  createMessageBudgetReader: jest.fn(() => ({ getBudget: jest.fn(), initialize: jest.fn() })),
  createUserRoleDirectoryReader: jest.fn(() => ({
    getDirectory: jest.fn(),
    initialize: jest.fn(),
  })),
}));
jest.mock('~/cache/getLogStores', () => jest.fn());

const { createMethods } = require('@librechat/data-schemas');
const { createMessageBudgetReader } = require('@librechat/api');
const { initializeMessageBudget } = require('./index');
const reader = createMessageBudgetReader.mock.results[0].value;
const { getMCPAppMessageBudget } = createMethods.mock.calls[0][1];

describe('message App budget dependency wiring', () => {
  it('passes the same reader to storage and initializer to the composition root', () => {
    expect(getMCPAppMessageBudget).toBe(reader.getBudget);
    expect(initializeMessageBudget).toBe(reader.initialize);
    expect(reader.getBudget).not.toHaveBeenCalled();
  });
});

const { createUserRoleDirectoryReader } = require('@librechat/api');
const { initializeUserRoleDirectory } = require('./index');
const directory = createUserRoleDirectoryReader.mock.results[0].value;
const roleDeps = createMethods.mock.calls[0][1];
const roleMethods = createMethods.mock.results[0].value;
it('injects the USER directory reader without reading configuration during model composition', () => {
  expect(roleDeps.getUserRoleDirectory).toBe(directory.getDirectory);
  expect(initializeUserRoleDirectory).toBe(directory.initialize);
  expect(directory.getDirectory).not.toHaveBeenCalled();
});

it('wires the role operator to the same directory reader, cache and shared lock', () => {
  const { createUserRoleMergeRuntimeOperator } = require('@librechat/data-schemas');
  const { createUserRoleMergeOperator } = require('./index');
  const cache = require('~/cache/getLogStores');
  createUserRoleMergeOperator('test-directory', 'shared');
  expect(createUserRoleMergeRuntimeOperator).toHaveBeenCalledWith(
    expect.anything(),
    {
      recordDirectory: 'test-directory',
      getUserRoleDirectory: directory.getDirectory,
      getCache: cache,
      withRoleWritersFenced: roleMethods.withSystemRoleWritersFenced,
    },
    'shared',
  );
});
