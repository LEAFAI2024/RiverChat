import { shouldRenderUserMarkdown } from './shouldRenderUserMarkdown';

it('honors the user Markdown preference for ordinary messages', () => {
  expect(shouldRenderUserMarkdown('**plain message**', false)).toBe(false);
  expect(shouldRenderUserMarkdown('**plain message**', true)).toBe(true);
});

it('keeps an authenticated FileX share reference clickable when user Markdown is disabled', () => {
  const sharePrompt =
    'The user shared a file from FileX.\nProject: Hillcrest (project ID 764).\n' +
    '- [report.xlsx](</files/open?projectId=764&resourceId=r1&path=report.xlsx&fileName=report.xlsx>)';

  expect(shouldRenderUserMarkdown(sharePrompt, false)).toBe(true);
  expect(
    shouldRenderUserMarkdown(
      '- [report\\]final.xlsx](</files/open?projectId=764&resourceId=r1&path=report.xlsx&fileName=report.xlsx>)',
      false,
    ),
  ).toBe(true);
});

it('does not enable Markdown for arbitrary or malformed FileX links', () => {
  expect(shouldRenderUserMarkdown('[link](https://example.com)', false)).toBe(false);
  expect(shouldRenderUserMarkdown('[link](</files/open?projectId=>)', false)).toBe(false);
});
