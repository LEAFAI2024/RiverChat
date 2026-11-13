import { startFaceMotion } from '../faceMotion';

it('schedules each face independently and cleans up timers', () => {
  jest.useFakeTimers();
  const media = { matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() };
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = jest.fn().mockReturnValue(media);
  const random = jest.spyOn(Math, 'random').mockReturnValue(0);
  const first = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const second = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const stopFirst = startFaceMotion(first);
  random.mockReturnValue(0.5);
  const stopSecond = startFaceMotion(second);
  jest.advanceTimersByTime(1800);
  expect(first.style.getPropertyValue('--face-idle-y')).toBe('-1.5px');
  expect(second.style.getPropertyValue('--face-idle-y')).toBe('');
  stopFirst();
  stopSecond();
  expect(first.style.getPropertyValue('--face-idle-y')).toBe('');
  expect(jest.getTimerCount()).toBe(0);
  window.matchMedia = originalMatchMedia;
  random.mockRestore();
  jest.useRealTimers();
});
