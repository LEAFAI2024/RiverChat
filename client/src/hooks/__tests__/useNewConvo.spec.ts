import { getDefaultStore } from 'jotai';
import { filesFamily } from '@librechat/chat/react';
import { renderHook, act } from '@testing-library/react';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import type { ExtendedFile } from '~/common';

const mockDeleteFiles = jest.fn();
const mockSwitchConversation = jest.fn();
const mockApplySpecEffects = jest.fn();
const mockReadConversation = jest.fn((): TConversation | null => null);
const mockRemoveTabAttachmentPresence = jest.fn();
const mockCollectForeignAttachmentClaims = jest.fn(
  (_excludeDraftIds: string[], _excludeOwnPane?: number | 'tab') => new Set(mockForeignClaims),
);
const mockForeignClaims = new Set<string>();
const mockMarkedPasteIds = new Set<string>();
const mockPendingDiscardIds = new Set<string>();
const mockStorePendingDiscardIds = jest.fn((_index: number, ids: string[]) => {
  mockPendingDiscardIds.clear();
  ids.forEach((id) => mockPendingDiscardIds.add(id));
});
const mockFiles = new Map<
  string,
  {
    file_id: string;
    temp_file_id?: string;
    filepath?: string;
    source?: string;
    embedded?: boolean;
    attached?: boolean;
    progress?: number;
  }
>();

jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useSearchParams: () => [new URLSearchParams()],
}));

jest.mock('~/Providers/ChatSettingsContext', () => ({
  useChatSettings: () => ({ saveDrafts: false }),
}));

jest.mock('recoil', () => ({
  useRecoilValue: (key: string) => {
    if (key === 'saveBadgesState') {
      return true;
    }
    return null;
  },
  useSetRecoilState: () => jest.fn(),
  useRecoilCallback: () => mockSwitchConversation,
}));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetModelsQuery: () => ({ data: {} }),
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
}));

jest.mock('~/utils', () => ({
  updateLastSelectedModel: jest.fn(),
  getLocalStorageItems: () => ({}),
  getDefaultModelSpec: () => ({}),
  getDefaultEndpoint: () => undefined,
  getModelSpecPreset: jest.fn(),
  hasModelSelection: () => false,
  isPastedTextFileMarked: (fileId?: string | null) =>
    fileId != null && mockMarkedPasteIds.has(fileId),
  collectForeignAttachmentClaims: (excludeDraftIds: string[], excludeOwnPane?: number | 'tab') =>
    mockCollectForeignAttachmentClaims(excludeDraftIds, excludeOwnPane),
  getNewConversationDraftId: (index = 0) => (index === 0 ? 'new' : `new:${index}`),
  getPendingDraftId: (index = 0) => (index === 0 ? 'pending' : `pending:${index}`),
  renewNewConversationDraftToken: jest.fn(),
  removeTabAttachmentPresence: (...args: unknown[]) => mockRemoveTabAttachmentPresence(...args),
  loadPendingDiscardIds: () => [...mockPendingDiscardIds],
  storePendingDiscardIds: (index: number, ids: string[]) => mockStorePendingDiscardIds(index, ids),
  scheduleRetainedFileDeletionRetry: jest.fn(),
  retainFileDeletion: jest.fn(),
  failedFileIdsFrom: () => [],
  logger: { log: jest.fn() },
}));

jest.mock('~/data-provider', () => ({
  useDeleteFilesMutation: () => ({ mutateAsync: mockDeleteFiles }),
  useGetEndpointsQuery: () => ({ data: {} }),
  useGetStartupConfig: () => ({ data: {} }),
}));

jest.mock('../Conversations/useNavigateToConvo', () => ({
  __esModule: true,
  supersedeNavigation: jest.fn(),
}));
jest.mock('../Conversations/useGetConversation', () => ({
  __esModule: true,
  default: () => mockReadConversation,
}));
jest.mock('../Assistants/useAssistantListMap', () => ({
  __esModule: true,
  default: () => ({}),
}));
jest.mock('../Files/useFileHandling', () => ({ clearUploadRecovery: jest.fn() }));
jest.mock('../Agents', () => ({ useApplyModelSpecEffects: () => mockApplySpecEffects }));
jest.mock('../Audio', () => ({ usePauseGlobalAudio: () => ({ pauseGlobalAudio: jest.fn() }) }));
jest.mock('~/Providers', () => ({ useAgentsMapContext: () => ({}) }));
jest.mock('~/hooks', () => ({ useHasAccess: () => true }));
jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    defaultPreset: 'defaultPreset',
    saveBadgesState: 'saveBadgesState',
    useClearConvoState: () => jest.fn(),
    useSetConversationAtom: () => ({ setConversation: jest.fn() }),
  },
}));

import useNewConvo, { clearInheritedAgentWorkspace } from '../useNewConvo';
import { emailIntentAtom } from '~/components/Leaf/Email/intent';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import { getNewConversationDraftToken } from '~/utils/drafts';

it('keeps Email intent through default initialization and clears it for an explicit ordinary new chat', () => {
  beginLeafSession('email-user');
  const { result, unmount } = renderHook(() => useNewConvo());
  const store = getDefaultStore();
  act(() =>
    result.current.newConversation({ privateEmailIntent: captureLeafSession('email-user') }),
  );
  const intent = store.get(emailIntentAtom);
  mockReadConversation.mockReturnValue({ conversationId: 'new' } as TConversation);
  expect(intent).toEqual(
    expect.objectContaining({
      accountId: 'email-user',
      draftToken: getNewConversationDraftToken(),
    }),
  );
  act(() => result.current.newConversation({ modelsData: {} }));
  expect(store.get(emailIntentAtom)).toBe(intent);
  act(() => result.current.newConversation());
  expect(store.get(emailIntentAtom)).toBeNull();
  unmount();
  mockReadConversation.mockReturnValue(null);
  lockActiveLeafSession();
});

it('preserves Email selection, recovers its first-turn intent, and permits history loading', () => {
  beginLeafSession('email-user');
  const store = getDefaultStore();
  store.set(emailIntentAtom, null);
  const { result, unmount } = renderHook(() => useNewConvo());
  const selection = {
    endpoint: EModelEndpoint.agents,
    agent_id: 'chosen-agent',
    spec: 'chosen-spec',
    model: 'chosen-model',
    chatProjectId: 'a'.repeat(24),
    conversationId: 'new',
  };
  act(() =>
    result.current.newConversation({
      template: selection,
      privateEmailIntent: captureLeafSession('email-user'),
      buildDefault: false,
    }),
  );
  expect(mockSwitchConversation.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining(selection));
  expect(mockApplySpecEffects).toHaveBeenLastCalledWith(
    expect.objectContaining({ specName: 'chosen-spec' }),
  );
  act(() =>
    result.current.newConversation({ template: { ...selection, conversationId: '_failed' } }),
  );
  expect(store.get(emailIntentAtom)).toEqual(
    expect.objectContaining({
      accountId: 'email-user',
      draftToken: getNewConversationDraftToken(),
    }),
  );
  act(() =>
    result.current.newConversation({ template: { conversationId: 'saved-chat' }, modelsData: {} }),
  );
  expect(mockSwitchConversation.mock.calls.at(-1)?.[0]).toEqual(
    expect.objectContaining({ conversationId: 'saved-chat' }),
  );
  expect(store.get(emailIntentAtom)).toBeNull();
  unmount();
  lockActiveLeafSession();
});

it('does not suppress new-route initialization after the active conversation changes through history', () => {
  beginLeafSession('email-user');
  const { result, unmount } = renderHook(() => useNewConvo());
  const store = getDefaultStore();
  act(() =>
    result.current.newConversation({ privateEmailIntent: captureLeafSession('email-user') }),
  );
  mockReadConversation.mockReturnValue({ conversationId: 'history-selection' } as TConversation);
  const calls = mockSwitchConversation.mock.calls.length;
  act(() => result.current.newConversation({ modelsData: {} }));
  expect(mockSwitchConversation.mock.calls.length).toBe(calls + 1);
  expect(store.get(emailIntentAtom)).toBeNull();
  unmount();
  mockReadConversation.mockReturnValue(null);
  lockActiveLeafSession();
});

describe('clearInheritedAgentWorkspace', () => {
  const workspaceBinding = [{ environmentId: 'machine-a', workspaceId: 'project-a' }];

  it('clears a workspace inherited by a new chat when the agent changes', () => {
    expect(
      clearInheritedAgentWorkspace(
        {
          conversationId: Constants.NEW_CONVO,
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent-b',
          codeWorkspaces: workspaceBinding,
        } as TConversation,
        { agent_id: 'agent-a' } as TConversation,
      ).codeWorkspaces,
    ).toBeUndefined();
  });

  it('preserves an existing conversation workspace binding', () => {
    expect(
      clearInheritedAgentWorkspace(
        {
          conversationId: 'conversation-1',
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent-b',
          codeWorkspaces: workspaceBinding,
        } as TConversation,
        { agent_id: 'agent-a' } as TConversation,
      ).codeWorkspaces,
    ).toEqual(workspaceBinding);
  });

  it('preserves a new-chat workspace binding when the agent is unchanged', () => {
    expect(
      clearInheritedAgentWorkspace(
        {
          conversationId: Constants.NEW_CONVO,
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent-a',
          codeWorkspaces: workspaceBinding,
        } as TConversation,
        { agent_id: 'agent-a' } as TConversation,
      ).codeWorkspaces,
    ).toEqual(workspaceBinding);
  });
});

describe('useNewConvo reset cleanup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeleteFiles.mockResolvedValue({});
    mockForeignClaims.clear();
    mockMarkedPasteIds.clear();
    mockPendingDiscardIds.clear();
    mockFiles.clear();
    mockFiles.set('claimed-file', {
      file_id: 'claimed-file',
      temp_file_id: 'client-claimed-file',
      filepath: '/uploads/claimed-file.txt',
      source: 'local',
    });
    mockFiles.set('own-file', {
      file_id: 'own-file',
      temp_file_id: 'client-own-file',
      filepath: '/uploads/own-file.txt',
      source: 'local',
    });
    /** The hook reads the real pane atom, so each pane a test renders starts on this map. */
    for (const index of [0, 2]) {
      getDefaultStore().set(filesFamily(index), mockFiles as Map<string, ExtendedFile>);
    }
  });

  it('does not delete a file claimed by another tab but deletes an unclaimed file', () => {
    mockForeignClaims.add('claimed-file');
    const { result } = renderHook(() => useNewConvo(2));

    act(() => {
      result.current.newConversation();
    });

    expect(mockCollectForeignAttachmentClaims).toHaveBeenCalledWith(['new:2', 'pending:2'], 2);
    expect(mockRemoveTabAttachmentPresence).toHaveBeenCalledWith(expect.any(Array), 2);

    expect(mockDeleteFiles).toHaveBeenCalledWith({
      files: [
        {
          file_id: 'own-file',
          embedded: false,
          filepath: '/uploads/own-file.txt',
          source: 'local',
        },
      ],
    });
  });

  it('defers an in-flight generated paste when drafts are disabled', () => {
    /** Direct `newConversation()` callers never pass through useNewChat, so this reset is the only
     * thing that can remember an upload with no filepath yet: nothing else would be left to delete
     * the server record once the request finally lands. */
    mockFiles.clear();
    mockFiles.set('inflight-paste', {
      file_id: 'inflight-paste',
      attached: false,
      progress: 0,
    });
    mockMarkedPasteIds.add('inflight-paste');
    const { result } = renderHook(() => useNewConvo());

    act(() => {
      result.current.newConversation();
    });

    expect(mockStorePendingDiscardIds).toHaveBeenCalledWith(0, ['inflight-paste']);
    expect(mockPendingDiscardIds).toEqual(new Set(['inflight-paste']));
  });
});
