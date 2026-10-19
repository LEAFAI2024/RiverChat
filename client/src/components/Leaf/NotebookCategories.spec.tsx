import userEvent from '@testing-library/user-event';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ComponentProps } from 'react';
import NotebookCategories, { categoryTree } from './NotebookCategories';

jest.mock('@librechat/client', () => ({
  Button: ({
    variant: _variant,
    size: _size,
    type = 'button',
    ...props
  }: ComponentProps<'button'> & { variant?: string; size?: string }) => (
    <button type={type} {...props} />
  ),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

it('merges shared ancestors without losing distinct child paths', () => {
  const tree = categoryTree([
    ['LEAF AI', 'Projects', 'Notebook'],
    ['LEAF AI', 'Projects', 'To-Do'],
    ['LEAF AI', 'Finance'],
    ['Personal'],
    ['LEAF AI', 'Projects', 'Notebook'],
  ]);
  expect(tree.map((node) => node.name)).toEqual(['LEAF AI', 'Personal']);
  const projects = tree[0].children.get('Projects');
  expect(projects?.path).toEqual(['LEAF AI', 'Projects']);
  expect([...projects!.children.keys()]).toEqual(['Notebook', 'To-Do']);
});

it('keeps category names as text and selects the complete path', () => {
  const select = jest.fn();
  render(
    <NotebookCategories
      paths={[['<img src=x>', 'Notebook']]}
      selected={undefined}
      disabled={false}
      onSelect={select}
    />,
  );
  expect(screen.getByRole('button', { name: '<img src=x> / Notebook' })).toBeInTheDocument();
  expect(document.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '<img src=x> / Notebook' }));
  expect(select).toHaveBeenCalledWith(['<img src=x>', 'Notebook']);
});

it('distinguishes All from Unfiled and blocks draft-discarding navigation', () => {
  const select = jest.fn();
  const { rerender } = render(
    <NotebookCategories paths={[]} selected={[]} disabled={false} onSelect={select} />,
  );
  expect(screen.getByRole('button', { name: 'com_ui_notebook_unfiled' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_all' }));
  expect(select).toHaveBeenCalledWith(undefined);
  rerender(<NotebookCategories paths={[]} selected={[]} disabled onSelect={select} />);
  expect(screen.getByRole('button', { name: 'com_ui_notebook_all' })).toBeDisabled();
});

it('keeps category expansion and selection as separate keyboard controls', async () => {
  const user = userEvent.setup();
  const select = jest.fn();
  render(
    <NotebookCategories
      paths={[['LEAF AI', 'Projects', 'Notebook']]}
      selected={undefined}
      disabled={false}
      onSelect={select}
    />,
  );

  const expand = screen.getByRole('button', { name: 'com_ui_collapse LEAF AI' });
  const selectParent = screen.getByRole('button', { name: 'LEAF AI' });
  expect(expand).toHaveAttribute('aria-expanded', 'true');
  expect(expand).toHaveAttribute('aria-controls');
  expect(expand.contains(selectParent)).toBe(false);

  expand.focus();
  await user.keyboard('{Enter}');
  expect(expand).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'LEAF AI / Projects' })).not.toBeInTheDocument();

  await user.tab();
  expect(selectParent).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(select).toHaveBeenCalledWith(['LEAF AI']);
});
