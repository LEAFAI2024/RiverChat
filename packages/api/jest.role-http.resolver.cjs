const path = require('node:path');

module.exports = (request, options) => {
  if (request.startsWith('~/')) {
    const schemas = path.resolve(__dirname, '../data-schemas/src');
    const api = path.resolve(__dirname, 'src');
    const root =
      options.basedir === schemas || options.basedir.startsWith(schemas + path.sep) ? schemas : api;
    return options.defaultResolver(path.join(root, request.slice(2)), options);
  }
  return options.defaultResolver(request, options);
};
