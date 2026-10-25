import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Text from './Text';

jest.mock(
  '~/hooks/useLocalize',
  () => () => (key: string) => (key === 'com_ui_show_less' ? 'Show less' : 'Read more'),
);
afterEach(cleanup);

test('renders captured Markdown headings, strong, emphasis, strike, lists, quotes and code', () => {
  const text =
    '# Report\n\n**Important** _detail_ ~~old~~\n\n- First\n- Second\n\n> Quoted\n\n`inline`\n\n```json\n{"saved":true}\n```';
  const { container } = render(<Text text={text} markdown />);
  expect(screen.getByRole('heading', { name: 'Report' })).toBeInTheDocument();
  expect(screen.getByText('Important').tagName).toBe('STRONG');
  expect(screen.getByText('detail').tagName).toBe('EM');
  expect(screen.getByText('old').tagName).toBe('DEL');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(container.querySelector('blockquote')).toHaveTextContent('Quoted');
  expect(container.querySelector('pre code')).toHaveTextContent('{"saved":true}');
  expect(container.querySelector('button')).toBeNull();
});

test('renders a real GFM table using the shared scrollable table primitives', () => {
  render(
    <Text
      markdown
      text={'| Field | Value |\n| --- | --- |\n| Status | **Ready** |\n| ID | `764` |'}
    />,
  );
  const table = screen.getByRole('table');
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['Field', 'Value']);
  expect(within(table).getAllByRole('row')).toHaveLength(3);
  expect(within(table).getByText('Ready').tagName).toBe('STRONG');
  expect(table.parentElement).toHaveClass('overflow-auto');
});

test.each([
  '**' + '字'.repeat(700) + '**',
  '```text\n' + '字'.repeat(700) + '\n```',
  '| Field | Value |\n| --- | --- |\n| Text | **' + '字'.repeat(700) + '** |',
])('a long formatted source remains formatted across preview and full expansion %#', (text) => {
  const onExpand = jest.fn();
  const view = render(<Text text={text} markdown collapse onExpand={onExpand} />);
  const preview = view.container.querySelector('[data-whatsapp-text]');
  expect(preview).not.toHaveTextContent('**');
  expect(preview).not.toHaveTextContent('```');
  expect(preview?.textContent).not.toContain('字'.repeat(700));
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(onExpand).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector('[data-whatsapp-text]')?.textContent).toContain(
    '字'.repeat(700),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  expect(onExpand).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector('[data-whatsapp-text]')?.textContent).not.toContain(
    '字'.repeat(700),
  );
});

test('keeps raw HTML, remote image markup and disguised or unsafe links noninteractive', () => {
  const text =
    '**Bold**\n\n<img src="https://example.test/tracker" onerror="alert(1)">\n\n<script>alert(1)</script>\n\n![image](https://example.test/pixel)\n\n[label](https://example.test/hidden) <javascript:alert(1)> https://user:secret@example.test/private';
  const { container } = render(<Text text={text} markdown preview />);
  expect(container.querySelector('img,script,iframe,video,audio,object,embed,[src]')).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(container.textContent).toContain('![image](https://example.test/pixel)');
  expect(container.textContent).toContain('[label](https://example.test/hidden)');
});

test('literal safe URLs in formatted text keep their original destination without fetching media', () => {
  const { container } = render(
    <Text markdown text={'**See https://example.test/report?q=1&x=2**'} />,
  );
  const link = screen.getByRole('link');
  expect(link).toHaveAttribute('href', 'https://example.test/report?q=1&x=2');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(container.querySelector('strong')).toContainElement(link);
});

test('a URL cut by the preview never becomes a shortened clickable destination', () => {
  const text = '**Start** ' + 'x'.repeat(580) + ' https://example.test/long-destination';
  render(<Text markdown collapse text={text} />);
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.test/long-destination');
});

test('generated GFM footnote controls without source positions never crash or gain link authority', () => {
  const { container } = render(<Text markdown text={'**Bold** text[^1]\n\n[^1]: Captured note'} />);
  expect(container).toHaveTextContent('Captured note');
  expect(screen.queryByRole('link')).toBeNull();
});

test('a fenced-code preview accounts for the opening fence before clipping its value', () => {
  const text = '```text\n' + '字'.repeat(700) + '\n```';
  const { container } = render(<Text markdown collapse text={text} />);
  expect(container.querySelector('pre code')?.textContent).toBe('字'.repeat(592) + '\n');
});

test('a normalized entity leaf is kept behind Read more instead of guessing source offsets', () => {
  const text = '**Heading**\n\n' + '&amp;'.repeat(200);
  const { container } = render(<Text markdown collapse text={text} />);
  expect(container.querySelector('[data-whatsapp-text]')).toHaveTextContent('Heading');
  expect(container.querySelector('[data-whatsapp-text]')?.textContent).not.toContain(
    '&'.repeat(200),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(container.querySelector('[data-whatsapp-text]')?.textContent).toContain('&'.repeat(200));
});
