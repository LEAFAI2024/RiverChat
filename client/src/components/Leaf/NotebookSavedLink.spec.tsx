import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotebookSavedLink from './NotebookSavedLink';
jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);
const id = 'note/2026?draft';
const noteUrl = `/notebook?note=${encodeURIComponent(id)}`;
function show(output: string) {
  render(
    <MemoryRouter>
      <NotebookSavedLink output={output} />
    </MemoryRouter>,
  );
}
it('opens the exact saved note returned by the tool', () => {
  show(
    JSON.stringify({
      success: true,
      note: { id, title: 'Actual note' },
      url: noteUrl,
    }),
  );
  expect(screen.getByRole('link')).toHaveAttribute('href', noteUrl);
});

it('wraps an unbroken saved-note title within the assistant response', () => {
  const title = 'note'.repeat(80);
  show(
    JSON.stringify({
      success: true,
      note: { id, title },
      url: noteUrl,
    }),
  );

  expect(screen.getByRole('link')).toHaveClass('max-w-full', 'break-words');
});
it.each([
  'invalid JSON',
  JSON.stringify({ success: false, error: 'NOTE_WRITE_FAILED' }),
  JSON.stringify({ success: true, note: { id, title: 'Actual note' }, url: 'https://example.com' }),
  JSON.stringify({
    success: true,
    note: { id, title: 'Actual note' },
    url: '/notebook?note=other',
  }),
  JSON.stringify({
    success: true,
    note: { id: 'not-an-id', title: 'Actual note' },
    url: '/notebook',
  }),
])('does not invent a link for invalid or failed result %s', (output) => {
  show(output);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toBeInTheDocument();
});
