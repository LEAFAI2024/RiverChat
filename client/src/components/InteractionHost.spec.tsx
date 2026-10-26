import { fireEvent, render, screen, within } from '@testing-library/react';
import { WorkSelectionProvider, useWorkSelection } from './Chat/Selection/context';
import { InteractionHost } from './InteractionHost';
import InteractionPanel from './InteractionPanel';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

test('switching work and message editors preserves drafts and files without closing or submitting', () => {
  const closeWork = jest.fn();
  const closeMessage = jest.fn();
  const save = jest.fn();
  const approve = jest.fn();
  const send = jest.fn();
  render(
    <InteractionHost>
      <input aria-label="Chat composer" />
      <InteractionPanel
        title="Edit work"
        target="WO #1201"
        surfaceKey="work"
        onClose={closeWork}
        dirty
      >
        <input aria-label="Work draft" defaultValue="Unsaved repair" />
        <input aria-label="Work evidence" type="file" />
        <button type="button" onClick={save}>
          {'Save work'}
        </button>
      </InteractionPanel>
      <InteractionPanel
        title="Message draft"
        target="WhatsApp draft"
        surfaceKey="message"
        onClose={closeMessage}
        dirty
      >
        <textarea aria-label="Message draft" defaultValue="Unsaved message" />
        <button type="button" onClick={approve}>
          {'Approve message'}
        </button>
        <button type="button" onClick={send}>
          {'Send message'}
        </button>
      </InteractionPanel>
    </InteractionHost>,
  );
  expect(screen.queryByRole('dialog', { name: 'Edit work' })).not.toBeInTheDocument();
  const messagePanel = screen.getByRole('dialog', { name: 'Message draft' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Message draft' }), {
    target: { value: 'Edited message' },
  });
  fireEvent.click(within(messagePanel).getByRole('button', { name: /WO #1201/ }));
  const workPanel = screen.getByRole('dialog', { name: 'Edit work' });
  expect(screen.getByLabelText('Work draft')).toHaveValue('Unsaved repair');
  const file = new File(['synthetic evidence'], 'evidence.txt', { type: 'text/plain' });
  fireEvent.change(screen.getByLabelText('Work evidence'), { target: { files: [file] } });
  fireEvent.change(screen.getByLabelText('Work draft'), { target: { value: 'Edited repair' } });
  fireEvent.change(screen.getByLabelText('Chat composer'), {
    target: { value: 'Continue chatting' },
  });
  fireEvent.click(within(workPanel).getByRole('button', { name: /WhatsApp draft/ }));
  expect(screen.getByRole('textbox', { name: 'Message draft' })).toHaveValue('Edited message');
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Message draft' })).getByRole('button', {
      name: /WO #1201/,
    }),
  );
  expect(screen.getByLabelText('Work draft')).toHaveValue('Edited repair');
  expect((screen.getByLabelText('Work evidence') as HTMLInputElement).files?.[0]).toBe(file);
  expect(screen.getByLabelText('Chat composer')).toHaveValue('Continue chatting');
  expect(closeWork).not.toHaveBeenCalled();
  expect(closeMessage).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(approve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('background registration and metadata changes do not replace the active work editor', () => {
  const view = (dirty: boolean) => (
    <InteractionHost>
      <InteractionPanel title="Work" target="WO #1201" surfaceKey="work" onClose={jest.fn()}>
        <input aria-label="Work draft" defaultValue="Keep this" />
      </InteractionPanel>
      <InteractionPanel
        title="Message"
        target="WhatsApp draft"
        surfaceKey="message"
        activateOnMount={false}
        dirty={dirty}
        onClose={jest.fn()}
      >
        <textarea aria-label="Message draft" defaultValue="Background" />
      </InteractionPanel>
    </InteractionHost>
  );
  const rendered = render(view(false));
  expect(screen.getByRole('dialog', { name: 'Work' })).toBeInTheDocument();
  rendered.rerender(view(true));
  expect(screen.getByRole('dialog', { name: 'Work' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: 'Message' })).not.toBeInTheDocument();
});

test('closing one editor restores the other and removes its navigation entry', () => {
  const view = (messageOpen: boolean) => (
    <InteractionHost>
      <InteractionPanel title="Work" target="WO #1201" surfaceKey="work" onClose={jest.fn()}>
        <input aria-label="Work draft" defaultValue="Keep repair" />
      </InteractionPanel>
      {messageOpen && (
        <InteractionPanel
          title="Message"
          target="WhatsApp draft"
          surfaceKey="message"
          onClose={jest.fn()}
        >
          <textarea aria-label="Message draft" />
        </InteractionPanel>
      )}
    </InteractionHost>
  );
  const rendered = render(view(true));
  expect(screen.getByRole('dialog', { name: 'Message' })).toBeInTheDocument();
  rendered.rerender(view(false));
  expect(screen.getByRole('dialog', { name: 'Work' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Work draft')).toHaveValue('Keep repair');
});

test('a conversation host remount removes previous editor state and drafts', () => {
  const view = (conversation: string) => (
    <InteractionHost key={conversation}>
      <InteractionPanel title="Work" target="WO #1201" surfaceKey="work" onClose={jest.fn()}>
        <input aria-label="Work draft" defaultValue={conversation} />
      </InteractionPanel>
    </InteractionHost>
  );
  const rendered = render(view('first'));
  fireEvent.change(screen.getByLabelText('Work draft'), { target: { value: 'Unsaved first' } });
  rendered.rerender(view('second'));
  expect(screen.getByLabelText('Work draft')).toHaveValue('second');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

function WorkLink() {
  const selection = useWorkSelection();
  return (
    <button
      onClick={() =>
        selection?.openForEditing({
          kind: 'work_order',
          groupId: '764',
          id: 1201,
          sourceId: 'system:work_order:1201',
          label: 'WO #1201',
        })
      }
    >
      {'Reopen same work from chat'}
    </button>
  );
}

test('a repeated chat reference activates the preserved work tab instead of replacing its draft', () => {
  render(
    <InteractionHost>
      <WorkSelectionProvider>
        <WorkLink />
        <InteractionPanel
          title="Work"
          target="WO #1201"
          surfaceKey="work"
          onClose={jest.fn()}
          dirty
        >
          <input aria-label="Work draft" defaultValue="Original" />
        </InteractionPanel>
        <InteractionPanel
          title="Message"
          target="WhatsApp draft"
          surfaceKey="message"
          onClose={jest.fn()}
        >
          <textarea aria-label="Message draft" />
        </InteractionPanel>
      </WorkSelectionProvider>
    </InteractionHost>,
  );
  fireEvent.click(screen.getByText('Reopen same work from chat'));
  fireEvent.change(screen.getByLabelText('Work draft'), { target: { value: 'Keep edits' } });
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Work' })).getByRole('button', {
      name: /WhatsApp draft/,
    }),
  );
  fireEvent.click(screen.getByText('Reopen same work from chat'));
  expect(screen.getByRole('dialog', { name: 'Work' })).toBeInTheDocument();
  expect(screen.getByLabelText('Work draft')).toHaveValue('Keep edits');
});
