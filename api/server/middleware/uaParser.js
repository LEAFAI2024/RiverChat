const uap = require('ua-parser-js');
const { ViolationTypes } = require('librechat-data-provider');
const { createUserAgentMiddleware, handleError } = require('@librechat/api');
const { logViolation } = require('../../cache');

/**
 * Middleware to parse User-Agent header and check if it's from a recognized browser.
 * If the User-Agent is not recognized as a browser, logs a violation and sends an error response.
 *
 * @function
 * @async
 * @param {Object} req - Express request object.
 * @param {Object} res - Express response object.
 * @param {Function} next - Express next middleware function.
 * @returns {void} Sends an error response if the User-Agent is not recognized as a browser.
 *
 * @example
 * app.use(uaParser);
 */
module.exports = createUserAgentMiddleware({
  parseUserAgent: (userAgent) => uap(userAgent),
  logViolation,
  violationType: ViolationTypes.NON_BROWSER,
  getViolationScore: () => process.env.NON_BROWSER_VIOLATION_SCORE ?? 20,
  handleError,
});
