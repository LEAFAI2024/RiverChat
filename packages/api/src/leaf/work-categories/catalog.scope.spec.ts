import { getWorkCategorySourceScope } from './catalog';

describe('PMS work category source scope', () => {
  test('identifies only source Group 0 as shared', () => {
    expect(getWorkCategorySourceScope('0')).toBe('shared');
    expect(getWorkCategorySourceScope('764')).toBe('group');
  });
});
