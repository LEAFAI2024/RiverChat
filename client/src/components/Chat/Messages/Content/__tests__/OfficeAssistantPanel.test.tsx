import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  canApplyOfficeResponse,
  canApplyOfficeText,
  parseSpreadsheetResponse,
  type OfficeSelectionTarget,
} from '../officeAssistant';
import { OfficeFilexSaveUnconfirmedError } from '../officeFilexSave';
import OfficeAssistantPanel from '../OfficeAssistantPanel';

class MockBroadcastChannel {
  static instances: MockBroadcastChannel[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage = jest.fn();
  close = jest.fn();

  constructor(public name: string) {
    MockBroadcastChannel.instances.push(this);
  }
}

let requestSequence = 0;

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

beforeEach(() => {
  requestSequence = 0;
  MockBroadcastChannel.instances = [];
  Object.defineProperty(window, 'BroadcastChannel', {
    configurable: true,
    value: MockBroadcastChannel,
  });
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { randomUUID: () => `request-${++requestSequence}` },
  });
});

afterEach(() => {
  delete (window as Window & { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
});

it('sends directly through the isolated host and renders its verified reply', () => {
  const receive: { current: ((event: Record<string, unknown>) => void) | null } = { current: null };
  const submit = jest.fn().mockReturnValue(true);
  const register = (handler: ((event: Record<string, unknown>) => void) | null) => {
    receive.current = handler;
  };
  render(
    <OfficeAssistantPanel
      conversationId="master-764"
      fileName="report.xlsx"
      context="Sheet: Summary; Range: B2:C4"
      connected
      target={null}
      applyReady={false}
      onApply={jest.fn()}
      submitOffice={submit}
      onHostEventReady={register}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
    target: { value: 'Summarize selection' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
  expect(MockBroadcastChannel.instances).toHaveLength(0);
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: 'request-1', context: 'Sheet: Summary; Range: B2:C4' }),
  );
  act(() => {
    receive.current?.({
      type: 'send-result',
      conversationId: 'master-764',
      requestId: 'request-1',
      accepted: true,
    });
    receive.current?.({
      type: 'assistant-reply',
      conversationId: 'master-764',
      messageId: 'reply-1',
      parentMessageId: 'request-1',
      text: 'Verified result',
    });
  });
  expect(screen.getByText('Verified result')).toBeInTheDocument();
});

it('shows a recovered save and acknowledges it only when the user selects Done', async () => {
  const acknowledge = jest.fn().mockResolvedValue(undefined);
  const onSave = jest.fn().mockResolvedValue({ path: 'Documents/report.xlsx', acknowledge });
  render(
    <OfficeAssistantPanel
      conversationId="master-764"
      fileName="report.xlsx"
      context=""
      connected={false}
      target={null}
      applyReady={false}
      onApply={jest.fn()}
      onSave={onSave}
      recoveryAvailable
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  expect(screen.getByText('com_ui_onlyoffice_assistant_recover_save')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }));
  expect(await screen.findByText(/Documents\/report.xlsx/)).toBeInTheDocument();
  expect(acknowledge).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_done' }));
  await waitFor(() => expect(acknowledge).toHaveBeenCalledTimes(1));
});

it('requires a new Continue after an earlier copy is recovered', async () => {
  const acknowledge = jest.fn().mockResolvedValue(undefined);
  const onSave = jest
    .fn()
    .mockResolvedValue({ path: 'Documents/old.xlsx', acknowledge, recovered: true });
  render(
    <OfficeAssistantPanel
      conversationId="master-764"
      fileName="report.xlsx"
      context=""
      connected={false}
      target={null}
      applyReady={false}
      onApply={jest.fn()}
      onSave={onSave}
      recoveryAvailable
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }));
  expect(await screen.findByText('com_ui_onlyoffice_recovered_copy')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_done' }));
  await waitFor(() => expect(acknowledge).toHaveBeenCalledTimes(1));
  expect(
    await screen.findByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }),
  ).toBeInTheDocument();
});

it('shows the verified reply even if it arrives after the waiting notice', () => {
  jest.useFakeTimers();
  try {
    const receiver: { current: ((event: Record<string, unknown>) => void) | null } = {
      current: null,
    };
    const submit = jest.fn().mockReturnValue(true);
    render(
      <OfficeAssistantPanel
        conversationId="master-764"
        fileName="report.xlsx"
        context=""
        connected
        target={null}
        applyReady={false}
        onApply={jest.fn()}
        submitOffice={submit}
        onHostEventReady={(handler) => {
          receiver.current = handler;
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
      target: { value: 'Explain' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
    act(() =>
      receiver.current?.({
        type: 'send-result',
        conversationId: 'master-764',
        requestId: 'request-1',
        accepted: true,
      }),
    );
    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.getByText('com_ui_onlyoffice_assistant_reply_timeout')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
      target: { value: 'Second request' },
    });
    expect(screen.getByRole('button', { name: 'com_ui_submit' })).toBeDisabled();
    expect(submit).toHaveBeenCalledTimes(1);
    act(() =>
      receiver.current?.({
        type: 'assistant-reply',
        conversationId: 'master-764',
        messageId: 'reply-1',
        parentMessageId: 'request-1',
        text: 'Late but verified',
      }),
    );
    expect(screen.getByText('Late but verified')).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

it('accepts a server confirmation that arrives after the send timeout', () => {
  jest.useFakeTimers();
  try {
    const receiver: { current: ((event: Record<string, unknown>) => void) | null } = {
      current: null,
    };
    const submit = jest.fn().mockReturnValue(true);
    render(
      <OfficeAssistantPanel
        conversationId="master-764"
        fileName="report.xlsx"
        context=""
        connected
        target={null}
        applyReady={false}
        onApply={jest.fn()}
        submitOffice={submit}
        onHostEventReady={(handler) => {
          receiver.current = handler;
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
      target: { value: 'Explain' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
    act(() => jest.advanceTimersByTime(8000));
    expect(screen.getByRole('button', { name: 'com_ui_submit' })).toBeDisabled();
    act(() =>
      receiver.current?.({
        type: 'send-result',
        conversationId: 'master-764',
        requestId: 'request-1',
        accepted: true,
      }),
    );
    act(() =>
      receiver.current?.({
        type: 'assistant-reply',
        conversationId: 'master-764',
        messageId: 'reply-1',
        parentMessageId: 'request-1',
        text: 'Confirmed later',
      }),
    );
    expect(screen.getByText('Confirmed later')).toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('checks the exact timed-out request without sending a duplicate', async () => {
  jest.useFakeTimers();
  try {
    const submit = jest.fn().mockReturnValue(true);
    const recoverOffice = jest.fn().mockResolvedValue('pending' as const);
    render(
      <OfficeAssistantPanel
        conversationId="master-764"
        fileName="report.xlsx"
        context=""
        connected
        target={null}
        applyReady={false}
        onApply={jest.fn()}
        submitOffice={submit}
        recoverOffice={recoverOffice}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
      target: { value: 'Explain' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
    act(() => jest.advanceTimersByTime(8000));
    expect(screen.getByText('com_ui_onlyoffice_assistant_send_timeout')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_check_status' }),
      );
    });
    expect(recoverOffice).toHaveBeenCalledWith('request-1');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.getByText('com_ui_onlyoffice_assistant_recovery_pending')).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

it('keeps the conversation while invalidating a selection from the previous editor', () => {
  const receiver: { current: ((event: Record<string, unknown>) => void) | null } = {
    current: null,
  };
  const register = (handler: ((event: Record<string, unknown>) => void) | null) => {
    receiver.current = handler;
  };
  const target: OfficeSelectionTarget = {
    kind: 'word',
    selectedText: 'Original',
    captureRevision: 1,
  };
  const props = {
    conversationId: 'master-764',
    fileName: 'report.docx',
    context: 'Original',
    connected: true,
    target,
    applyReady: true,
    onApply: jest.fn(),
    submitOffice: () => true,
    onHostEventReady: register,
  };
  const view = render(<OfficeAssistantPanel {...props} editorIdentity="view" />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
    target: { value: 'Rewrite' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
  act(() =>
    receiver.current?.({
      type: 'send-result',
      conversationId: 'master-764',
      requestId: 'request-1',
      accepted: true,
    }),
  );
  view.rerender(<OfficeAssistantPanel {...props} editorIdentity="edit" />);
  act(() =>
    receiver.current?.({
      type: 'assistant-reply',
      conversationId: 'master-764',
      messageId: 'reply-1',
      parentMessageId: 'request-1',
      text: 'Rewritten',
    }),
  );
  expect(screen.getByText('Rewritten')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'com_ui_onlyoffice_assistant_apply' }),
  ).not.toBeInTheDocument();
});

it('keeps the saved path visible and offers retry when acknowledgement fails', async () => {
  const acknowledge = jest
    .fn()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce(undefined);
  render(
    <OfficeAssistantPanel
      conversationId="master-764"
      fileName="report.xlsx"
      context=""
      connected={false}
      target={null}
      applyReady={false}
      onApply={jest.fn()}
      onSave={jest.fn().mockResolvedValue({ path: 'Documents/report.xlsx', acknowledge })}
      recoveryAvailable
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_done' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
  await waitFor(() => expect(acknowledge).toHaveBeenCalledTimes(2));
  expect(screen.getByText(/Documents\/report.xlsx/)).toBeInTheDocument();
});

it('sends the current document context to the matching RiverChat conversation and shows its reply', async () => {
  const target: OfficeSelectionTarget = {
    kind: 'word',
    selectedText: 'Original paragraph',
    captureRevision: 1,
  };
  const onApply = jest.fn().mockResolvedValue(true);
  const onSave = jest
    .fn()
    .mockRejectedValueOnce(new Error('save failed'))
    .mockResolvedValueOnce('Documents/Edited report.xlsx');
  const view = render(
    <OfficeAssistantPanel
      conversationId="conversation-1"
      fileName="report.xlsx"
      context="Sheet: Summary; Range: B2:C4"
      connected
      target={target}
      applyReady
      onApply={onApply}
      onSave={onSave}
    />,
  );

  const assistantButton = screen.getByRole('button', {
    name: 'com_ui_onlyoffice_assistant_title',
  });
  expect(assistantButton.closest('.fixed')).toHaveClass('right-5', 'bottom-5', 'z-50');
  fireEvent.click(assistantButton);
  expect(screen.getByText('com_ui_onlyoffice_assistant_target_selection')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
    target: { value: 'Summarize this range' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
  expect(screen.getByTestId('office-message-target')).toHaveTextContent(
    'com_ui_onlyoffice_assistant_target_selection',
  );
  view.rerender(
    <OfficeAssistantPanel
      conversationId="conversation-1"
      fileName="report.xlsx"
      context="Changed selection"
      connected
      target={{ kind: 'word', selectedText: 'A different paragraph', captureRevision: 2 }}
      applyReady
      onApply={onApply}
      onSave={onSave}
    />,
  );
  expect(screen.getByText('com_ui_onlyoffice_assistant_target_selection')).toBeInTheDocument();

  const channel = MockBroadcastChannel.instances[0];
  expect(channel.name).toBe('leaf-office-assistant-v1');
  expect(channel.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'send',
      conversationId: 'conversation-1',
      fileName: 'report.xlsx',
      context: 'Sheet: Summary; Range: B2:C4',
      prompt: 'Summarize this range',
    }),
  );

  act(() => {
    actSendResult(channel, {
      type: 'send-result',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      accepted: true,
    });
    actSendResult(channel, {
      type: 'assistant-reply',
      conversationId: 'conversation-1',
      messageId: 'unrelated-reply',
      parentMessageId: 'older-user-message',
      text: 'This is an unrelated reply.',
    });
  });
  expect(screen.queryByText('This is an unrelated reply.')).not.toBeInTheDocument();

  act(() => {
    actSendResult(channel, {
      type: 'assistant-reply',
      conversationId: 'conversation-1',
      messageId: 'reply-1',
      parentMessageId: 'request-1',
      text: 'The selected range summarizes totals.',
    });
  });

  await waitFor(() =>
    expect(screen.getByText('The selected range summarizes totals.')).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_apply' }));
  await waitFor(() =>
    expect(onApply).toHaveBeenCalledWith({
      requestId: 'request-1',
      target,
      text: 'The selected range summarizes totals.',
    }),
  );
  const input = screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' });
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }),
    ).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_onlyoffice_assistant_save_failed'),
  );
  expect(screen.queryByText('com_ui_onlyoffice_assistant_saved')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_continue' }));
  await waitFor(() =>
    expect(screen.getByText('com_ui_onlyoffice_assistant_saved')).toBeInTheDocument(),
  );
  expect(screen.getByText('Documents/Edited report.xlsx')).toBeInTheDocument();
  expect(onSave).toHaveBeenCalledTimes(2);

  fireEvent.change(input, { target: { value: 'Now rewrite the next paragraph' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
  expect(channel.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: 'send',
      requestId: 'request-2',
      conversationId: 'conversation-1',
      fileName: 'report.xlsx',
      context: 'Changed selection',
      prompt: 'Now rewrite the next paragraph',
    }),
  );
  act(() => {
    actSendResult(channel, {
      type: 'send-result',
      conversationId: 'conversation-1',
      requestId: 'request-2',
      accepted: true,
    });
    actSendResult(channel, {
      type: 'assistant-reply',
      conversationId: 'conversation-1',
      messageId: 'reply-2',
      parentMessageId: 'request-2',
      text: 'The next paragraph is ready to apply.',
    });
  });
  await waitFor(() =>
    expect(screen.getByText('The next paragraph is ready to apply.')).toBeInTheDocument(),
  );
});

function actSendResult(channel: MockBroadcastChannel, data: Record<string, unknown>) {
  channel.onmessage?.({ data } as MessageEvent);
}

it('lets the user check an unconfirmed save in the same panel', async () => {
  const onSave = jest
    .fn()
    .mockRejectedValueOnce(new OfficeFilexSaveUnconfirmedError('Documents/Edited report.docx'))
    .mockResolvedValue({ path: 'Documents/Edited report.docx', recovered: true });
  render(
    <OfficeAssistantPanel
      conversationId="conversation-1"
      fileName="report.docx"
      context="selection"
      connected
      target={{ kind: 'word', selectedText: 'Original', captureRevision: 1 }}
      applyReady
      onApply={async () => true}
      onSave={onSave}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
    target: { value: 'Rewrite' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));
  const channel = MockBroadcastChannel.instances[0];
  act(() => {
    actSendResult(channel, {
      type: 'send-result',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      accepted: true,
    });
    actSendResult(channel, {
      type: 'assistant-reply',
      conversationId: 'conversation-1',
      messageId: 'reply-1',
      parentMessageId: 'request-1',
      text: 'Rewritten',
    });
  });
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_onlyoffice_assistant_apply' }));
  const continueButton = await screen.findByRole('button', {
    name: 'com_ui_onlyoffice_assistant_continue',
  });
  fireEvent.click(continueButton);
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      'com_ui_onlyoffice_assistant_save_unconfirmed',
    ),
  );
  expect(screen.getByText('Documents/Edited report.docx')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_check_status' }));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_onlyoffice_recovered_copy'),
  );
  expect(onSave).toHaveBeenCalledTimes(2);
});

it('allows writes only to a captured selection with a supported spreadsheet response shape', () => {
  expect(canApplyOfficeResponse(null)).toBe(false);
  expect(canApplyOfficeResponse({ kind: 'word', selectedText: '', captureRevision: 1 })).toBe(
    false,
  );
  expect(
    canApplyOfficeResponse({ kind: 'presentation', selectedText: 'Selected', captureRevision: 1 }),
  ).toBe(true);
  expect(
    canApplyOfficeResponse({
      kind: 'spreadsheet',
      sheet: 'Sheet1',
      range: 'A1:B2',
      cellCount: 4,
      captureRevision: 1,
      values: [
        ['1', '2'],
        ['3', '4'],
      ],
      formulas: [
        ['', ''],
        ['', ''],
      ],
    }),
  ).toBe(true);
  const range: OfficeSelectionTarget = {
    kind: 'spreadsheet',
    sheet: 'Sheet1',
    range: 'A1:B2',
    cellCount: 4,
    captureRevision: 1,
    values: [
      ['1', '2'],
      ['3', '4'],
    ],
    formulas: [
      ['', ''],
      ['', ''],
    ],
  };
  expect(parseSpreadsheetResponse(range, '10\t20\n30\t40')).toEqual([
    ['10', '20'],
    ['30', '40'],
  ]);
  expect(canApplyOfficeText(range, '10\t20\n30\t40')).toBe(true);
  expect(canApplyOfficeText(range, '10\t20\n30\t40\n')).toBe(true);
  expect(canApplyOfficeText(range, '10\t20\n30\t40\n\n')).toBe(false);
  expect(canApplyOfficeText(range, '10\t20\n30')).toBe(false);
  expect(canApplyOfficeText(range, '10\t20\t30\t40')).toBe(false);
  expect(
    canApplyOfficeResponse({
      kind: 'spreadsheet',
      sheet: 'Sheet1',
      range: 'A1',
      cellCount: 1,
      captureRevision: 1,
      value: 'old',
      formula: '',
    }),
  ).toBe(true);
});

it('shows the frozen spreadsheet worksheet and range beside the sent prompt', () => {
  render(
    <OfficeAssistantPanel
      conversationId="conversation-sheet"
      fileName="budget.xlsx"
      context="[Document context] Sheet: Forecast; Range: C3:D4 [/Document context]"
      connected
      target={{
        kind: 'spreadsheet',
        sheet: 'Forecast',
        range: 'C3:D4',
        cellCount: 4,
        captureRevision: 3,
        values: [
          ['10', '20'],
          ['30', '40'],
        ],
        formulas: [
          ['', ''],
          ['', ''],
        ],
      }}
      applyReady
      onApply={jest.fn().mockResolvedValue(true)}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_assistant_title' }));
  expect(screen.getByText('Forecast!C3:D4')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_onlyoffice_assistant_input' }), {
    target: { value: 'Update these values' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));

  expect(screen.getAllByText('Forecast!C3:D4')).toHaveLength(1);
});
