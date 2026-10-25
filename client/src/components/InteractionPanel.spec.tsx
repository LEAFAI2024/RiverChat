import { fireEvent, render, screen } from '@testing-library/react';
import InteractionPanel from './InteractionPanel';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

describe('InteractionPanel', () => {
  test('keeps the composer outside a responsive, non-modal editor surface', () => {
    render(
      <>
        <div data-chat-composer-band="0" data-testid="chat-composer" />
        <InteractionPanel title="Edit task" target="Task #2124" onClose={jest.fn()}>
          <input id="task-name" />
        </InteractionPanel>
      </>,
    );

    const panel = screen.getByRole('dialog', { name: 'Edit task' });
    expect(panel).toHaveAttribute('aria-modal', 'false');
    expect(panel).toHaveAttribute('aria-describedby', 'chat-interaction-panel-target');
    expect(panel).toHaveAttribute('data-chat-interaction-panel', 'true');
    expect(panel).toHaveClass('w-[min(42rem,calc(100vw-2rem))]');
    expect(screen.getByTestId('chat-composer')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  test('asks before discarding a dirty editor and keeps it open when cancelled', () => {
    const onClose = jest.fn();
    render(
      <InteractionPanel title="Edit task" target="Task #2124" onClose={onClose} dirty>
        <input aria-label="Task name" />
      </InteractionPanel>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_work_editor_unsaved_message');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_editor_continue' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_editor_discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('asks AI while preserving the unsaved editor draft', () => {
    const onAskAI = jest.fn();
    render(
      <InteractionPanel
        title="Edit task"
        target="Task #2124"
        onClose={jest.fn()}
        dirty
        onAskAI={onAskAI}
      >
        <input aria-label="Task name" defaultValue="Unsaved task name" />
      </InteractionPanel>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_ask_ai' }));
    expect(onAskAI).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox', { name: 'Task name' })).toHaveValue('Unsaved task name');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
