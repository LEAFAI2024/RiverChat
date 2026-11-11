const { legacyAssistantInstructions } = require('@librechat/api');
const LOCAL_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const ZONED_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function hasValidWallClock(timestamp) {
  const wallClock = timestamp.slice(0, 19);
  const parsed = new Date(`${wallClock}Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 19) === wallClock;
}

/**
 * Validates a bounded timestamp while preserving the client's local wall-clock
 * format or canonicalizing an explicitly zoned value to UTC.
 *
 * @param {unknown} clientTimestamp
 * @returns {string | undefined}
 */
function normalizeClientTimestamp(clientTimestamp) {
  if (typeof clientTimestamp !== 'string' || clientTimestamp.length > 64) {
    return undefined;
  }

  if (LOCAL_TIMESTAMP.test(clientTimestamp)) {
    return hasValidWallClock(clientTimestamp) ? clientTimestamp : undefined;
  }

  if (!ZONED_TIMESTAMP.test(clientTimestamp) || !hasValidWallClock(clientTimestamp)) {
    return undefined;
  }

  const parsed = new Date(clientTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed.toISOString();
}

function getTimestampOrNow(clientTimestamp) {
  return normalizeClientTimestamp(clientTimestamp) ?? new Date().toISOString();
}

/**
 * Obtains the date string in 'YYYY-MM-DD' format.
 *
 * @param {string} [clientTimestamp] - Optional ISO timestamp string.
 * @returns {string} - The date string in 'YYYY-MM-DD' format.
 */
function getDateStr(clientTimestamp) {
  return getTimestampOrNow(clientTimestamp).slice(0, 10);
}

/**
 * Obtains the time string in 'HH:MM:SS' format.
 *
 * @param {string} [clientTimestamp] - Optional ISO timestamp string.
 * @returns {string} - The time string in 'HH:MM:SS' format.
 */
function getTimeStr(clientTimestamp) {
  return getTimestampOrNow(clientTimestamp).slice(11, 19);
}

/**
 * Creates the body object for a run request.
 *
 * @param {Object} options - The options for creating the run body.
 * @param {string} options.assistant_id - The assistant ID.
 * @param {string} options.model - The model name.
 * @param {string} [options.promptPrefix] - The prompt prefix to include.
 * @param {string} [options.instructions] - The instructions to include.
 * @param {Object} [options.endpointOption={}] - The endpoint options.
 * @param {number} [options.turnStartedAt] - Server-captured turn start in milliseconds.
 * @param {string} [options.timezone] - User's IANA timezone, when available.
 *
 * @returns {Object} - The constructed body object for the run request.
 */
const createRunBody = ({
  assistant_id,
  model,
  promptPrefix,
  instructions,
  endpointOption = {},
  turnStartedAt,
  timezone,
}) => {
  const body = {
    assistant_id,
    model,
  };

  const systemInstructions = legacyAssistantInstructions({
    turnStartedAt,
    timezone,
    promptPrefix,
    artifactsPrompt: endpointOption.artifactsPrompt,
  });

  if (systemInstructions.trim()) {
    body.additional_instructions = systemInstructions.trim();
  }

  if (instructions) {
    body.instructions = instructions;
  }

  return body;
};

module.exports = { createRunBody, getDateStr, getTimeStr, normalizeClientTimestamp };
