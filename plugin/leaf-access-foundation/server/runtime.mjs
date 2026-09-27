import { FoundationError } from './contracts.mjs';

export function assertSingleProcessRuntime(env = process.env) {
  if (env.LEAF_FOUNDATION_MULTI_PROCESS === 'true') {
    throw new FoundationError('CROSS_PROCESS_UNSUPPORTED', 'one PLUGIN_DATA directory must have one plugin process');
  }
}
