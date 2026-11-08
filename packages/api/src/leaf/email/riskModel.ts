import type { ClientOptions } from '@librechat/agents';

/** Reuse server-resolved credentials and endpoint identity, without chat tool bindings. */
export function privateEmailRiskModelOptions(options: ClientOptions): ClientOptions {
  const isolated = { ...options, streaming: false };
  for (const field of [
    'tools',
    'tool_choice',
    'toolChoice',
    'plugins',
    'modelKwargs',
    'additionalModelRequestFields',
    'includeServerSideToolInvocations',
    'responseFormat',
    'response_format',
    'functions',
    'function_call',
    'functionCall',
  ]) {
    Reflect.deleteProperty(isolated, field);
  }
  return isolated;
}
