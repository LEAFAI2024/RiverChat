const path = require('node:path');
const baseConfig = require('../jest.config.js');

module.exports = {
  ...baseConfig,
  rootDir: path.resolve(__dirname, '../..'),
  roots: ['<rootDir>/api', '<rootDir>/packages/api/src', '<rootDir>/config'],
  testMatch: [
    '<rootDir>/api/server/controllers/auth/LogoutController.leaf.spec.js',
    '<rootDir>/api/server/middleware/__tests__/buildEndpointOption.leaf-policy.spec.js',
    '<rootDir>/api/test/leaf-server-contracts/leaf-history.leaf.cjs',
    '<rootDir>/api/server/routes/__tests__/leaf-notebook-todos.contract.spec.js',
    '<rootDir>/api/test/leaf-server-contracts/leafAdmission.leaf.cjs',
    '<rootDir>/config/company-line-user-offboarding.spec.js',
  ],
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/api/test/jestSetup.js', '<rootDir>/api/test/__mocks__/logger.js'],
  moduleNameMapper: {
    '^~/data/auth\\.json$': '<rootDir>/api/__mocks__/auth.mock.json',
    '^openid-client/passport$': '<rootDir>/api/test/__mocks__/openid-client-passport.js',
    '^openid-client$': '<rootDir>/api/test/__mocks__/openid-client.js',
    '^~/stream/(.*)$': '<rootDir>/packages/api/src/stream/$1',
    '^~/(.*)$': '<rootDir>/api/$1',
  },
  transform: {
    '\\.(?:[jt]sx?|cjs)$': [
      'babel-jest',
      {
        configFile: false,
        babelrc: false,
        presets: [
          ['@babel/preset-env', { targets: { node: 'current' } }],
          '@babel/preset-typescript',
        ],
      },
    ],
  },
  collectCoverage: false,
  cache: false,
  clearMocks: true,
  testResultsProcessor: path.resolve(__dirname, '../../config/junit.cjs'),
};
