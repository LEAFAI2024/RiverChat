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
function createSocialNativeMessageReader({ readPrincipal, resolveScope, runScoped, getMessage }) {
  return async ({ user, messageId, identity }) => {
    if (user !== identity.userId) return null;
    const principal = await readPrincipal(user);
    if (!principal || principal.id !== user) return null;
    const nativeDataScope = await resolveScope(user, principal.tenantId);
    const message = await runScoped(
      { tenantId: identity.tenantId, userId: user, nativeDataScope },
      () => getMessage({ user, messageId }),
    );
    if (
      !message ||
      (nativeDataScope.kind === 'absent'
        ? message.tenantId !== undefined
        : message.tenantId !== nativeDataScope.tenantId)
    )
      return null;
    return message;
  };
}

function createSocialModelResultReader({
  createGenerationReader,
  readModelResult,
  getAdmission,
  getGenerationJob,
  authorizeGenerationTenant,
  getMessage,
}) {
  if (
    typeof createGenerationReader !== 'function' ||
    typeof readModelResult !== 'function' ||
    typeof getAdmission !== 'function' ||
    typeof getGenerationJob !== 'function' ||
    typeof authorizeGenerationTenant !== 'function' ||
    typeof getMessage !== 'function'
  ) {
    throw new Error('SOCIAL_MODEL_RESULT_READER_UNAVAILABLE');
  }
  const readGeneration = createGenerationReader(getGenerationJob);
  return (identity) =>
    readModelResult(
      {
        readAdmission: getAdmission,
        authorizeGenerationTenant,
        readGeneration,
        readMessage: async (userId, messageId) => {
          const message = await getMessage({ user: userId, messageId, identity });
          if (!message) {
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

module.exports = {
  createSocialTriggerHost,
  createSocialModelResultReader,
  createSocialNativeMessageReader,
};
