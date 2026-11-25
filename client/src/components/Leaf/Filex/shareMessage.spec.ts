import { parseFilexOpenUrl } from 'librechat-data-provider';
import { createFilexShareMessage } from './shareMessage';

it('includes an authenticated FileX link for each selected original', () => {
  const message = createFilexShareMessage(
    [
      {
        userId: 'user-1',
        projectId: '764',
        resourceId: 'hillcrest:3',
        path: 'Annual Reports/2026 [draft].xlsx',
        name: '2026 [draft].xlsx',
      },
    ],
    'Hillcrest',
  );

  expect(message).toContain(
    '[2026 \\[draft\\].xlsx](</files/open?projectId=764&resourceId=hillcrest%3A3&path=Annual+Reports%2F2026+%5Bdraft%5D.xlsx&fileName=2026+%5Bdraft%5D.xlsx>)',
  );
  const markdownLink = message.match(/\[.*?\]\(<([^>]+)>\)/)?.[1];
  expect(markdownLink).toBeDefined();
  expect(parseFilexOpenUrl(markdownLink!)).toMatchObject({
    projectId: '764',
    resourceId: 'hillcrest:3',
    path: 'Annual Reports/2026 [draft].xlsx',
    fileName: '2026 [draft].xlsx',
    directory: false,
  });
  expect(message).toContain('These are references to the originals; do not expect uploaded copies.');
});

it('fails closed when there are no selected files', () => {
  expect(() => createFilexShareMessage([], 'Hillcrest')).toThrow('FILEX_SHARE_REQUIRES_FILE');
});
