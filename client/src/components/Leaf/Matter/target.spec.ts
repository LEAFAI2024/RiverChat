import { captureMatterTarget } from './target';

it('uses a personal choice only for the same account and live session generation', () => {
  const selected = { accountId: 'a', generation: 2, target: 'personal' as const };
  expect(captureMatterTarget(selected, 'a', 2)).toBe('personal');
  expect(captureMatterTarget(selected, 'b', 2)).toBe('project');
  expect(captureMatterTarget(selected, 'a', 3)).toBe('project');
});
