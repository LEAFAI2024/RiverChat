/** Connects a supplied Social worker to the existing shutdown coordinator. */
function createSocialTriggerHost({ createWorker, dependencies, options, registerShutdownTask }) {
  const worker = createWorker(dependencies, options);
  registerShutdownTask('social agent producer', () => worker.stop(), {
    phase: 'pre-drain',
    priority: 110,
  });
  return worker;
}

/**
 * Reads a completed Social Agent generation only from the fenced trigger result,
 * the exact generation job, and the persisted assistant message for that owner.
 */
function createSocialModelResultReader({
  createGenerationReader,
  readModelResult,
  getAdmission,
  getGenerationJob,
  getMessage,
}) {
  if (
    typeof createGenerationReader !== 'function' ||
    typeof readModelResult !== 'function' ||
    typeof getAdmission !== 'function' ||
    typeof getGenerationJob !== 'function' ||
    typeof getMessage !== 'function'
  ) {
    throw new Error('SOCIAL_MODEL_RESULT_READER_UNAVAILABLE');
  }
  const readGeneration = createGenerationReader(getGenerationJob);
  return (identity) =>
    readModelResult(
      {
        readAdmission: getAdmission,
        readGeneration,
        readMessage: async (userId, messageId) => {
          const message = await getMessage({ user: userId, messageId });
          if (!message || message.tenantId !== identity.tenantId) {
            return null;
          }
          return {
            user: String(message.user),
            conversationId: message.conversationId,
            messageId: message.messageId,
            isCreatedByUser: message.isCreatedByUser,
            error: message.error,
            unfinished: message.unfinished,
            text: message.text,
            content: message.content,
          };
        },
      },
      identity,
    );
}

module.exports = { createSocialTriggerHost, createSocialModelResultReader };
