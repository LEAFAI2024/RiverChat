import { fireEvent, render, screen } from '@testing-library/react';
import type { WorkReference } from './work';
import { WorkSelectionProvider, useWorkSelection } from './context';

const first: WorkReference = {
  kind: 'work_order',
  groupId: '764',
  id: 1201,
  sourceId: 'capture-original',
  label: 'Original occurrence',
};

function EditorProbe() {
  const selection = useWorkSelection();
  if (!selection) return null;
  return (
    <>
      <button onClick={() => selection.openForEditing(first)}>{'Open first'}</button>
      <button onClick={() => selection.setEditorDirty(true)}>{'Mark unsaved'}</button>
      <button
        onClick={() =>
          selection.openForEditing({
            ...first,
            sourceId: 'system:new',
            scope: 'authorized_group_system_captures',
            label: 'Second occurrence',
          })
        }
      >
        {'Open same order below'}
      </button>
      <button onClick={() => selection.openForEditing({ ...first, kind: 'task' })}>
        {'Open task with same number'}
      </button>
      <button onClick={() => selection.openForEditing({ ...first, groupId: '765' })}>
        {'Open other group'}
      </button>
      <output data-testid="editor-identity">
        {JSON.stringify(selection.activeEditorReference)}
      </output>
      <output data-testid="editor-unsaved">{String(selection.editorDirty)}</output>
      <output data-testid="editor-blocked">{String(selection.editorChangeBlocked)}</output>
    </>
  );
}

test('another occurrence of the same work order preserves the active source and dirty editor', () => {
  render(
    <WorkSelectionProvider>
      <EditorProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('Open first'));
  fireEvent.click(screen.getByText('Mark unsaved'));
  fireEvent.click(screen.getByText('Open same order below'));
  expect(screen.getByTestId('editor-identity')).toHaveTextContent(JSON.stringify(first));
  expect(screen.getByTestId('editor-unsaved')).toHaveTextContent('true');
  expect(screen.getByTestId('editor-blocked')).toHaveTextContent('false');
  fireEvent.click(screen.getByText('Open task with same number'));
  expect(screen.getByTestId('editor-blocked')).toHaveTextContent('true');
  fireEvent.click(screen.getByText('Open other group'));
  expect(screen.getByTestId('editor-identity')).toHaveTextContent(JSON.stringify(first));
});
