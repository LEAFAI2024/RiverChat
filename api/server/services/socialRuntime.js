let socialAgentService;
let agentTriggerService;
let leafSocialAuthority;

function requireFunction(target, key) {
  const operation = target?.[key];
  if (typeof operation !== 'function') throw new Error('SOCIAL_RUNTIME_UNAVAILABLE');
  return operation;
}

module.exports = {
  registerSocialAgentService(service) {
    socialAgentService = service;
  },
  registerAgentTriggerService(service) {
    agentTriggerService = service;
  },
  registerLeafSocialAuthority(authority) {
    leafSocialAuthority = authority;
  },
  loadSocialSessionProof(...args) {
    return requireFunction(socialAgentService, 'loadSocialSessionProof')(...args);
  },
  authorizeSocialContinuation(...args) {
    return requireFunction(socialAgentService, 'authorizeSocialContinuation')(...args);
  },
  authorizeSocialReceive(...args) {
    return requireFunction(leafSocialAuthority, 'authorizeSocialReceive')(...args);
  },
  enqueueAgentTrigger(...args) {
    return requireFunction(agentTriggerService, 'enqueueAgentTrigger')(...args);
  },
  getAgentTriggerDelivery(...args) {
    return requireFunction(agentTriggerService, 'getAgentTriggerDelivery')(...args);
  },
  getSocialModelResult(...args) {
    return requireFunction(agentTriggerService, 'getSocialModelResult')(...args);
  },
};
