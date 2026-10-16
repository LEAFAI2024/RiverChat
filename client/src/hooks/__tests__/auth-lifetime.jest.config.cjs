const path = require('node:path');

// From the repository root in PowerShell; this writes a regular XML report under %TEMP%:
// $env:JEST_JUNIT_OUTPUT_FILE = Join-Path $env:TEMP 'librechat-auth-lifetime.xml'
// node node_modules/jest/bin/jest.js --config client/src/hooks/__tests__/auth-lifetime.jest.config.cjs --runInBand --testResultsProcessor 'D:\LIN_RD\LEAF\LibreChat\config\junit.cjs'
module.exports = {
  rootDir: path.resolve(__dirname, '../../..'),
  testMatch: ['<rootDir>/src/hooks/__tests__/AuthContext.lifetime.spec.tsx'],
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: ['<rootDir>/test/setupTests.js'],
  moduleNameMapper: {
    '^~/(.*)$': '<rootDir>/src/$1',
    '^librechat-data-provider$': '<rootDir>/../packages/data-provider/src/index.ts',
  },
  transform: {
    '\\.[jt]sx?$': [
      'babel-jest',
      {
        configFile: false,
        babelrc: false,
        presets: [
          ['@babel/preset-env', { targets: { node: 'current' } }],
          ['@babel/preset-react', { runtime: 'automatic' }],
          '@babel/preset-typescript',
        ],
        plugins: [
          path.resolve(__dirname, '../../../test/babel-plugin-transform-import-meta-hot.cjs'),
        ],
      },
    ],
  },
  collectCoverage: false,
  cache: false,
  clearMocks: true,
};
