import { createStorageAtom } from './jotai-utils';

const DEFAULT_AUTO_SCROLL = true;

/**
 * Whether an in-progress assistant response follows the newest message.
 * Persisted under the same `autoScroll` key the Recoil atom used, so a stored
 * preference survives the migration.
 */
export const autoScrollAtom = createStorageAtom<boolean>('autoScroll', DEFAULT_AUTO_SCROLL);
