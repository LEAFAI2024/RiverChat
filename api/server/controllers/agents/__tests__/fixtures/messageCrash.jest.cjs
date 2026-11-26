const path = require('node:path');
const rootDir = path.resolve(__dirname, '../../../../..');
const base = require(path.join(rootDir, 'jest.config.js'));
const mapper = { ...base.moduleNameMapper };
delete mapper['~/(.*)'];

module.exports = {
  ...base,
  rootDir,
  moduleNameMapper: mapper,
  resolver: path.join(__dirname, 'messageCrash.resolver.cjs'),
  transformIgnorePatterns: [],
  testResultsProcessor: path.join(rootDir, '../config/junit.cjs'),
};
