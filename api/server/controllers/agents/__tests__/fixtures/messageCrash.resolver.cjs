const path = require('node:path');
const root = path.resolve(__dirname, '../../../../../..');

module.exports = (request, options) => {
  const packages = {
    '@librechat/api': 'api',
    '@librechat/data-schemas': 'data-schemas',
    'librechat-data-provider': 'data-provider',
  };
  if (packages[request]) {
    request = path.join(root, 'packages', packages[request], 'src/index.ts');
  } else if (request.startsWith('~/')) {
    const workspace = ['api', 'data-schemas', 'data-provider'].find((name) =>
      options.basedir.startsWith(path.join(root, 'packages', name) + path.sep),
    );
    request = workspace
      ? path.join(root, 'packages', workspace, 'src', request.slice(2))
      : path.join(root, 'api', request.slice(2));
  } else if (
    request === 'winston-daily-rotate-file' &&
    process.env.RIVERCHAT_TEST_ROTATING_LOGGER
  ) {
    request = process.env.RIVERCHAT_TEST_ROTATING_LOGGER;
  }
  return options.defaultResolver(request, options);
};
