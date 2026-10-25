import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Text from './Text';

jest.mock('~/hooks/useLocalize', () => () => (key: string) => {
  if (key === 'com_ui_whatsapp_read_more') return 'Read more';
  if (key === 'com_ui_show_less') return 'Show less';
  return key;
});

afterEach(cleanup);

test('notifies the reader before expansion changes the displayed text, but not on collapse', () => {
  const text = 'x'.repeat(700);
  const onExpand = jest.fn(() => {
    expect(screen.getByRole('button', { name: 'Read more' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(document.querySelector('p')?.textContent).toBe(text.slice(0, 600) + '…');
  });
  render(<Text text={text} collapse onExpand={onExpand} />);
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(onExpand).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  expect(onExpand).toHaveBeenCalledTimes(1);
});

test('shows one compact source URL card without fetching a title, thumbnail or remote embed', () => {
  const { container } = render(
    <Text text="https://www.facebook.com/share/v/17ka2SPTDz/ https://example.com/second" preview />,
  );
  expect(screen.getByText('www.facebook.com')).toBeInTheDocument();
  expect(screen.getByText('/share/v/17ka2SPTDz/')).toBeInTheDocument();
  expect(screen.getAllByRole('link')).toHaveLength(3);
  expect(
    screen.getByRole('link', { name: 'www.facebook.com /share/v/17ka2SPTDz/' }),
  ).toHaveAttribute('href', 'https://www.facebook.com/share/v/17ka2SPTDz/');
  expect(container.querySelector('img, iframe, video, audio, [src]')).toBeNull();
  expect(container.textContent).not.toContain('ASEAN Records');
});

test.each([
  'javascript:alert(1)',
  'https://user:secret@example.com/private',
  '[label](https://example.com/not-literal)',
])('does not create a preview for an unsafe or nonliteral URL %s', (text) => {
  const { container } = render(<Text text={text} preview />);
  expect(screen.queryByRole('link')).toBeNull();
  expect(container.textContent).toBe(text);
});

test('removes old preview on message change and preserves literal punctuation and query parameters', () => {
  const view = render(<Text text="See https://example.com/path?q=one%20two#result." preview />);
  expect(view.container.querySelector('p')?.textContent).toBe(
    'See https://example.com/path?q=one%20two#result.',
  );
  expect(screen.getByRole('link', { name: 'example.com /path' })).toHaveAttribute(
    'href',
    'https://example.com/path?q=one%20two#result',
  );
  view.rerender(<Text text="No links now" preview />);
  expect(screen.queryByRole('link')).toBeNull();
  expect(view.container.textContent).toBe('No links now');
});

function renderText(text: string) {
  const view = render(<Text text={text} />);
  const paragraph = view.container.querySelector('p');
  expect(paragraph).not.toBeNull();
  expect(paragraph?.textContent).toBe(text);
  return { ...view, paragraph: paragraph! };
}

test.each([
  '',
  '  original  spacing\n\n\tand trailing spaces  ',
  '原文與 emoji 👩🏽‍💻，不應改寫。',
  'line one\r\nline two\rline three',
  'Literal entities: &amp; &lt; &#60; &quot;',
])('preserves every original text character without normalization %#', (text) => {
  const { paragraph } = renderText(text);
  expect(paragraph).toHaveClass('whitespace-pre-wrap', '[overflow-wrap:anywhere]');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test.each([
  {
    text: 'Before http://example.com/path after',
    literal: 'http://example.com/path',
    href: 'http://example.com/path',
  },
  {
    text: 'Visit https://example.com/path.',
    literal: 'https://example.com/path',
    href: 'https://example.com/path',
  },
  {
    text: 'www.example.com/a?x=1&y=two#part',
    literal: 'www.example.com/a?x=1&y=two#part',
    href: 'http://www.example.com/a?x=1&y=two#part',
  },
  {
    text: '中文網址 https://example.com/資料?q=中文&x=1 結束',
    literal: 'https://example.com/資料?q=中文&x=1',
    href: 'https://example.com/資料?q=中文&x=1',
  },
  {
    text: 'See (https://example.com/wiki/Topic_(detail)).',
    literal: 'https://example.com/wiki/Topic_(detail)',
    href: 'https://example.com/wiki/Topic_(detail)',
  },
  {
    text: 'https://example.com/find?q=one%20two&filter=a%2Fb#result',
    literal: 'https://example.com/find?q=one%20two&filter=a%2Fb#result',
    href: 'https://example.com/find?q=one%20two&filter=a%2Fb#result',
  },
  {
    text: '<https://example.com/path>',
    literal: 'https://example.com/path',
    href: 'https://example.com/path',
  },
  {
    text: '**https://example.com/plain**',
    literal: 'https://example.com/plain',
    href: 'https://example.com/plain',
  },
])(
  'links a literal HTTP(S)/www URL without editing surrounding text %#',
  ({ text, literal, href }) => {
    renderText(text);
    const link = screen.getByRole('link', { name: literal });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link.textContent).toBe(literal);
  },
);

test('keeps repeated URL positions and punctuation in exact source order', () => {
  const text = 'https://example.com/a, https://example.com/b! Again https://example.com/a.';
  renderText(text);
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    'https://example.com/a',
    'https://example.com/b',
    'https://example.com/a',
  ]);
});

test.each([
  '<javascript:alert(1)>',
  '<data:text/html,unsafe>',
  '<file:///private/report.txt>',
  '<ftp://example.com/file>',
  '<mailto:operator@example.com>',
  'operator@example.com',
  'https://user:secret@example.com/path',
  'https://user@example.com/path',
  'https://%75ser:%73ecret@example.com/path',
  'http://example.com:99999/path',
  'https://999.999.999.999/path',
])('leaves unsafe or invalid URL input literal without an anchor or render failure %#', (text) => {
  renderText(text);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test('rejecting an invalid URL does not lose a later valid link or any source text', () => {
  renderText('http://example.com:99999/path then https://example.com/valid');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/valid');
});

test('renders HTML and image markup as literal text without creating remote media or active HTML', () => {
  const text =
    '<img src="https://example.com/tracker.png" onerror="alert(1)">\n' +
    '<script>alert(1)</script>\n' +
    '<iframe src="https://example.com/frame"></iframe>\n' +
    '![remote image](https://example.com/photo.jpg)\n\n' +
    'Plain image URL: https://example.com/photo.jpg';
  const { container } = renderText(text);
  expect(
    container.querySelector('img, script, iframe, video, audio, source, object, embed'),
  ).toBeNull();
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/photo.jpg');
  expect(container.querySelector('[src]')).toBeNull();
});

test('Markdown remains literal rather than headings, formatting, code, lists or labelled links', () => {
  const text =
    '# Heading\n**bold** _emphasis_ ~~strike~~\n> quote\n- list\n' +
    '`https://example.com/code`\n```\nhttps://example.com/fence\n```\n' +
    '[different label](https://example.com/labelled)\n' +
    '[reference][id]\n\n[id]: https://example.com/reference';
  const { paragraph } = renderText(text);
  expect(paragraph.childElementCount).toBe(0);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test('rerender replaces old links and text without retaining stale content', () => {
  const view = renderText('Old https://example.com/old');
  const text = '新原文 https://example.com/new?q=1&x=2';
  view.rerender(<Text text={text} />);
  expect(view.container.querySelector('p')?.textContent).toBe(text);
  expect(screen.queryByRole('link', { name: 'https://example.com/old' })).not.toBeInTheDocument();
  expect(view.container.querySelector('a[href="https://example.com/old"]')).toBeNull();
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/new?q=1&x=2');
});

test('collapses a long chat message, expands the exact original and can collapse again', () => {
  const text = 'Start ' + '長訊息🙂 '.repeat(160) + '\nhttps://example.com/ending';
  const { container } = render(<Text text={text} collapse preview />);
  const button = screen.getByRole('button', { name: 'Read more' });
  const paragraph = container.querySelector('p')!;
  expect(paragraph.textContent).not.toBe(text);
  expect(paragraph.textContent).toMatch(/…$/);
  expect(screen.queryByRole('link')).toBeNull();
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(button).toHaveAttribute('aria-controls', paragraph.id);
  button.focus();
  fireEvent.click(button);
  expect(paragraph.textContent).toBe(text);
  expect(button).toHaveFocus();
  expect(container.querySelector('p')).toBe(paragraph);
  expect(screen.getByRole('link', { name: 'https://example.com/ending' })).toHaveAttribute(
    'href',
    'https://example.com/ending',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  expect(paragraph.textContent).not.toContain('ending');
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(button).toHaveFocus();
});

test.each(['Short message', '字'.repeat(600), Array(8).fill('line').join('\n')])(
  'does not add an expansion control to a short message %#',
  (text) => {
    const { container } = render(<Text text={text} collapse />);
    expect(container.querySelector('p')?.textContent).toBe(text);
    expect(screen.queryByRole('button')).toBeNull();
  },
);

test('collapses a message with many short lines without losing blank lines on expansion', () => {
  const text = Array(15).fill('line\n').join('\n');
  const { container } = render(<Text text={text} collapse />);
  expect(container.querySelector('p')?.textContent?.split('\n')).toHaveLength(8);
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(container.querySelector('p')?.textContent).toBe(text);
});

test('does not turn a partially displayed URL into a different destination', () => {
  const text = 'x'.repeat(590) + ' https://example.com/path?important=1';
  const { container } = render(<Text text={text} collapse preview />);
  expect(container.querySelector('p')?.textContent).toBe(text.slice(0, 600) + '…');
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  expect(
    screen.getByRole('link', { name: 'https://example.com/path?important=1' }),
  ).toHaveAttribute('href', 'https://example.com/path?important=1');
});

test('message replacement resets expansion and another bubble keeps independent state', () => {
  const first = 'A'.repeat(700);
  const second = 'B'.repeat(700);
  const { rerender } = render(<Text text={first} collapse />);
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
  rerender(<Text text={second} collapse />);
  expect(screen.getByRole('button', { name: 'Read more' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  rerender(
    <>
      <Text text={second} collapse />
      <Text text={first} collapse />
    </>,
  );
  const buttons = screen.getAllByRole('button', { name: 'Read more' });
  fireEvent.click(buttons[0]);
  expect(buttons[1]).toHaveAttribute('aria-expanded', 'false');
});

test('does not split surrogate pairs and leaves non-chat full-text views uncollapsed', () => {
  const text = '🙂'.repeat(601);
  const view = render(<Text text={text} collapse />);
  expect(view.container.querySelector('p')?.textContent).toBe('🙂'.repeat(600) + '…');
  view.rerender(<Text text={text} />);
  expect(view.container.querySelector('p')?.textContent).toBe(text);
  expect(screen.queryByRole('button')).toBeNull();
});
