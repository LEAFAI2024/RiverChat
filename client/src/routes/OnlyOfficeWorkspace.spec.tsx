import React from 'react';
import { dataService } from 'librechat-data-provider';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OnlyOfficeWorkspace from './OnlyOfficeWorkspace';
import { useOfficeStaff } from './useOfficeStaff';

let mockEditorProps: Record<string, unknown> | undefined;
let mockPanelProps: Record<string, unknown> | undefined;
let mockHostProps: Record<string, unknown> | undefined;
let mockPanelRenderCount = 0;
const mockFilexSave = jest.fn();
let mockLeaf = false;
let mockIsAuthenticated = true;
let mockAgentsMap:
  | Record<string, { id: string; name: string; avatar?: { filepath?: string } }>
  | undefined;
let mockSessionGeneration = 0;
const mockSessionListeners = new Set<() => void>();
const mockUseGetEndpointsQuery = jest.fn();

jest.mock('~/hooks/AuthContext', () => ({
  AuthPending: () => <div data-testid="auth-pending" />,
  useAuthContext: () => ({
    isAuthenticated: mockIsAuthenticated,
    user: { id: 'user-1', provider: mockLeaf ? 'leaf' : 'local' },
  }),
}));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: mockSessionGeneration }),
  getLeafSessionState: () => 'active',
  isLeafSessionCurrent: (session: { generation: number }) =>
    session.generation === mockSessionGeneration,
  subscribeLeafSession: (listener: () => void) => {
    mockSessionListeners.add(listener);
    return () => mockSessionListeners.delete(listener);
  },
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: (...args: unknown[]) => mockUseGetEndpointsQuery(...args),
  useGetMessagesByConvoId: () => ({ data: [] }),
}));
jest.mock('~/hooks/Agents/useAgentsMap', () => ({
  __esModule: true,
  default: () => mockAgentsMap,
}));
jest.mock('./useOfficeStaff', () => ({ useOfficeStaff: jest.fn(() => null) }));
jest.mock('~/hooks/Chat/OfficeChatHost', () => ({
  OfficeChatHost: (props: {
    children: (view: {
      status: string;
      submit: () => boolean;
      recover: () => Promise<'pending'>;
    }) => React.ReactNode;
  }) => {
    mockHostProps = props;
    return props.children({ status: 'ready', submit: () => true, recover: async () => 'pending' });
  },
}));
jest.mock('~/components/Chat/Messages/Content/OnlyOfficeEditor', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockEditorProps = props;
    return <div data-testid="onlyoffice-editor" />;
  },
}));
jest.mock('~/components/Chat/Messages/Content/OfficeAssistantPanel', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockPanelRenderCount += 1;
    mockPanelProps = props;
    return null;
  },
}));

beforeEach(() => {
  mockEditorProps = undefined;
  mockPanelProps = undefined;
  mockHostProps = undefined;
  mockPanelRenderCount = 0;
  mockFilexSave.mockReset();
  mockLeaf = false;
  mockIsAuthenticated = true;
  mockAgentsMap = undefined;
  mockSessionGeneration = 0;
  mockSessionListeners.clear();
  mockUseGetEndpointsQuery.mockReset().mockReturnValue({ data: undefined });
  jest.mocked(useOfficeStaff).mockReturnValue(null);
});

it('places Save copy to FileX beside the LEAF header and invokes the editor save action', () => {
  mockLeaf = true;
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_edit' }));
  const registerSaveControl = mockEditorProps?.onFilexSaveControlReady as (
    control: { save: () => void; isSaving: boolean } | null,
  ) => void;
  act(() => registerSaveControl({ save: mockFilexSave, isSaving: false }));

  const saveButton = screen.getByRole('button', { name: 'com_ui_onlyoffice_save_to_filex' });
  expect(saveButton.closest('header')).toBeInTheDocument();
  fireEvent.click(saveButton);
  expect(mockFilexSave).toHaveBeenCalledTimes(1);
});

it('skips repeated Office selection renders while keeping the latest selection reader', async () => {
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?fileId=file-1&conversationId=conversation-1&fileName=report.docx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  const updateContext = mockEditorProps?.onOfficeContextChange as (context: string) => void;
  const updateTarget = mockEditorProps?.onOfficeTargetChange as (target: {
    kind: 'word';
    selectedText: string;
    captureRevision: number;
  }) => void;
  const firstTarget = {
    kind: 'word' as const,
    selectedText: 'Selected paragraph',
    captureRevision: 1,
  };
  act(() => {
    updateContext('Selected paragraph context');
    updateTarget(firstTarget);
  });
  const renderCount = mockPanelRenderCount;

  const latest = {
    context: 'Selected paragraph context',
    target: { ...firstTarget, captureRevision: 2 },
  };
  act(() => {
    updateContext('Selected paragraph context');
    updateTarget(latest.target);
  });

  expect(mockPanelRenderCount).toBe(renderCount);
  const registerReader = mockEditorProps?.onReadSelectionReady as (
    reader: () => Promise<typeof latest>,
  ) => void;
  act(() => registerReader(async () => latest));
  await expect((mockPanelProps?.readSelection as () => Promise<typeof latest>)()).resolves.toEqual(
    latest,
  );
});

it('binds the visible Graphic Design Assistant ID after the catalog loads', async () => {
  mockLeaf = true;
  const actualUseOfficeStaff =
    jest.requireActual<typeof import('./useOfficeStaff')>('./useOfficeStaff').useOfficeStaff;
  jest.mocked(useOfficeStaff).mockImplementation((...args) => actualUseOfficeStaff(...args));
  const resolve = jest
    .spyOn(dataService, 'resolveLeafSpecialConversation')
    .mockResolvedValue({ conversationId: 'staff-room' });

  const route = () => (
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>
  );
  const { rerender } = render(route());

  expect(mockUseGetEndpointsQuery).toHaveBeenCalledWith({ enabled: true });
  expect(resolve).not.toHaveBeenCalled();
  mockAgentsMap = {
    'agent-visible-test-id': {
      id: 'agent-visible-test-id',
      name: 'Graphic Design Assistant',
      avatar: { filepath: '/images/graphic-design-assistant.png' },
    },
  };
  rerender(route());

  await waitFor(() =>
    expect(resolve).toHaveBeenCalledWith({
      agentId: 'agent-visible-test-id',
      room: { type: 'single', groupIds: ['764'] },
    }),
  );
  await waitFor(() =>
    expect(mockHostProps).toMatchObject({
      agentId: 'agent-visible-test-id',
      conversationId: 'staff-room',
    }),
  );
  expect(mockPanelProps?.connected).toBe(true);
  expect(mockPanelProps?.agentAvatarUrl).toBe('/images/graphic-design-assistant.png');
});

it('does not resolve a Staff conversation for an unauthenticated Office preview', () => {
  mockLeaf = true;
  mockIsAuthenticated = false;
  mockAgentsMap = {
    'agent-visible-test-id': { id: 'agent-visible-test-id', name: 'Graphic Design Assistant' },
  };
  const actualUseOfficeStaff =
    jest.requireActual<typeof import('./useOfficeStaff')>('./useOfficeStaff').useOfficeStaff;
  jest.mocked(useOfficeStaff).mockImplementation((...args) => actualUseOfficeStaff(...args));
  const resolve = jest.spyOn(dataService, 'resolveLeafSpecialConversation');

  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(mockUseGetEndpointsQuery).toHaveBeenCalledWith({ enabled: false });
  expect(resolve).not.toHaveBeenCalled();
});

it('rejects an old callback after the same LEAF user starts a new session', () => {
  mockLeaf = true;
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );
  const oldContext = mockEditorProps?.onOfficeContextChange as (context: string) => void;
  act(() => {
    mockSessionGeneration++;
    mockSessionListeners.forEach((listener) => listener());
  });
  const currentContext = mockEditorProps?.onOfficeContextChange as (context: string) => void;
  act(() => {
    currentContext('new session');
    oldContext('old session');
  });
  expect(mockPanelProps?.context).toBe('new session');
});

it('opens FileX in view mode and only requests edit mode after the user selects Edit', () => {
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=Documents%2Freport.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(mockEditorProps).toMatchObject({
    mode: 'view',
    requestInput: { sourceKind: 'filex', mode: 'view', projectId: '764' },
  });

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_edit' }));

  expect(mockEditorProps).toMatchObject({
    mode: 'edit',
    requestInput: { sourceKind: 'filex', mode: 'edit', projectId: '764' },
  });
  const save = async () => 'Documents/Edited report.xlsx';
  act(() => {
    (mockEditorProps?.onSaveHandlerReady as (handler: () => Promise<string>) => void)(save);
  });
  expect(mockPanelProps?.onSave).toBe(save);
});

it('shows the CSV format warning only after entering edit mode', () => {
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=Reports%2Fbudget.csv&resourceId=r1&fileName=budget.csv',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_edit' }));
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_onlyoffice_csv_edit_warning');
});

it('keeps the existing save handler for a chat attachment', () => {
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?fileId=file-1&conversationId=conversation-1&fileName=report.docx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  const save = async () => undefined;
  act(() => {
    (mockEditorProps?.onSaveHandlerReady as (handler: () => Promise<void>) => void)(save);
  });
  expect(mockPanelProps?.onSave).toBe(save);
});

it('binds a FileX assistant to the source Group Graphic Design Assistant, not a supplied conversation', () => {
  jest.mocked(useOfficeStaff).mockReturnValue({
    agentId: 'staff-agent-1',
    conversationId: 'staff-764',
  });
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=company%3A1&fileName=report.xlsx&conversationId=other-chat',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(useOfficeStaff).toHaveBeenCalledWith('764', 'user-1', true);
  expect(mockPanelProps?.conversationId).toBe('staff-764');
  expect(mockHostProps?.agentId).toBe('staff-agent-1');
  expect(mockHostProps?.sourceUrl).toBe(
    '/files/open?projectId=764&resourceId=company%3A1&path=report.xlsx&fileName=report.xlsx',
  );
  expect(mockPanelProps?.connected).toBe(true);
  expect(mockEditorProps?.conversationId).toBe('filex-764');
  expect(mockEditorProps?.requestInput).not.toHaveProperty('conversationId');
});

it('persists a linked AI-edited FileX document card in the assistant reply', async () => {
  mockLeaf = true;
  jest.mocked(useOfficeStaff).mockReturnValue({
    agentId: 'staff-agent-1',
    conversationId: 'staff-764',
  });
  const getMessages = jest.spyOn(dataService, 'getMessagesByConvoId').mockResolvedValue([
    {
      messageId: 'user-1',
      isCreatedByUser: true,
      content: [{ type: 'text', text: 'Please revise this.\n\n[File: report.xlsx]' }],
    },
    {
      messageId: 'assistant-1',
      parentMessageId: 'user-1',
      isCreatedByUser: false,
      content: [{ type: 'text', text: 'Here is the revised document.' }],
    },
  ] as never);
  const updateMessageContent = jest
    .spyOn(dataService, 'updateMessageContent')
    .mockResolvedValue(undefined);
  const listFilexFiles = jest.spyOn(dataService, 'listFilexFiles').mockResolvedValue({
    resource: { id: 'r1', projectId: '764', displayName: 'Documents' },
    path: 'Documents',
    entries: [
      {
        name: 'Edited ` report [x].xlsx',
        path: 'Documents/Edited ` report [x].xlsx',
        directory: false,
        modified: '2026-11-16T15:00:00.000Z',
        size: 256,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        unsupported: false,
      },
    ],
  });
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=Documents%2Freport.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  await act(async () => {
    await (mockPanelProps?.onDocumentSaved as (messageId: string, path: string) => Promise<void>)(
      'filex-recovery',
      'Documents/Edited ` report [x].xlsx',
    );
  });

  expect(getMessages).toHaveBeenCalledWith('staff-764');
  expect(listFilexFiles).toHaveBeenCalledWith('764', 'Documents');
  expect(updateMessageContent).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: 'staff-764',
      messageId: 'assistant-1',
      index: 0,
      text: expect.stringContaining('📄 [Edited '),
    }),
  );
  const savedText = updateMessageContent.mock.calls[0][0].text;
  expect(savedText).toContain('[Edited ` report \\[x\\].xlsx](');
  expect(savedText.indexOf('📄 [Edited ')).toBeLessThan(
    savedText.indexOf('**com_ui_onlyoffice_saved_document_card_title**'),
  );
  expect(savedText).toContain('projectId=764');
  expect(savedText).toContain('path=Documents%2FEdited+%60+report+%5Bx%5D.xlsx');
  expect(savedText).toContain('- com_ui_onlyoffice_saved_document_type: XLSX');
  const expectedModifiedAt = new Date('2026-11-16T15:00:00.000Z').toLocaleString();
  expect(savedText).toContain(`- com_ui_onlyoffice_saved_document_modified: ${expectedModifiedAt}`);
  expect(savedText).toContain(
    '- com_ui_onlyoffice_saved_document_location: ``Documents/Edited ` report [x].xlsx``',
  );
  getMessages.mockRestore();
  updateMessageContent.mockRestore();
  listFilexFiles.mockRestore();
});

it('forwards text-only content parts from the verified assistant reply', () => {
  jest.mocked(useOfficeStaff).mockReturnValue({
    agentId: 'staff-agent-1',
    conversationId: 'staff-764',
  });
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );
  const handler = jest.fn();
  act(() =>
    (mockPanelProps?.onHostEventReady as (callback: (event: unknown) => void) => void)(handler),
  );
  act(() => (mockHostProps?.onAccepted as (requestId: string) => void)('request-1'));
  expect(handler).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'send-result',
      conversationId: 'staff-764',
      requestId: 'request-1',
      accepted: true,
    }),
  );
  act(() =>
    (mockHostProps?.onReply as (requestId: string, response: unknown) => void)('request-1', {
      messageId: 'message-1',
      content: [
        { type: 'text', text: 'First ' },
        { type: 'tool_call', tool_call: {} },
        { type: 'text', text: 'second' },
      ],
    }),
  );
  expect(handler).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'assistant-reply',
      text: 'First second',
      parentMessageId: 'request-1',
    }),
  );
});

it('keeps the chat scope alive while entering edit mode but changes editor identity', () => {
  jest.mocked(useOfficeStaff).mockReturnValue({
    agentId: 'staff-agent-1',
    conversationId: 'staff-764',
  });
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );
  const chatFence = mockHostProps?.isCurrent as () => boolean;
  const previousEditor = mockPanelProps?.editorIdentity;
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_edit' }));
  expect(chatFence()).toBe(true);
  expect(mockPanelProps?.editorIdentity).not.toBe(previousEditor);
});

it('retires the previous save handler immediately when the FileX source changes', () => {
  function SwitchFile() {
    const navigate = useNavigate();
    return (
      <>
        <button
          type="button"
          onClick={() =>
            navigate(
              '/office-preview?sourceKind=filex&projectId=765&path=another.xlsx&resourceId=r2&fileName=another.xlsx',
            )
          }
        >
          {'Switch'}
        </button>
        <button
          type="button"
          onClick={() =>
            navigate(
              '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
            )
          }
        >
          {'Back'}
        </button>
        <OnlyOfficeWorkspace />
      </>
    );
  }
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<SwitchFile />} />
      </Routes>
    </MemoryRouter>,
  );
  const registerOld = mockEditorProps?.onSaveHandlerReady as (
    handler: (() => Promise<void>) | null,
  ) => void;
  const oldSave = async () => undefined;
  act(() => registerOld(oldSave));
  expect(mockPanelProps?.onSave).toBe(oldSave);
  const oldContext = mockEditorProps?.onOfficeContextChange as (context: string) => void;
  const oldTarget = mockEditorProps?.onOfficeTargetChange as (target: unknown) => void;
  act(() => {
    oldContext('old document selection');
    oldTarget({ kind: 'word', selectedText: 'old', captureRevision: 1 });
  });
  expect(mockPanelProps?.context).toBe('old document selection');

  fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
  expect(mockPanelProps?.onSave).toBeNull();
  expect(mockPanelProps?.context).toBe('');
  expect(mockPanelProps?.target).toBeNull();
  act(() => oldContext('late old selection'));
  expect(mockPanelProps?.context).toBe('');
  const registerNew = mockEditorProps?.onSaveHandlerReady as (
    handler: (() => Promise<void>) | null,
  ) => void;
  const newSave = async () => undefined;
  act(() => registerNew(newSave));
  act(() => registerOld(null));
  expect(mockPanelProps?.onSave).toBe(newSave);

  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  const currentContext = mockEditorProps?.onOfficeContextChange as (context: string) => void;
  const registerCurrent = mockEditorProps?.onSaveHandlerReady as (
    handler: (() => Promise<void>) | null,
  ) => void;
  const currentSave = async () => undefined;
  act(() => {
    currentContext('new A selection');
    registerCurrent(currentSave);
    oldContext('late original A selection');
    registerOld(oldSave);
  });
  expect(mockPanelProps?.context).toBe('new A selection');
  expect(mockPanelProps?.onSave).toBe(currentSave);
});
