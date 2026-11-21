import vm from 'node:vm';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const pluginSource = readFileSync(
  path.resolve(__dirname, '../../../../../public/assets/onlyoffice/riverchat/plugin.js'),
  'utf8',
);
const pluginConfig = JSON.parse(
  readFileSync(
    path.resolve(__dirname, '../../../../../public/assets/onlyoffice/riverchat/config.json'),
    'utf8',
  ),
) as { version: string; variations: Array<{ url: string }> };
const pluginHtml = readFileSync(
  path.resolve(__dirname, '../../../../../public/assets/onlyoffice/riverchat/index.html'),
  'utf8',
);

it('bumps both ONLYOFFICE plugin asset URLs when the plugin version changes', () => {
  expect(pluginConfig.variations[0]?.url).toBe(`index.html?v=${pluginConfig.version}`);
  expect(pluginHtml).toContain(`plugin.js?v=${pluginConfig.version}`);
});

function createPlugin(
  selection: string,
  fileHtml?: string,
  spreadsheet?: { address: string; values: unknown[][]; formulas: unknown[][] },
  readSelection?: (callback: (value: string) => void) => void,
  historyCheckpointCreated: boolean | undefined = true,
  editorType?: 'word' | 'slide',
  pasteFailure = false,
  simulateSelectionAfterInit = true,
  selectedContent = '',
  currentSelectionType?: 'none' | 'text' | 'drawing' | 'slide',
  holdInitialSelectionType = false,
) {
  const messages: Array<Record<string, unknown>> = [];
  let currentSelection = selection;
  if (!spreadsheet && simulateSelectionAfterInit) currentSelection = '';
  const commandResults: unknown[] = [];
  let holdCallbacks = false;
  const heldCallbacks: Array<() => void> = [];
  const historyPoints: string[] = [];
  const writeOrder: string[] = [];
  let parentPort: {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage: (data: unknown) => void;
  } | null = null;
  let scheduledCapture: (() => void) | undefined;
  let selectionChanged: (() => void) | undefined;
  let pollSelection: (() => unknown) | undefined;
  const pollCallbacks: Array<() => unknown> = [];
  let editorInitialized = false;
  let initialSelectionTypeHeld = false;
  let initialization: Promise<unknown> = Promise.resolve();
  const initializations: Array<Promise<unknown>> = [];
  let intervalId = 0;
  let releaseInitialSelectionType: (() => void) | undefined;
  const editorEvents = new Map<string, () => void>();
  const status = { textContent: '' };
  const range = {
    GetCellsCount: () => spreadsheet?.values.flat().length ?? 1,
    GetAddress: () => spreadsheet?.address ?? 'A1',
    GetValue: () => spreadsheet?.values ?? [['value']],
    GetFormula: () => spreadsheet?.formulas ?? [['']],
    SetValue: jest.fn(() => {
      historyPoints.push('write');
      writeOrder.push('write');
      return true;
    }),
  };
  const plugin: Record<string, unknown> = {
    info: {
      editorType: spreadsheet ? 'cell' : (editorType ?? 'word'),
      options: {
        sessionId: 'session-1',
        conversationId: 'conversation-1',
        riverChatOrigin: 'https://chat.example.test',
      },
    },
    executeMethod(method: string, _args: unknown[], callback: (value: unknown) => void) {
      if (method === 'PasteText') writeOrder.push('write');
      if (method === 'PasteText' && pasteFailure) {
        callback(null);
        return;
      }
      if (method === 'PasteText') {
        callback(true);
        return;
      }
      if (method === 'GetSelectedText' && !editorInitialized) {
        callback(currentSelection);
      } else if (method === 'GetSelectedText' && readSelection) {
        readSelection(callback);
      } else if (method === 'GetSelectionType') {
        const selectionType =
          currentSelectionType ?? (currentSelection || readSelection ? 'text' : 'none');
        if (holdInitialSelectionType && !initialSelectionTypeHeld) {
          initialSelectionTypeHeld = true;
          releaseInitialSelectionType = () => callback(selectionType);
        } else {
          callback(selectionType);
        }
      } else {
        let result: string;
        if (method === 'GetSelectedText') result = currentSelection;
        else if (method === 'GetSelectedContent') result = selectedContent;
        else result = fileHtml ?? '';
        callback(result);
      }
    },
    callCommand(
      command: () => unknown,
      _close: boolean,
      _return: boolean,
      callback: (value: unknown) => void,
    ) {
      try {
        // ONLYOFFICE serializes callCommand functions into the editor's separate context.
        const result = vm.runInNewContext(`(${command.toString()})()`, {
          Api: api,
          Asc: window.Asc,
        });
        commandResults.push(result);
        if (holdCallbacks) heldCallbacks.push(() => callback(result));
        else callback(result);
      } catch (error) {
        commandResults.push(String(error));
        callback({ onlyoffice_id_error_message: String(error) });
      }
    },
    attachEditorEvent(event: string, callback: () => void) {
      editorEvents.set(event, callback);
      if (event === 'onTargetPositionChanged') selectionChanged = callback;
    },
    detachEditorEvent(event: string) {
      editorEvents.delete(event);
      if (event === 'onTargetPositionChanged') selectionChanged = undefined;
    },
  };
  const window: {
    Asc: { plugin: Record<string, unknown>; scope: Record<string, unknown> };
    top: {
      postMessage: (
        message: Record<string, unknown>,
        origin?: string,
        ports?: Array<{
          onmessage: ((event: MessageEvent) => void) | null;
          postMessage: (data: unknown) => void;
          start: () => void;
        }>,
      ) => void;
    };
  } = {
    Asc: { plugin, scope: {} },
    top: {
      postMessage(message, _origin, ports) {
        messages.push(message);
        if (message.type === 'LEAF_OFFICE_BRIDGE_CONNECT' && ports?.[0]) {
          parentPort = ports[0];
          parentPort.onmessage = (event) => {
            messages.push(event.data as Record<string, unknown>);
          };
        }
      },
    },
  };

  class TestMessageChannel {
    port1: {
      onmessage: ((event: MessageEvent) => void) | null;
      postMessage: (data: unknown) => void;
      start: () => void;
      close: () => void;
    } = {
      onmessage: null,
      postMessage: () => undefined,
      start: () => undefined,
      close: () => undefined,
    };

    port2: {
      onmessage: ((event: MessageEvent) => void) | null;
      postMessage: (data: unknown) => void;
      start: () => void;
    } = {
      onmessage: null,
      postMessage: () => undefined,
      start: () => undefined,
    };

    constructor() {
      this.port1.postMessage = (data) => this.port2.onmessage?.({ data } as MessageEvent);
      this.port2.postMessage = (data) => this.port1.onmessage?.({ data } as MessageEvent);
    }
  }

  const checkpoint = jest.fn(() => {
    historyPoints.push('checkpoint');
    writeOrder.push('checkpoint');
    return historyCheckpointCreated;
  });
  const api = {
    CreateNewHistoryPoint: checkpoint,
    GetDocument: () => ({ CreateNewHistoryPoint: checkpoint }),
    GetPresentation: () => ({
      CreateNewHistoryPoint: () => {
        checkpoint();
      },
    }),
    GetActiveSheet: () => ({ GetName: () => 'Costs' }),
    GetSelection: () => range,
  };

  vm.runInNewContext(pluginSource, {
    window,
    Asc: window.Asc,
    MessageChannel: TestMessageChannel,
    document: { getElementById: () => status },
    DOMParser,
    Api: api,
    clearTimeout: () => undefined,
    clearInterval: () => undefined,
    setInterval: (callback: () => unknown) => {
      pollSelection = callback;
      pollCallbacks.push(callback);
      intervalId += 1;
      return intervalId;
    },
    setTimeout: (callback: () => void) => {
      scheduledCapture = callback;
      return 1;
    },
  });
  plugin.init = window.Asc.plugin.init;
  const init = plugin.init;
  if (typeof init !== 'function') throw new Error('ONLYOFFICE plugin init was not loaded');
  const startInitialization = () => {
    initialization = Promise.resolve(init()).then(() => {
      editorInitialized = true;
      if (!spreadsheet && simulateSelectionAfterInit) {
        currentSelection = selection;
        editorEvents.get('onTargetPositionChanged')?.();
      }
    });
    initializations.push(initialization);
    return initialization;
  };
  startInitialization();

  return {
    messages,
    commandResults,
    status,
    moveSelection() {
      selectionChanged?.();
    },
    setSelectedText(value: string) {
      currentSelection = value;
    },
    fireEditorEvent(event: string) {
      const callback = editorEvents.get(event);
      if (!callback) throw new Error(`Editor event not registered: ${event}`);
      callback();
    },
    async poll() {
      if (!pollSelection) throw new Error('Spreadsheet selection polling not started');
      if (!spreadsheet) await initialization;
      await pollSelection();
    },
    async pollGeneration(index: number) {
      const callback = pollCallbacks[index];
      if (!callback) throw new Error(`Selection poll generation ${index} was not registered`);
      await callback();
    },
    fireCapture() {
      scheduledCapture?.();
    },
    async capture() {
      if (!spreadsheet) await initialization;
      scheduledCapture?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
    async ready() {
      await initialization;
    },
    reinitialize() {
      return startInitialization();
    },
    async waitForInitializations() {
      await Promise.all(initializations);
    },
    releaseInitialSelectionType() {
      releaseInitialSelectionType?.();
      releaseInitialSelectionType = undefined;
    },
    pollStarted() {
      return pollSelection !== undefined;
    },
    destroy() {
      const onDestroy = plugin.onDestroy;
      if (typeof onDestroy === 'function') onDestroy();
    },
    async apply(command: Record<string, unknown>) {
      await initialization;
      if (!parentPort) throw new Error('ONLYOFFICE bridge did not connect');
      return await new Promise<Record<string, unknown>>((resolve) => {
        parentPort!.onmessage = (event) => resolve(event.data as Record<string, unknown>);
        parentPort!.postMessage(command);
      });
    },
    failCommandSynchronously() {
      plugin.callCommand = () => {
        throw new Error('editor unavailable');
      };
    },
    holdCommands() {
      holdCallbacks = true;
    },
    releaseCommand() {
      heldCallbacks.shift()?.();
    },
    range,
    historyPoints,
    writeOrder,
  };
}

describe('ONLYOFFICE editor plugin document context', () => {
  it('reads the current selection after an explicit editor gesture', async () => {
    const instance = createPlugin('Earlier selection');
    await instance.ready();
    instance.setSelectedText('1.1 Introduction\n1.4 Platform Objective');
    instance.fireEditorEvent('onTargetPositionChanged');
    await expect(instance.apply({ type: 'capture', requestId: 'read-1' })).resolves.toMatchObject({
      type: 'capture-result',
      requestId: 'read-1',
      selection: { selectedText: '1.1 Introduction\n1.4 Platform Objective' },
    });
  });

  it('waits for a document selection event before reading Word content', async () => {
    const instance = createPlugin('', undefined, undefined, undefined, true, 'word', false, false);
    await instance.ready();

    expect(
      instance.messages.some((message) => message.type === 'LEAF_OFFICE_SELECTION_INVALIDATED'),
    ).toBe(false);

    expect(instance.messages.some((message) => message.type === 'LEAF_OFFICE_SELECTION')).toBe(
      false,
    );

    instance.setSelectedText('Selected paragraph');
    instance.fireEditorEvent('onTargetPositionChanged');
    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({ selectedText: 'Selected paragraph' });
  });

  it('keeps a Word selection made during initialization for the first capture', async () => {
    const instance = createPlugin(
      '',
      '<html><body><p>Whole document text</p></body></html>',
      undefined,
      undefined,
      true,
      'word',
      false,
      false,
      '',
      undefined,
      true,
    );
    instance.setSelectedText('Selected before the baseline finished');
    instance.fireEditorEvent('onTargetPositionChanged');
    instance.releaseInitialSelectionType();
    await instance.ready();

    const result = await instance.apply({ type: 'capture', requestId: 'capture-during-init' });
    expect(result).toMatchObject({
      type: 'capture-result',
      requestId: 'capture-during-init',
      selection: { selectedText: 'Selected before the baseline finished' },
    });
    expect(result.context).toContain('Selected content:\nSelected before the baseline finished');
    expect(result.context).not.toContain('Document content:');
  });

  it('does not install a selection poll when the editor is destroyed during initialization', async () => {
    const instance = createPlugin(
      '',
      undefined,
      undefined,
      undefined,
      true,
      'word',
      false,
      false,
      '',
      undefined,
      true,
    );

    instance.destroy();
    instance.releaseInitialSelectionType();
    await instance.ready();

    expect(instance.pollStarted()).toBe(false);
    expect(() => instance.fireEditorEvent('onTargetPositionChanged')).toThrow(
      'Editor event not registered: onTargetPositionChanged',
    );
  });

  it('ignores a selection baseline that resolves after a newer editor initialization', async () => {
    const selectionReader = jest.fn((callback: (value: string) => void) => {
      callback('current editor baseline');
    });
    const instance = createPlugin(
      'old editor selection',
      undefined,
      undefined,
      selectionReader,
      true,
      'word',
      false,
      false,
      '',
      undefined,
      true,
    );

    instance.setSelectedText('current editor baseline');
    await instance.reinitialize();
    instance.releaseInitialSelectionType();
    await instance.waitForInitializations();
    // The stale initialization must not read the selection after its type callback
    // is released. The active poll can still read it on demand.
    expect(selectionReader).not.toHaveBeenCalled();
    await instance.pollGeneration(0);

    expect(selectionReader).toHaveBeenCalledTimes(1);
    expect(
      instance.messages.some((message) => message.type === 'LEAF_OFFICE_SELECTION_INVALIDATED'),
    ).toBe(false);
  });

  it('does not let an older selection poll overwrite the current editor snapshot', async () => {
    let releaseOldPoll: ((value: string) => void) | undefined;
    let selectionReadCount = 0;
    const readSelection = jest.fn((callback: (value: string) => void) => {
      selectionReadCount += 1;
      if (selectionReadCount === 1) releaseOldPoll = callback;
      else callback('current editor selection');
    });
    const instance = createPlugin(
      '',
      undefined,
      undefined,
      readSelection,
      true,
      'word',
      false,
      false,
    );
    await instance.ready();

    const oldPoll = instance.pollGeneration(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(releaseOldPoll).toBeDefined();

    await instance.reinitialize();
    if (!releaseOldPoll) throw new Error('Expected the first editor poll to remain pending');
    releaseOldPoll('stale editor selection');
    await oldPoll;

    expect(readSelection).toHaveBeenCalledTimes(2);
    expect(
      instance.messages.some((message) => message.type === 'LEAF_OFFICE_SELECTION_INVALIDATED'),
    ).toBe(false);
  });

  it('does not publish the selection present at startup, then captures a changed selection', async () => {
    const instance = createPlugin(
      'LEAF Sma',
      '<html><body><p>Whole document text</p></body></html>',
      undefined,
      undefined,
      true,
      'word',
      false,
      false,
    );
    await instance.ready();
    instance.fireEditorEvent('onExternalMouseUp');
    const finalSelection =
      'LEAF Smart Community is an AI-driven Property Management and Visitor Management platform designed to support digital transformation.';

    const startupCapture = await instance.apply({ type: 'capture', requestId: 'startup' });
    const initialSelection = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    );
    expect(startupCapture).toMatchObject({
      type: 'capture-result',
      selection: { selectedText: '' },
    });
    expect(startupCapture.context).toContain('Document content:\nWhole document text');
    expect(startupCapture.context).not.toContain('Selected content');
    expect(initialSelection?.selection).toMatchObject({ selectedText: '' });

    instance.setSelectedText(finalSelection);
    instance.fireEditorEvent('onTargetPositionChanged');
    await instance.capture();

    const selections = instance.messages.filter(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    );
    const selection = selections[selections.length - 1];
    expect(selection?.selection).toMatchObject({ selectedText: finalSelection });
    expect(selection?.context).toContain(finalSelection);
  });

  it('captures a changed Word selection even when ONLYOFFICE emits no selection event', async () => {
    const instance = createPlugin('', undefined, undefined, undefined, true, 'word', false, false);
    await instance.ready();

    instance.setSelectedText(
      'Part A — Company & Proposal Overview\n1. Company & Platform Overview\n10. Hardware Integration, Installation, Testing & Labor',
    );
    await instance.poll();
    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({
      selectedText:
        'Part A — Company & Proposal Overview\n1. Company & Platform Overview\n10. Hardware Integration, Installation, Testing & Labor',
    });
  });

  it('reads the selected table content when the editor returns no plain selection text', async () => {
    const tableRows = [
      'Part A — Company &amp; Proposal Overview',
      '1. Company &amp; Platform Overview',
      '2. Platform Core Focus',
      '3. Proposal Objective',
      'Part B — Commercial Package, Subscription &amp; Fees',
      '4. LEAF PMS Pricing, Early Bird Package &amp; Fee Arrangement',
      'Part C — LEAF AI PMS Service Scope',
      '5. LEAF AI Property Management System Service Scope',
      'Part D — Customer Onboarding &amp; Testing Arrangement',
      '6. Customer Onboarding &amp; Setup Flow',
      '7. Testing Period &amp; Post-Testing Arrangement',
      'Part E — VMS, Hardware &amp; Additional Cost',
      '8. Visitor Management System',
      '9. Additional Requirement',
      '10. Hardware Integration, Installation, Testing &amp; Labor',
    ];
    const tableHtml = `<table>${tableRows
      .map((row) => `<tr><td>${row}</td></tr>`)
      .join('')}</table>`;
    const instance = createPlugin(
      '',
      undefined,
      undefined,
      undefined,
      true,
      'word',
      false,
      true,
      tableHtml,
      'text',
    );

    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    for (const row of tableRows) {
      expect(selection?.context).toContain(row.replaceAll('&amp;', '&'));
    }
    expect(selection?.selection).toMatchObject({
      selectedText: expect.stringContaining('1. Company & Platform Overview'),
    });
    expect((selection?.selection as { selectedText: string }).selectedText).toContain(
      '10. Hardware Integration, Installation, Testing & Labor',
    );
  });

  it('attaches the cell values and formulas for a 70-cell selection', async () => {
    const values = Array.from({ length: 35 }, (_, row) => [
      `Item ${row + 1}`,
      `Description ${row + 1}`,
    ]);
    const instance = createPlugin('', undefined, {
      address: '$B$9:$C$43',
      values,
      formulas: values.map(() => ['', '']),
    });

    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({
      range: '$B$9:$C$43',
      cellCount: 70,
      captureRevision: expect.any(Number),
      values,
    });
    expect(selection?.context).toContain('Item 1');
    expect(selection?.context).toContain('Description 35');

    const updatedValues = values.map((row, index) => [
      `Revised ${index + 1}`,
      `Updated description ${index + 1}`,
    ]);
    const response = updatedValues.map((row) => row.join('\t')).join('\n');
    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-70-cells',
      target: selection?.selection,
      text: response,
      cellValues: updatedValues,
    });
    expect(result).toMatchObject({ accepted: true, code: 'APPLIED' });
    expect(instance.range.SetValue).toHaveBeenCalledWith(updatedValues);
  });

  it('keeps full spreadsheet cell text in the captured context', async () => {
    const instance = createPlugin('', undefined, {
      address: '$A$1',
      values: [['x'.repeat(141)]],
      formulas: [['']],
    });

    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({ contextComplete: true });
    expect(selection?.selection).toMatchObject({ values: [['x'.repeat(141)]] });
    expect(selection?.context).toContain('x'.repeat(141));
  });

  it('captures and applies selected spreadsheet ranges up to 1,000 cells', async () => {
    const values = Array.from({ length: 100 }, (_, row) =>
      Array.from({ length: 10 }, (_, column) => `R${row + 1}C${column + 1}`),
    );
    const instance = createPlugin('', undefined, {
      address: '$A$1:$J$100',
      values,
      formulas: values.map((row) => row.map(() => '')),
    });

    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({ cellCount: 1000, values });
    expect(selection?.context).toContain('R100C10');

    const updatedValues = values.map((row) => row.map((cell) => `Edited ${cell}`));
    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-1000-cells',
      target: selection?.selection,
      text: updatedValues.map((row) => row.join('\t')).join('\n'),
      cellValues: updatedValues,
    });

    expect(result).toMatchObject({ accepted: true, code: 'APPLIED' });
    expect(instance.range.SetValue).toHaveBeenCalledWith(updatedValues);
  });

  it('attaches only the range address when a spreadsheet selection exceeds 1,000 cells', async () => {
    const values = Array.from({ length: 101 }, () => Array.from({ length: 10 }, () => 'value'));
    const instance = createPlugin('', undefined, {
      address: '$A$1:$J$101',
      values,
      formulas: values.map((row) => row.map(() => '')),
    });

    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({ cellCount: 1010, contextComplete: false });
    expect(selection?.context).toContain('1,000-cell content limit');
  });

  it('does not attach a partial snapshot when selected content exceeds 100,000 characters', async () => {
    const instance = createPlugin('', undefined, {
      address: '$A$1',
      values: [['x'.repeat(100_001)]],
      formulas: [['']],
    });

    await instance.capture();

    const selection = instance.messages.find((message) => message.type === 'LEAF_OFFICE_SELECTION');
    expect(selection?.selection).toMatchObject({ contextComplete: false });
    expect(selection?.selection).not.toHaveProperty('value');
    expect(selection?.context).toContain('100,000-character context limit');
  });

  it('waits for the selection read before dispatching an overlapping apply command', async () => {
    const instance = createPlugin('', undefined, {
      address: '$A$1:$B$2',
      values: [
        ['1', '2'],
        ['3', '4'],
      ],
      formulas: [
        ['', ''],
        ['', ''],
      ],
    });
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    instance.holdCommands();
    const polling = instance.poll();
    await Promise.resolve();
    const before = instance.commandResults.length;
    const applying = instance.apply({
      type: 'apply',
      requestId: 'queued',
      target,
      text: 'a\tb\nc\td',
      cellValues: [
        ['a', 'b'],
        ['c', 'd'],
      ],
    });
    await Promise.resolve();
    expect(instance.commandResults).toHaveLength(before);
    expect(instance.range.SetValue).not.toHaveBeenCalled();
    instance.releaseCommand();
    await polling;
    await Promise.resolve();
    expect(instance.range.SetValue).toHaveBeenCalledTimes(1);
    instance.releaseCommand();
    expect(await applying).toMatchObject({ requestId: 'queued', accepted: true });
  });
  it('reports exceptions raised inside the serialized spreadsheet command', async () => {
    const instance = createPlugin('', undefined, {
      address: '$A$1:$B$2',
      values: [
        ['1', '2'],
        ['3', '4'],
      ],
      formulas: [
        ['', ''],
        ['', ''],
      ],
    });
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    instance.range.SetValue.mockImplementation(() => {
      throw new Error('editor failure');
    });
    const result = await instance.apply({
      type: 'apply',
      requestId: 'failed-inner-command',
      target,
      text: 'a\tb\nc\td',
      cellValues: [
        ['a', 'b'],
        ['c', 'd'],
      ],
    });
    expect(result).toMatchObject({
      requestId: 'failed-inner-command',
      accepted: false,
      code: 'EDITOR_WRITE_FAILED',
    });
  });
  it('reports synchronous editor command failures instead of leaving the request pending', async () => {
    const instance = createPlugin('', undefined, {
      address: '$A$1:$B$2',
      values: [
        ['1', '2'],
        ['3', '4'],
      ],
      formulas: [
        ['', ''],
        ['', ''],
      ],
    });
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    instance.failCommandSynchronously();
    const result = await instance.apply({
      type: 'apply',
      requestId: 'failed-command',
      target,
      text: 'a\tb\nc\td',
      cellValues: [
        ['a', 'b'],
        ['c', 'd'],
      ],
    });
    expect(result).toMatchObject({
      requestId: 'failed-command',
      accepted: false,
      code: 'EDITOR_WRITE_FAILED',
    });
    expect(instance.range.SetValue).not.toHaveBeenCalled();
  });
  it('preserves a multi-paragraph selection as the exact target and context', async () => {
    const selectedText = 'First line\nSecond line\nThird line';
    const instance = createPlugin(selectedText);

    await instance.capture();

    const message = instance.messages.find((item) => item.type === 'LEAF_OFFICE_SELECTION');
    expect(message?.context).toContain(`Selected content:\n${selectedText}`);
    expect(message?.selection).toMatchObject({ kind: 'word', selectedText });
  });

  it('attaches extracted document text when there is no highlighted selection', async () => {
    const instance = createPlugin(
      '',
      '<html><head><style>.private{}</style></head><body><p>Current document text</p><script>ignored()</script></body></html>',
      undefined,
      undefined,
      true,
      'word',
      false,
      true,
      '<p>Current document text</p>',
    );

    await instance.capture();

    const selectionMessages = instance.messages.filter(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    );
    expect(selectionMessages).toHaveLength(1);
    expect(selectionMessages[0].context).toContain('Document content:\nCurrent document text');
    expect(selectionMessages[0].context).not.toContain('Selected content');
    expect(selectionMessages[0].context).not.toContain('ignored()');
  });

  it('does not publish a fake whole-document context when the read fails', async () => {
    const instance = createPlugin('');

    await instance.capture();

    expect(
      instance.messages.filter((message) => message.type === 'LEAF_OFFICE_SELECTION'),
    ).toHaveLength(0);
    expect(instance.status.textContent).toContain('will not include document context');
  });

  it('attaches spreadsheet cells using their absolute A1 addresses and formulas', async () => {
    const instance = createPlugin('', undefined, {
      address: '$C$7:$D$8',
      values: [
        ['120', '130'],
        ['=SUM(C7:D7)', '250'],
      ],
      formulas: [
        ['', ''],
        ['=SUM(C7:D7)', ''],
      ],
    });

    await instance.capture();

    const selectionMessage = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    );
    expect(selectionMessage).toBeDefined();
    expect(selectionMessage?.context).toContain('Sheet: Costs');
    expect(selectionMessage?.context).toContain('Range: $C$7:$D$8');
    expect(selectionMessage?.context).toContain('C7: 120');
    expect(selectionMessage?.context).toContain('D7: 130');
    expect(selectionMessage?.context).toContain('C8: =SUM(C7:D7) (formula: =SUM(C7:D7))');
    expect(selectionMessage?.context).toContain('D8: 250');
  });

  it.each(['onExternalMouseUp', 'onChangeCurrentSheet', 'onClick'])(
    'refreshes the spreadsheet range after %s',
    async (event) => {
      const spreadsheet = { address: '$A$1', values: [['one']], formulas: [['']] };
      const instance = createPlugin('', undefined, spreadsheet);
      await instance.capture();
      spreadsheet.address = '$A$2:$B$3';
      spreadsheet.values = [
        ['a', 'b'],
        ['c', 'd'],
      ];
      spreadsheet.formulas = [
        ['', ''],
        ['', ''],
      ];
      instance.fireEditorEvent(event);
      await instance.capture();
      const selections = instance.messages.filter(
        (message) => message.type === 'LEAF_OFFICE_SELECTION',
      );
      expect(selections.at(-1)?.selection).toMatchObject({ range: '$A$2:$B$3', cellCount: 4 });
      expect(selections.at(-1)?.context).toContain('B3: d');
    },
  );

  it('ignores a stale selection read that finishes after a newer selection', async () => {
    const pendingReads: Array<(value: string) => void> = [];
    let selectionReads = 0;
    const instance = createPlugin(
      '',
      undefined,
      undefined,
      (callback) => {
        selectionReads += 1;
        if (selectionReads === 2) callback('');
        else pendingReads.push(callback);
      },
      true,
      'word',
      false,
      false,
    );

    await instance.ready();
    instance.fireEditorEvent('onTargetPositionChanged');
    instance.fireCapture();
    await Promise.resolve();
    await Promise.resolve();
    instance.fireEditorEvent('onTargetPositionChanged');
    instance.fireCapture();
    await Promise.resolve();
    await Promise.resolve();
    expect(pendingReads).toHaveLength(2);

    pendingReads[1]('Latest selection');
    await Promise.resolve();
    pendingReads[0]('Stale selection');
    await Promise.resolve();
    await Promise.resolve();

    const selectionMessages = instance.messages.filter(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    );
    expect(selectionMessages).toHaveLength(1);
    expect(selectionMessages[0].context).toContain('Latest selection');
    expect(selectionMessages[0].context).not.toContain('Stale selection');
  });

  it('invalidates the previous selection before reading a new one', async () => {
    const spreadsheet = { address: '$A$1', values: [['one']], formulas: [['']] };
    const instance = createPlugin('', undefined, spreadsheet);
    await instance.capture();
    instance.fireEditorEvent('onExternalMouseUp');
    expect(instance.messages.at(-1)).toMatchObject({
      type: 'LEAF_OFFICE_SELECTION_INVALIDATED',
      sessionId: 'session-1',
      conversationId: 'conversation-1',
    });
    spreadsheet.address = '$B$2';
    await instance.capture();
    expect(instance.messages.at(-1)?.selection).toMatchObject({ range: '$B$2' });
  });

  it('detects a changed multi-cell selection when the editor emits no selection event', async () => {
    const spreadsheet = { address: '$A$1', values: [['one']], formulas: [['']] };
    const instance = createPlugin('', undefined, spreadsheet);
    await instance.capture();
    const messagesBefore = instance.messages.length;
    await instance.poll();
    expect(instance.messages).toHaveLength(messagesBefore);
    spreadsheet.address = '$B$3:$C$4';
    spreadsheet.values = [
      ['a', 'b'],
      ['c', 'd'],
    ];
    spreadsheet.formulas = [
      ['', ''],
      ['', ''],
    ];
    await instance.poll();
    expect(instance.messages.at(-1)?.type).toBe('LEAF_OFFICE_SELECTION_INVALIDATED');
    await instance.capture();
    expect(instance.messages.at(-1)?.selection).toMatchObject({ range: '$B$3:$C$4', cellCount: 4 });
  });

  it('applies an exact-shape multi-cell response only to the unchanged captured range', async () => {
    const instance = createPlugin('', undefined, {
      address: '$A$1:$B$2',
      values: [
        ['1', '2'],
        ['3', '4'],
      ],
      formulas: [
        ['', ''],
        ['', ''],
      ],
    });
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-1',
      target,
      text: '10\t20\n30\t40',
      cellValues: [
        ['10', '20'],
        ['30', '40'],
      ],
    });

    expect(result.code).toBe('APPLIED');
    expect(result).toMatchObject({ type: 'apply-result', requestId: 'apply-1', accepted: true });
    expect(instance.range.SetValue).toHaveBeenCalledWith([
      ['10', '20'],
      ['30', '40'],
    ]);
    expect(instance.historyPoints).toEqual(['write']);
    expect(instance.writeOrder).toEqual(['write']);
  });

  it('uses the native paste action to replace selected document text', async () => {
    const instance = createPlugin('Selected text');
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;

    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-word',
      target,
      text: 'Updated text',
    });

    expect(result).toMatchObject({ accepted: true, code: 'APPLIED' });
    expect(instance.writeOrder).toEqual(['write']);
  });

  it('refuses to replace text when the selection changed after the request', async () => {
    let currentSelection = 'First line\nSecond line\nThird line';
    const instance = createPlugin('', undefined, undefined, (callback) =>
      callback(currentSelection),
    );
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    currentSelection = 'A different selection';

    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-stale-selection',
      target,
      text: 'Replacement',
    });

    expect(result).toMatchObject({ accepted: false, code: 'SELECTION_CHANGED' });
    expect(instance.writeOrder).toEqual([]);
  });

  it('distinguishes a changed selection revision from changed text', async () => {
    const instance = createPlugin('Selected text');
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    instance.fireEditorEvent('onTargetPositionChanged');
    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-stale-revision',
      target,
      text: 'Replacement',
    });
    expect(result).toMatchObject({ accepted: false, code: 'SELECTION_REVISION_CHANGED' });
    expect(instance.writeOrder).toEqual([]);
  });

  it('rejects a selection moved while the editor is reading the selected text', async () => {
    let reads = 0;
    let finishRead: ((value: string) => void) | undefined;
    const instance = createPlugin('', undefined, undefined, (callback) => {
      reads += 1;
      if (reads === 1) callback('Selected text');
      else finishRead = callback;
    });
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    const result = instance.apply({
      type: 'apply',
      requestId: 'apply-moving-selection',
      target,
      text: 'Replacement',
    });
    await Promise.resolve();
    instance.fireEditorEvent('onTargetPositionChanged');
    if (!finishRead) throw new Error('Expected editor selection read');
    finishRead('Selected text');
    expect(await result).toMatchObject({ accepted: false, code: 'SELECTION_REVISION_CHANGED' });
    expect(instance.writeOrder).toEqual([]);
  });

  it('reports a failed editor paste rather than claiming the document was changed', async () => {
    const instance = createPlugin(
      'Selected text',
      undefined,
      undefined,
      undefined,
      true,
      'word',
      true,
    );
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;

    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-failed',
      target,
      text: 'Replacement',
    });

    expect(result).toMatchObject({ accepted: false, code: 'EDITOR_WRITE_FAILED' });
  });

  it('accepts the presentation history checkpoint API, which returns no value', async () => {
    const instance = createPlugin(
      'Selected slide text',
      undefined,
      undefined,
      undefined,
      undefined,
      'slide',
    );
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;

    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-slide',
      target,
      text: 'Updated slide text',
    });

    expect(result).toMatchObject({ accepted: true, code: 'APPLIED' });
    expect(instance.writeOrder).toEqual(['checkpoint', 'write']);
  });

  it('uses the editor paste history for document text without a separate checkpoint', async () => {
    const instance = createPlugin('Selected text', undefined, undefined, undefined, false, 'word');
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;

    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-word-checkpoint-failure',
      target,
      text: 'Replacement',
    });

    expect(result).toMatchObject({ accepted: true, code: 'APPLIED' });
    expect(instance.writeOrder).toEqual(['write']);
  });

  it('writes a spreadsheet without requiring a separate native history checkpoint', async () => {
    const instance = createPlugin(
      '',
      undefined,
      { address: '$A$1', values: [['1']], formulas: [['']] },
      undefined,
      false,
    );
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;

    const result = await instance.apply({
      type: 'apply',
      requestId: 'apply-checkpoint-failure',
      target,
      text: '10',
    });

    expect(result).toMatchObject({
      type: 'apply-result',
      requestId: 'apply-checkpoint-failure',
      accepted: true,
      code: 'APPLIED',
    });
    expect(instance.range.SetValue).toHaveBeenCalledWith('10');
    expect(instance.historyPoints).toEqual(['write']);
  });

  it.each([1, 2])('reports an editor refusal for a %s-cell selection', async (count) => {
    const instance = createPlugin('', undefined, {
      address: count === 1 ? '$A$1' : '$A$1:$B$1',
      values: [Array.from({ length: count }, (_, index) => String(index))],
      formulas: [Array.from({ length: count }, () => '')],
    });
    instance.range.SetValue.mockReturnValue(false);
    await instance.capture();
    const target = instance.messages.find(
      (message) => message.type === 'LEAF_OFFICE_SELECTION',
    )?.selection;
    const result = await instance.apply({
      type: 'apply',
      requestId: 'refused-write',
      target,
      text: count === 1 ? '10' : '10\t20',
      ...(count === 2 ? { cellValues: [['10', '20']] } : {}),
    });
    expect(instance.range.SetValue).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ accepted: false, code: 'EDITOR_WRITE_FAILED' });
  });
});
