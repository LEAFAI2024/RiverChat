import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@librechat/client';
import InteractionPanel from './InteractionPanel';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

describe('InteractionPanel', () => {
  test('Escape closes only the child select and preserves the editor draft', () => {
    const onClose = jest.fn();
    render(
      <InteractionPanel title="Edit work order" target="Work Order #1194" onClose={onClose} dirty>
        <input aria-label="Title" defaultValue="Unsaved repair details" />
        <Select defaultOpen defaultValue="high">
          <SelectTrigger aria-label="Priority">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="high">{'High'}</SelectItem>
            <SelectItem value="normal">{'Normal'}</SelectItem>
          </SelectContent>
        </Select>
      </InteractionPanel>,
    );
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Edit work order' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Unsaved repair details');
    expect(onClose).not.toHaveBeenCalled();
  });
  test('layers a portaled select above the panel and releases dates and composer after choosing', async () => {
    const onStatusChange = jest.fn();
    const onDateChange = jest.fn();
    const onClose = jest.fn();
    render(
      <>
        <input aria-label="Chat composer" />
        <InteractionPanel title="Edit work order" target="Work Order #1194" onClose={onClose}>
          <Select defaultOpen defaultValue="pending" onValueChange={onStatusChange}>
            <SelectTrigger aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="pending">{'Pending'}</SelectItem>
              <SelectItem value="inprogress">{'In progress'}</SelectItem>
            </SelectContent>
          </Select>
          <input aria-label="Start date" type="date" onChange={onDateChange} />
        </InteractionPanel>
      </>,
    );
    const panel = screen.getByRole('dialog', { hidden: true });
    const list = screen.getByRole('listbox');
    expect(Number(list.style.zIndex)).toBeGreaterThan(Number(panel.style.zIndex));
    expect(list).toHaveClass('pointer-events-auto');
    expect(panel).not.toHaveClass('z-[1000]');
    fireEvent.click(screen.getByRole('option', { name: 'In progress' }));
    expect(onStatusChange).toHaveBeenCalledWith('inprogress');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.body.style.pointerEvents).not.toBe('none');
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-10-26' } });
    expect(onDateChange).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Start date')).toHaveValue('2026-10-26');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Chat composer' }),
      'Continue chatting',
    );
    expect(screen.getByRole('textbox', { name: 'Chat composer' })).toHaveValue('Continue chatting');
    expect(onClose).not.toHaveBeenCalled();
  });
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
    const targetId = panel.getAttribute('aria-describedby');
    expect(targetId).not.toBeNull();
    expect(document.getElementById(targetId!)).toHaveTextContent('Task #2124');
    expect(panel).toHaveAttribute('data-chat-interaction-panel', 'true');
    expect(panel).toHaveClass('text-text-primary');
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

  test('keeps concurrent panel labels, keyboard close and dirty confirmation independent', async () => {
    const closeWork = jest.fn();
    const closeWhatsApp = jest.fn();
    render(
      <>
        <input aria-label="Chat composer" />
        <InteractionPanel title="Edit task" target="Task #2124" onClose={closeWork} dirty>
          <input aria-label="Task draft" defaultValue="Unsaved task" />
        </InteractionPanel>
        <InteractionPanel title="Review WhatsApp draft" target="Recipient" onClose={closeWhatsApp}>
          <input aria-label="WhatsApp draft" defaultValue="Message draft" />
        </InteractionPanel>
      </>,
    );
    const work = screen.getByRole('dialog', { name: 'Edit task' });
    const whatsapp = screen.getByRole('dialog', { name: 'Review WhatsApp draft' });
    expect(work.getAttribute('aria-labelledby')).not.toBe(whatsapp.getAttribute('aria-labelledby'));
    expect(work.getAttribute('aria-describedby')).not.toBe(
      whatsapp.getAttribute('aria-describedby'),
    );
    expect(document.getElementById(work.getAttribute('aria-describedby')!)).toHaveTextContent(
      'Task #2124',
    );
    expect(document.getElementById(whatsapp.getAttribute('aria-describedby')!)).toHaveTextContent(
      'Recipient',
    );

    within(whatsapp).getByRole('button', { name: 'com_ui_close' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(closeWhatsApp).toHaveBeenCalledTimes(1);
    expect(closeWork).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Task draft' })).toHaveValue('Unsaved task');

    within(work).getByRole('button', { name: 'com_ui_close' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(within(work).getByRole('alert')).toBeInTheDocument();
    expect(within(whatsapp).queryByRole('alert')).not.toBeInTheDocument();
    expect(closeWork).not.toHaveBeenCalled();
    await userEvent.click(
      within(work).getByRole('button', { name: 'com_ui_leaf_work_editor_continue' }),
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Chat composer' }), 'Next draft');
    expect(screen.getByRole('textbox', { name: 'Chat composer' })).toHaveValue('Next draft');
    expect(screen.getByRole('textbox', { name: 'Task draft' })).toHaveValue('Unsaved task');
  });
});
