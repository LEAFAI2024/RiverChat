import config from './jest.config.mjs';

export default {
  ...config,
  globalSetup: undefined,
  moduleNameMapper: {
    ...config.moduleNameMapper,
    '^librechat-data-provider$': '<rootDir>/../data-provider/src/index.ts',
  },
};
