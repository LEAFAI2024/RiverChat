import { atomFamily } from 'jotai/utils';
import { createStorageAtom } from '~/store/jotai-utils';

/** Display preference only; it does not change capture targets or access. */
export const showPersonalMatterAtom = atomFamily((accountId: string) =>
  createStorageAtom(`leaf.matter.showPersonal.${encodeURIComponent(accountId)}`, false),
);

export const MATTER_DEFAULT_AGENT_MASTER = 'leaf-assistant';
