import { useEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import type { ChatFormValues, TAskFunction } from '~/common';
import { ChatFormProvider, useChatFormContext } from '~/Providers/ChatFormContext';
import Capture from '~/components/Chat/Input/Composer/Capture';
import { captureStream } from './captureStream';
import useDictation from '../useDictation';

/**
 * The engines only report a completed transcription when Auto Send Text is
 * configured, so the composer's own stop-and-send cannot be built on that
 * callback alone. These cases pin the three ways a take can be spent, sent on
 * request, sent by the setting, or thrown away, against both engines.
 */

let mockSetTextCallback: (text: string, takeId?: number) => void;
let mockOnTranscriptionComplete: (text: string) => void;
let mockOnTranscriptionSettled: () => void;
const mockStart = jest.fn();
const mockStop = jest.fn();
const mockAbort = jest.fn();
let mockIsListening: boolean;
let mockIsRestarting: boolean;
let mockIsLoading: boolean;
let mockCaptureStream: MediaStream | null;

jest.mock('../useSpeechToText', () => ({
  __esModule: true,
  default: (
    setText: (text: string, takeId?: number) => void,
    complete: (text: string) => void,
    settled: () => void,
  ) => {
    mockSetTextCallback = setText;
    mockOnTranscriptionComplete = complete;
    mockOnTranscriptionSettled = settled;
    return {
      isListening: mockIsListening,
      isRestarting: mockIsRestarting,
      isLoading: mockIsLoading,
      captureStream: mockCaptureStream,
      startRecording: mockStart,
      stopRecording: mockStop,
      abortRecording: mockAbort,
    };
  },
}));

const mockShowToast = jest.fn();

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.mock('../../useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

const ask = jest.fn(() => true) as unknown as jest.Mock & TAskFunction;

function setup({
  autoSendText = -1,
  speechToText = true,
  draft = '',
  isSubmitting = false,
  duringRunSubmit,
  filesLoading = false,
  deferComposerReset = false,
  disabled = false,
  index,
}: {
  autoSendText?: number;
  speechToText?: boolean;
  draft?: string;
  isSubmitting?: boolean;
  duringRunSubmit?: (text: string) => boolean | void;
  filesLoading?: boolean;
  deferComposerReset?: boolean;
  disabled?: boolean;
  index?: number;
} = {}) {
  let text = draft;
  let uploading = filesLoading;
  let speechDisabled = disabled;
  const watchers = new Set<
    (values: { text: string }, info: { name?: string }) => void
  >();
  const notifyWatchers = (name?: string) => {
    watchers.forEach((watcher) => watcher({ text }, { name }));
  };
  const methods = {
    setValue: jest.fn((_name: string, value: string) => {
      text = value;
      notifyWatchers(_name);
    }),
    reset: jest.fn((values: { text: string }) => {
      text = values.text;
      notifyWatchers();
    }),
    getValues: jest.fn(() => text),
    watch: jest.fn(
      (callback: (values: { text: string }, info: { name?: string }) => void) => {
        watchers.add(callback);
        return { unsubscribe: () => watchers.delete(callback) };
      },
    ),
  };
  const view = renderHook(() => {
    const dictationOptions = {
      ask: ask as unknown as TAskFunction,
      methods: methods as never,
      isSubmitting,
      duringRunSubmit,
      filesLoading: uploading,
      deferComposerReset,
      disabled: speechDisabled,
      autoSendText,
      speechToText,
      index,
    };
    return useDictation(dictationOptions);
  });
  return {
    ...view,
    methods,
    currentText: () => text,
    setFilesLoading: (value: boolean) => {
      uploading = value;
    },
    setDisabled: (value: boolean) => {
      speechDisabled = value;
    },
  };
}

/** Ends the take the way an engine does: listening clears, then the engine
 * reports that its final transcript has landed. */
const settle = async (rerender: () => void) => {
  mockIsListening = false;
  act(() => {
    rerender();
  });
  act(() => mockOnTranscriptionSettled());
};

describe('useDictation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStop.mockReset();
    jest.useFakeTimers();
    mockIsListening = false;
    mockIsRestarting = false;
    mockIsLoading = false;
    mockCaptureStream = null;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('forwards React Hook Form watch subscriptions through the chat form provider', () => {
    const watched = jest.fn();

    function WatchProbe() {
      const { watch } = useChatFormContext();
      useEffect(() => {
        const subscription = watch(watched);
        return () => subscription.unsubscribe();
      }, [watch]);
      return null;
    }

    function Form() {
      const methods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
      return (
        <ChatFormProvider {...methods}>
          <WatchProbe />
          <button onClick={() => methods.setValue('text', 'restored text')}>Update</button>
        </ChatFormProvider>
      );
    }

    const view = render(<Form />);
    act(() => fireEvent.click(view.getByRole('button', { name: 'Update' })));

    expect(watched).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'restored text' }),
      expect.objectContaining({ name: 'text' }),
    );
  });

  it('keeps recognition editable and ignores late results after the user corrects it', async () => {
    const { result, rerender, currentText, methods } = setup({
      draft: 'typed draft',
      autoSendText: 0,
    });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('interim words'));
    expect(currentText()).toBe('typed draft interim words');

    act(() => mockSetTextCallback('final words'));
    expect(currentText()).toBe('typed draft final words');
    act(() => {
      result.current.onComposerEdit('typed draft corrected words');
      methods.setValue('text', 'typed draft corrected words');
    });
    expect(mockStop).toHaveBeenCalledTimes(1);
    act(() => mockSetTextCallback('late interim words'));
    act(() => mockOnTranscriptionComplete('late final words'));
    await settle(rerender);
    expect(currentText()).toBe('typed draft corrected words');
    expect(ask).not.toHaveBeenCalled();
  });

  it('renders dictated text and corrections in one editable textarea', () => {
    function EditableComposer() {
      const methods = useForm<ChatFormValues>({ defaultValues: { text: 'typed draft' } });
      const text = useWatch({ control: methods.control, name: 'text' });
      const dictation = useDictation({
        ask: ask as unknown as TAskFunction,
        methods,
        isSubmitting: false,
        filesLoading: false,
        deferComposerReset: false,
        disabled: false,
        autoSendText: -1,
        speechToText: true,
      });
      const { ref, ...registerProps } = methods.register('text');
      return (
        <>
          <textarea
            {...registerProps}
            ref={ref}
            value={text ?? ''}
            data-testid="composer"
            onChange={(event) => {
              dictation.onComposerEdit(event.currentTarget.value);
              registerProps.onChange(event);
            }}
          />
          <Capture dictation={dictation} />
          <button type="button" onClick={dictation.start}>
            Start recording
          </button>
        </>
      );
    }

    const view = render(<EditableComposer />);
    const composer = view.getByTestId('composer') as HTMLTextAreaElement;
    fireEvent.click(view.getByRole('button', { name: 'Start recording' }));
    mockIsListening = true;
    view.rerender(<EditableComposer />);

    act(() => mockSetTextCallback('recognized words'));
    expect(composer).toHaveValue('typed draft recognized words');
    expect(view.getByRole('status')).not.toHaveTextContent('recognized words');

    fireEvent.change(composer, { target: { value: 'typed draft corrected words' } });
    expect(mockStop).toHaveBeenCalledTimes(1);
    act(() => mockOnTranscriptionComplete('late final words'));

    expect(composer).toHaveValue('typed draft corrected words');
    expect(view.getByRole('status')).not.toHaveTextContent('recognized words');
    expect(ask).not.toHaveBeenCalled();
  });

  it('cancels an armed send when the user edits the live recognition', async () => {
    const { result, rerender, methods, currentText } = setup({ autoSendText: 0 });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('first guess'));
    act(() => result.current.stopAndSend());
    act(() => {
      result.current.onComposerEdit('corrected guess');
      methods.setValue('text', 'corrected guess');
    });
    act(() => mockOnTranscriptionComplete('late final guess'));
    await settle(rerender);
    expect(currentText()).toBe('corrected guess');
    expect(ask).not.toHaveBeenCalled();
  });

  it('keeps an edit reviewable when it arrives before the first result after stop-and-send', async () => {
    const { result, rerender, methods, currentText } = setup({
      autoSendText: 0,
      draft: 'typed draft',
    });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => result.current.stopAndSend());

    act(() => {
      result.current.onComposerEdit('typed draft revised');
      methods.setValue('text', 'typed draft revised');
    });
    act(() => mockSetTextCallback('spoken words'));
    act(() => mockOnTranscriptionComplete('spoken words'));
    await settle(rerender);

    expect(currentText()).toBe('typed draft revised spoken words');
    expect(ask).not.toHaveBeenCalled();
  });

  it('restores the draft on cancel and ignores late results from that take', () => {
    const { result, methods, currentText } = setup({ draft: 'typed draft' });
    act(() => result.current.start());
    const takeId = mockStart.mock.calls.at(-1)?.[0];
    act(() => mockSetTextCallback('discard these words', takeId));
    expect(currentText()).toBe('typed draft discard these words');
    act(() => result.current.cancel());
    act(() => mockSetTextCallback('late words', takeId));
    expect(currentText()).toBe('typed draft');
    expect(methods.setValue).toHaveBeenLastCalledWith('text', 'typed draft', {
      shouldValidate: true,
    });
  });

  it('keeps a correction made to the live preview when the take is canceled', () => {
    const { result, methods, currentText } = setup({ draft: 'typed draft' });
    act(() => result.current.start());
    act(() => mockSetTextCallback('recognition guess'));
    act(() => {
      result.current.onComposerEdit('typed draft corrected guess');
      methods.setValue('text', 'typed draft corrected guess');
    });
    act(() => result.current.cancel());
    expect(currentText()).toBe('typed draft corrected guess');
  });

  it('includes text entered before the first recognition result', () => {
    const { result, methods, currentText } = setup({ draft: 'original draft' });
    act(() => result.current.start());
    act(() => {
      result.current.onComposerEdit('updated draft');
      methods.setValue('text', 'updated draft');
    });
    act(() => mockSetTextCallback('spoken words'));
    expect(currentText()).toBe('updated draft spoken words');
  });

  it('does not auto-send when the user edits during recording before recognition starts', async () => {
    const { result, rerender, methods, currentText } = setup({ autoSendText: 0 });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => {
      result.current.onComposerEdit('manual correction');
      methods.setValue('text', 'manual correction');
    });
    act(() => mockSetTextCallback('spoken words'));
    act(() => mockOnTranscriptionComplete('spoken words'));
    await settle(rerender);

    expect(currentText()).toBe('manual correction spoken words');
    expect(ask).not.toHaveBeenCalled();
  });

  it('freezes an active take when the host consumes and clears its composer text', () => {
    const { result, rerender, methods, currentText } = setup({ draft: 'consumed draft' });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('spoken words'));
    expect(currentText()).toBe('consumed draft spoken words');

    act(() => methods.reset({ text: '' }));
    act(() => mockSetTextCallback('late interim words'));
    act(() => mockOnTranscriptionComplete('late final words'));

    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(currentText()).toBe('');
    expect(ask).not.toHaveBeenCalled();
  });

  it('preserves a host-restored answer before the first recognition result', () => {
    const { result, rerender, methods, currentText } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => methods.setValue('text', 'restored answer'));
    act(() => mockSetTextCallback('late interim words'));
    act(() => mockOnTranscriptionComplete('late final words'));

    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(currentText()).toBe('restored answer');
    expect(ask).not.toHaveBeenCalled();
  });

  it('freezes a take when the host restores text equal to the current recognition', () => {
    const { result, rerender, methods, currentText } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('restored answer'));
    expect(currentText()).toBe('restored answer');

    act(() => methods.setValue('text', 'restored answer'));
    act(() => mockSetTextCallback('later interim recognition'));
    act(() => mockOnTranscriptionComplete('later final recognition'));

    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(currentText()).toBe('restored answer');
    expect(ask).not.toHaveBeenCalled();
  });

  it('passes the capture identity to the composer and clears it after stop', () => {
    const stream = captureStream();
    mockCaptureStream = stream;
    mockIsListening = true;
    const { result, rerender } = setup();
    expect(result.current.captureStream).toBe(stream);
    mockCaptureStream = null;
    mockIsListening = false;
    rerender();
    expect(result.current.captureStream).toBeNull();
  });

  it('sends on stop-and-send even with Auto Send Text off, which reports no transcription', async () => {
    const { result, rerender, currentText } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('take me somewhere'));
    act(() => result.current.stopAndSend());
    await settle(rerender);

    expect(ask).toHaveBeenCalledWith({ text: 'take me somewhere' });
    expect(currentText()).toBe('');
  });

  it('waits for the final browser transcript before sending', async () => {
    const { result, rerender } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('interim words'));
    act(() => result.current.stopAndSend());
    mockIsListening = false;
    act(() => rerender());

    expect(ask).not.toHaveBeenCalled();
    act(() => mockSetTextCallback('final words'));
    act(() => mockOnTranscriptionSettled());

    expect(ask).toHaveBeenCalledWith({ text: 'final words' });
  });

  it('keeps stop available while the continuous recognizer restarts', () => {
    const { result, rerender } = setup();
    act(() => result.current.start());
    mockIsRestarting = true;
    act(() => rerender());

    expect(result.current.active).toBe(true);
    expect(result.current.restarting).toBe(true);
    act(() => result.current.stopToComposer());
    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it('does not send a take when the browser recognizer fails to stop', async () => {
    mockStop.mockRejectedValueOnce(new Error('VOICE_RECOGNIZER_STOP_TIMEOUT'));
    const { result, rerender, currentText } = setup({ draft: 'existing draft' });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('dictated words'));
    act(() => result.current.stopAndSend());

    await act(async () => Promise.resolve());
    mockIsListening = false;
    act(() => rerender());
    act(() => mockOnTranscriptionComplete('late words'));

    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('existing draft dictated words');
    expect(result.current.transcribing).toBe(false);
    expect(mockShowToast).toHaveBeenCalledWith({
      message: 'com_ui_speech_stop_failed',
      status: 'error',
    });
  });

  it('ignores an old stop failure after cancel and a new take starts', async () => {
    let rejectOldStop: (reason: Error) => void = () => undefined;
    mockStop.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectOldStop = reject;
        }),
    );
    mockStop.mockResolvedValueOnce(undefined);
    const { result, rerender, currentText } = setup({ draft: 'draft' });

    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => result.current.stopAndSend());
    act(() => result.current.cancel());
    expect(currentText()).toBe('draft');

    mockIsListening = false;
    act(() => rerender());
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('new words'));
    act(() => result.current.stopAndSend());
    expect(result.current.transcribing).toBe(true);

    await act(async () => {
      rejectOldStop(new Error('old stop failed'));
      await Promise.resolve();
    });
    expect(result.current.transcribing).toBe(true);
    expect(currentText()).toBe('draft new words');
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();

    await settle(rerender);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith({ text: 'draft new words' });
  });

  it('keeps a user edit intact when a Chinese recording settles', async () => {
    const { result, rerender, methods, currentText } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('我要到'));
    act(() => {
      result.current.onComposerEdit('圖片：https://example.com/photo');
      methods.setValue('text', '圖片：https://example.com/photo');
    });
    act(() => mockSetTextCallback('我要到吉隆坡。'));
    await settle(rerender);

    expect(currentText()).toBe('圖片：https://example.com/photo');
    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it('appends recognition after text entered before recognition begins', async () => {
    const { result, rerender, methods, currentText } = setup({ draft: 'typed draft' });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('I need fly'));
    expect(currentText()).toBe('typed draft I need fly');
    act(() => {
      result.current.onComposerEdit('typed draft I need fly https://example.com/photo');
      methods.setValue('text', 'typed draft I need fly https://example.com/photo');
    });
    act(() => mockSetTextCallback('I need to fly from Kuala Lumpur.'));
    expect(currentText()).toBe(
      'typed draft I need fly https://example.com/photo',
    );
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it('preserves text typed after cancel when a discarded result arrives', () => {
    const { result, methods, currentText } = setup({ draft: 'original draft' });
    act(() => result.current.start());
    act(() => result.current.cancel());
    act(() => methods.setValue('text', 'new text after cancel'));
    act(() => mockOnTranscriptionComplete('discarded recording'));
    expect(currentText()).toBe('new text after cancel');
    expect(ask).not.toHaveBeenCalled();
  });

  it('merges the final external transcript with the latest typed draft', () => {
    const { result, methods, currentText } = setup({ draft: 'old draft' });
    act(() => result.current.start());
    act(() => {
      result.current.onComposerEdit('edited draft with a link');
      methods.setValue('text', 'edited draft with a link');
    });
    act(() => mockOnTranscriptionComplete('The complete recorded sentence.'));
    expect(currentText()).toBe('edited draft with a link The complete recorded sentence.');
    expect(ask).not.toHaveBeenCalled();
  });

  it('does not auto-send a typed draft when recognition only returns whitespace', () => {
    const { result, currentText } = setup({ draft: 'unsent typed draft', autoSendText: 0 });
    act(() => result.current.start());
    act(() => mockOnTranscriptionComplete('   '));
    expect(currentText()).toBe('unsent typed draft');
    expect(ask).not.toHaveBeenCalled();
  });

  it('does not send an interim guess when the completed transcript is empty', async () => {
    const { result, rerender, currentText } = setup({ draft: 'typed draft' });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => mockSetTextCallback('an interim guess'));
    act(() => result.current.stopAndSend());
    act(() => mockOnTranscriptionComplete('   '));
    await settle(rerender);
    expect(currentText()).toBe('typed draft');
    expect(ask).not.toHaveBeenCalled();
  });

  it('owns the Shift+Alt+L shortcut through the dictation lifecycle', () => {
    const { result, rerender } = setup();

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyL', shiftKey: true, altKey: true }),
      );
    });
    expect(mockStart).toHaveBeenCalledTimes(1);

    mockIsListening = true;
    act(() => rerender());
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyL', shiftKey: true, altKey: true }),
      );
    });

    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(result.current.transcribing).toBe(true);
  });

  it('answers the shortcut only in the pane that holds focus', () => {
    setup({ index: 1 });
    const pressShortcut = () =>
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'KeyL', shiftKey: true, altKey: true }),
        );
      });
    const pane = (index: number) => {
      const section = document.createElement('section');
      section.dataset.chatPane = String(index);
      const input = document.createElement('input');
      section.appendChild(input);
      document.body.appendChild(section);
      return { section, input };
    };
    const first = pane(0);
    const second = pane(1);

    pressShortcut();
    first.input.focus();
    pressShortcut();
    expect(mockStart).not.toHaveBeenCalled();

    second.input.focus();
    pressShortcut();
    expect(mockStart).toHaveBeenCalledTimes(1);

    first.section.remove();
    second.section.remove();
  });

  it('refuses both direct and shortcut starts while the host disables speech', () => {
    const { result } = setup({ disabled: true });

    act(() => result.current.start());
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyL', shiftKey: true, altKey: true }),
      );
    });

    expect(result.current.startDisabled).toBe(true);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('blocks a captured external auto-send callback when the host becomes disabled', async () => {
    const { result, rerender, currentText, methods, setDisabled } = setup({
      autoSendText: 0,
      draft: 'hi',
    });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => result.current.stopToComposer());
    const complete = mockOnTranscriptionComplete;
    setDisabled(true);
    act(() => rerender());
    act(() => mockSetTextCallback('dictated words'));
    await settle(rerender);
    act(() => complete('dictated words'));
    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('hi dictated words');
    expect(methods.reset).not.toHaveBeenCalled();
    setDisabled(false);
    act(() => rerender());
    act(() => complete('dictated words'));
    expect(ask).not.toHaveBeenCalled();
  });

  it('stands an armed recording send down if the host disables speech before it settles', async () => {
    const { result, rerender, currentText, setDisabled } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => result.current.stopAndSend());
    setDisabled(true);
    act(() => rerender());
    act(() => mockSetTextCallback('keep these words'));
    await settle(rerender);
    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('keep these words');
    setDisabled(false);
    act(() => rerender());
    expect(ask).not.toHaveBeenCalled();
  });

  it('holds a transcript before invoking the during-run route', async () => {
    const duringRunSubmit = jest.fn();
    const { result, rerender, currentText, setDisabled } = setup({
      isSubmitting: true,
      duringRunSubmit,
    });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    act(() => result.current.stopAndSend());
    setDisabled(true);
    act(() => rerender());
    act(() => mockSetTextCallback('do not steer yet'));
    await settle(rerender);
    expect(duringRunSubmit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('do not steer yet');
  });

  it('refuses a stale recording-send action during the hold but leaves stop and cancel available', async () => {
    const { result, rerender, setDisabled } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());
    const stopAndSend = result.current.stopAndSend;
    setDisabled(true);
    act(() => rerender());
    act(() => stopAndSend());
    expect(mockStop).not.toHaveBeenCalled();
    expect(result.current.startDisabled).toBe(true);
    act(() => result.current.stopToComposer());
    expect(mockStop).toHaveBeenCalledTimes(1);
    await settle(rerender);
    expect(ask).not.toHaveBeenCalled();
    act(() => result.current.cancel());
    expect(mockAbort).toHaveBeenCalledTimes(1);
  });

  it('leaves a plain stop in the composer', async () => {
    const { result, rerender, currentText } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('just a draft'));
    act(() => result.current.stopToComposer());
    await settle(rerender);

    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('just a draft');
  });

  it('still honours Auto Send Text on a plain stop', async () => {
    const { result, rerender } = setup({ autoSendText: 0 });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => result.current.stopToComposer());
    await settle(rerender);
    act(() => mockOnTranscriptionComplete('send this for me'));

    expect(ask).toHaveBeenCalledWith({ text: 'send this for me' });
  });

  it('spends a take once when the setting and the send button both reach it', async () => {
    const { result, rerender } = setup({ autoSendText: 0 });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('only once'));
    act(() => result.current.stopAndSend());
    await settle(rerender);
    act(() => mockOnTranscriptionComplete('only once'));

    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('retains an accepted transcript until its deferred reset is confirmed', async () => {
    const { result, rerender, currentText, methods } = setup({ deferComposerReset: true });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('answer after confirmation'));
    act(() => result.current.stopAndSend());
    await settle(rerender);

    expect(ask).toHaveBeenCalledWith({ text: 'answer after confirmation' });
    expect(currentText()).toBe('answer after confirmation');
    expect(methods.reset).not.toHaveBeenCalled();

    act(() => mockOnTranscriptionComplete('answer after confirmation'));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  /* The bar disables stop and send once a take is being transcribed, and the
     hook refuses them too: a second stop would rewrite how a take that was
     already committed gets spent. */
  it('ignores a stop that arrives after the take has ended', async () => {
    const { result, rerender, currentText } = setup();
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('already committed'));
    act(() => result.current.stopToComposer());
    mockIsListening = false;
    act(() => rerender());

    mockStop.mockClear();
    act(() => result.current.stopAndSend());
    await settle(rerender);

    expect(mockStop).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('already committed');
  });

  it('keeps the draft when a cancelled external transcription lands anyway', async () => {
    const { result, rerender, currentText } = setup({ draft: 'my unsent draft' });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => result.current.cancel());
    expect(currentText()).toBe('my unsent draft');

    /* The mutation was already in flight, so aborting the recorder cannot stop
       its success callback from arriving. */
    act(() => mockOnTranscriptionComplete('words nobody asked for'));

    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('my unsent draft');
  });

  it('exits a cancelled external transcription while its request is still loading', () => {
    const { result, rerender, currentText } = setup({ draft: 'my unsent draft' });
    act(() => result.current.start());
    mockIsListening = false;
    mockIsLoading = true;
    act(() => rerender());

    expect(result.current.transcribing).toBe(true);
    act(() => result.current.cancel());

    expect(result.current.transcribing).toBe(false);
    expect(result.current.startDisabled).toBe(true);
    expect(currentText()).toBe('my unsent draft');

    mockStart.mockClear();
    act(() => result.current.start());
    expect(mockStart).not.toHaveBeenCalled();

    act(() => mockOnTranscriptionComplete('discarded words'));
    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('my unsent draft');

    mockIsLoading = false;
    act(() => rerender());
    expect(result.current.startDisabled).toBe(false);
    act(() => result.current.start());
    act(() => mockOnTranscriptionComplete('new words'));

    expect(currentText()).toBe('my unsent draft new words');
  });

  /* A run in flight has nothing to send into, so the take is refused outright.
     `ChatForm` reports a paused `ask_user_question` as NOT submitting for
     exactly this reason: the run is still open, but the composer has become the
     answer box and speech has to reach it the way typing does. */
  it('refuses a take while a turn is in flight', async () => {
    const { result, rerender, currentText } = setup({ draft: '', isSubmitting: true });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('answer the question'));
    act(() => result.current.stopAndSend());
    await settle(rerender);

    expect(ask).not.toHaveBeenCalled();
    expect(currentText()).toBe('answer the question');
  });

  it('sends the take when the composer is free to submit', async () => {
    const { result, rerender } = setup({ draft: '', isSubmitting: false });
    act(() => result.current.start());
    mockIsListening = true;
    act(() => rerender());

    act(() => mockSetTextCallback('answer the question'));
    act(() => result.current.stopAndSend());
    await settle(rerender);

    expect(ask).toHaveBeenCalledWith({ text: 'answer the question' });
  });

  /* Send and steer both refuse to submit while an attachment is still
     uploading, and a dictated turn must not be the one path that lets a
     half-uploaded file ride along. */
  describe('an attachment still uploading', () => {
    it('refuses the dictated turn and says why', async () => {
      const { result, rerender, currentText } = setup({ filesLoading: true });
      act(() => result.current.start());
      mockIsListening = true;
      act(() => rerender());

      act(() => mockSetTextCallback('describe this file'));
      act(() => result.current.stopAndSend());
      await settle(rerender);

      expect(ask).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_speech_while_uploading',
        status: 'error',
      });
      /* Refused, not discarded: the words are still there to send by hand. */
      expect(currentText()).toBe('describe this file');
    });

    it('sends once the upload finishes', async () => {
      const { result, rerender, setFilesLoading } = setup({ filesLoading: true });
      act(() => result.current.start());
      mockIsListening = true;
      act(() => rerender());

      act(() => mockSetTextCallback('describe this file'));
      act(() => result.current.stopAndSend());
      await settle(rerender);
      expect(ask).not.toHaveBeenCalled();

      setFilesLoading(false);
      act(() => rerender());

      act(() => result.current.start());
      mockIsListening = true;
      act(() => rerender());
      act(() => mockSetTextCallback('now send it'));
      act(() => result.current.stopAndSend());
      await settle(rerender);

      expect(ask).toHaveBeenCalledWith({ text: 'describe this file now send it' });
    });
  });

  /* The armed send reads whatever the transcript left in the composer. A take
     that produced nothing leaves the draft that was there BEFORE recording, and
     sending that is the user's own unfinished words going out as if dictated. */
  describe('a take that produced nothing', () => {
    it('stands the armed send down when the transcription fails', async () => {
      const { result, rerender, currentText } = setup({ draft: 'half a thought' });
      act(() => result.current.start());
      mockIsListening = true;
      mockIsLoading = true;
      act(() => rerender());

      act(() => result.current.stopAndSend());
      /* The request fails: the engine toasts, clears its loading flag, and
         never reports a transcript. */
      mockIsLoading = false;
      await settle(rerender);

      expect(ask).not.toHaveBeenCalled();
      expect(currentText()).toBe('half a thought');
    });

    it('stands it down for a take too short to reach the engine', async () => {
      const { result, rerender, currentText } = setup({ draft: 'half a thought' });
      act(() => result.current.start());
      mockIsListening = true;
      act(() => rerender());

      act(() => result.current.stopAndSend());
      await settle(rerender);

      expect(ask).not.toHaveBeenCalled();
      expect(currentText()).toBe('half a thought');
    });

    /* The gate is per take, not for good. */
    it('sends the next take that does produce words', async () => {
      const { result, rerender } = setup({ draft: 'half a thought' });
      act(() => result.current.start());
      mockIsListening = true;
      act(() => rerender());
      act(() => result.current.stopAndSend());
      await settle(rerender);
      expect(ask).not.toHaveBeenCalled();

      act(() => result.current.start());
      mockIsListening = true;
      act(() => rerender());
      act(() => mockSetTextCallback('this time it heard me'));
      act(() => result.current.stopAndSend());
      await settle(rerender);

      expect(ask).toHaveBeenCalledWith({ text: 'half a thought this time it heard me' });
    });
  });
});
