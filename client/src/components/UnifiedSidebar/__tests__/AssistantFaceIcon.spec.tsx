import { fireEvent, render } from '@testing-library/react';
import AssistantFaceIcon from '../AssistantFaceIcon';

it('moves only the face with a mouse and resets on leave', () => {
  const { container } = render(<AssistantFaceIcon animated />);
  const icon = container.querySelector('svg')!;
  jest.spyOn(icon, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    right: 40,
    bottom: 40,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const move = new MouseEvent('pointermove', { bubbles: true, clientX: 40, clientY: 20 });
  Object.defineProperty(move, 'pointerType', { value: 'mouse' });
  fireEvent(icon, move);
  expect(icon.style.getPropertyValue('--face-tilt')).toBe('12deg');
  expect(icon.querySelector('rect')?.parentElement).toBe(icon);
  expect(icon.querySelector('[data-face-head]')).toBeTruthy();
  fireEvent.pointerLeave(icon);
  expect(icon.style.getPropertyValue('--face-tilt')).toBe('');
});

it('does not follow touch or animate unrelated message icons', () => {
  const { container, rerender } = render(<AssistantFaceIcon animated />);
  const icon = container.querySelector('svg')!;
  const touch = new MouseEvent('pointermove', { bubbles: true, clientX: 40 });
  Object.defineProperty(touch, 'pointerType', { value: 'touch' });
  fireEvent(icon, touch);
  expect(icon.style.getPropertyValue('--face-tilt')).toBe('');
  rerender(<AssistantFaceIcon />);
  expect(icon).not.toHaveAttribute('data-animated');
});

it.each(['playful', 'sad', 'focused', 'sleepy'] as const)(
  'keeps the %s expression as unfilled line art',
  (mood) => {
    const { container } = render(<AssistantFaceIcon animated mood={mood} />);
    const strokes = container.querySelectorAll('[data-face-expression] path');
    expect(strokes.length).toBeGreaterThan(0);
    strokes.forEach((stroke) => expect(stroke).toHaveAttribute('fill', 'none'));
  },
);
