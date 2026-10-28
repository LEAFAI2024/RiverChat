import { capabilityStore } from '../../middleware/capabilities';

/** A management decision must not reuse the request's earlier grant snapshot. */
export function withFreshCapability<T>(check: () => Promise<T>): Promise<T> {
  return capabilityStore.run({ principals: new Map(), results: new Map() }, check);
}
