describe('conversation landing preference', () => {
  beforeEach(() => localStorage.removeItem('autoScroll'));
  afterEach(() => localStorage.removeItem('autoScroll'));

  it.each([
    [null, true],
    ['false', false],
    ['true', true],
  ])('reads saved preference %s with newest-message default %s', (stored, expected) => {
    if (stored !== null) localStorage.setItem('autoScroll', stored);
    jest.isolateModules(() => {
      const { createStore } = jest.requireActual<typeof import('jotai')>('jotai');
      const { autoScrollAtom } =
        jest.requireActual<typeof import('../autoScroll')>('../autoScroll');
      expect(createStore().get(autoScrollAtom)).toBe(expected);
    });
  });
});
