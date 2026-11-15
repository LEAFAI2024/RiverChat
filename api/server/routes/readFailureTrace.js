const { randomUUID } = require('node:crypto');
const { getRequestId } = require('@librechat/data-schemas');

/** Records only fixed endpoint, method, request ID, and failed HTTP status. */
function readFailureTrace(path, logger, shouldTrace = () => true) {
  return (req, res, next) => {
    if (!shouldTrace(req)) return next();
    const currentId = getRequestId();
    const requestId = typeof currentId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(currentId) ? currentId : randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.once('finish', () => {
      if (res.statusCode >= 400) {
        logger.warn(`[access-read] request failed method=GET path=${path} status=${res.statusCode} failure_kind=${res.statusCode >= 500 ? 'http_5xx' : 'http_4xx'} request_id=${requestId}`);
      }
    });
    return next();
  };
}

module.exports = { readFailureTrace };
