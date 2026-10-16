const path = require('node:path');
const sharedConfig = require('../../../jest.config.cjs');

module.exports = {
  ...sharedConfig,
  rootDir: path.resolve(__dirname, '../../..'),
  testMatch: [
    '<rootDir>/src/components/Leaf/**/*.spec.tsx',
    '<rootDir>/src/data-provider/Leaf/**/*.spec.ts',
    '<rootDir>/src/data-provider/Leaf/**/*.spec.tsx',
  ],
  testPathIgnorePatterns: ['\\.integration\\.spec\\.tsx?$'],
  collectCoverage: false,
  maxWorkers: 1,
};
