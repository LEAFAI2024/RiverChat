export {
  Constants,
  DEFAULT_HISTORY_CACHE_RECENT,
  DEFAULT_HISTORY_MESSAGE_CACHE_LIMIT,
  DEFAULT_HISTORY_CACHE_TTL_MS,
} from '../../packages/data-provider/src/config';
export { QueryKeys } from '../../packages/data-provider/src/keys';
// Only the external HTTP transport is substituted; paging/retention/controller modules are real.
export const nextLatest = { failure: false, delay: false };
export const dataService = {
  listMessages: async (params: Record<string, string | number>) => {
    const query = new URLSearchParams(
      Object.entries(params).map(([key, value]) => [key, String(value)]),
    );
    if (!params.cursor && nextLatest.failure) {
      query.set('failure', '1');
      nextLatest.failure = false;
    }
    if (!params.cursor && nextLatest.delay) {
      query.set('delay', '1');
      nextLatest.delay = false;
    }
    const result = await fetch(`/fixture/messages?${query}`);
    if (!result.ok) throw new Error(`Synthetic transport HTTP ${result.status}`);
    return result.json();
  },
};
