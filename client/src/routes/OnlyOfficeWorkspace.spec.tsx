import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import OnlyOfficeWorkspace from './OnlyOfficeWorkspace';
import { useOfficeMaster } from './useOfficeMaster';

let mockEditorProps: Record<string, unknown> | undefined;
let mockPanelProps: Record<string, unknown> | undefined;
let mockHostProps: Record<string, unknown> | undefined;
let mockLeaf = false;
let mockSessionGeneration = 0;
const mockSessionListeners = new Set<() => void>();

jest.mock('~/hooks/AuthContext', () => ({
  AuthPending: () => <div data-testid="auth-pending" />,
  useAuthContext: () => ({
    isAuthenticated: true,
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
jest.mock('./useOfficeMaster', () => ({ useOfficeMaster: jest.fn(() => null) }));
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
    mockPanelProps = props;
    return null;
  },
}));

beforeEach(() => {
  mockLeaf = false;
  mockSessionGeneration = 0;
  mockSessionListeners.clear();
  jest.mocked(useOfficeMaster).mockReturnValue(null);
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

it('binds a FileX assistant to the source Group Master, not a supplied conversation', () => {
  jest.mocked(useOfficeMaster).mockReturnValue('master-764');
  render(
    <MemoryRouter
      initialEntries={[
        '/office-preview?sourceKind=filex&projectId=764&path=report.xlsx&resourceId=r1&fileName=report.xlsx&conversationId=other-chat',
      ]}
    >
      <Routes>
        <Route path="/office-preview" element={<OnlyOfficeWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(useOfficeMaster).toHaveBeenCalledWith('764', 'user-1', true);
  expect(mockPanelProps?.conversationId).toBe('master-764');
  expect(mockPanelProps?.connected).toBe(true);
  expect(mockEditorProps?.conversationId).toBe('filex-764');
  expect(mockEditorProps?.requestInput).not.toHaveProperty('conversationId');
});

it('forwards text-only content parts from the verified assistant reply', () => {
  jest.mocked(useOfficeMaster).mockReturnValue('master-764');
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
      conversationId: 'master-764',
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
  jest.mocked(useOfficeMaster).mockReturnValue('master-764');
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
