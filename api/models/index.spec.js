jest.mock('@librechat/data-schemas', () => ({ createMethods: jest.fn(() => ({})) }));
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
it('injects the USER directory reader without reading configuration during model composition', () => {
  const directory = createUserRoleDirectoryReader.mock.results[0].value;
  expect(createMethods.mock.calls[0][1].getUserRoleDirectory).toBe(directory.getDirectory);
  expect(initializeUserRoleDirectory).toBe(directory.initialize);
  expect(directory.getDirectory).not.toHaveBeenCalled();
});
