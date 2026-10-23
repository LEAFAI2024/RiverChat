import { createStorageAtom } from '~/store/jotai-utils';

/** User-owned display name for the fixed LEAF assistant, persisted per browser profile. */
export const assistantNameAtom = createStorageAtom<string>('leafAssistantName', '');
