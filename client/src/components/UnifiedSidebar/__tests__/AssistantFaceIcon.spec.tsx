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
  expect(icon.style.getPropertyValue('--face-tilt')).toBe('3deg');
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

it('keeps the face white and its expression black in every theme', () => {
  const { container } = render(<AssistantFaceIcon mood="happy" />);
  const head = container.querySelector('[data-face-head] > path');
  const eyes = container.querySelector('[data-face-happy-eyes] path');
  const mouth = container.querySelector('[data-face-expression] > path');

  expect(head).toHaveAttribute('fill', 'var(--assistant-face-fill)');
  expect(head).toHaveAttribute('stroke', 'var(--assistant-face-ink)');
  expect(eyes).toHaveAttribute('stroke', 'var(--assistant-face-ink)');
  expect(mouth).toHaveAttribute('fill', 'var(--assistant-face-fill)');
  expect(mouth).toHaveAttribute('stroke', 'var(--assistant-face-ink)');
});

it.each(['tongue', 'toothy'] as const)('renders the monochrome %s expression', (mood) => {
  const { container } = render(<AssistantFaceIcon mood={mood} />);
  expect(container.querySelector('svg')).toHaveAttribute('data-mood', mood);
  const paths = container.querySelectorAll('[data-face-expression] path');
  expect(paths.length).toBeGreaterThan(0);
  paths.forEach((path) => {
    expect(path).not.toHaveClass('stroke-text-primary');
    expect(path).not.toHaveClass('fill-text-primary');
    expect(path).not.toHaveClass('fill-surface-primary');
  });
  expect(container.querySelector('rect')).toHaveAttribute('fill', 'var(--brand-leaf)');
});

it('draws the tongue without a line across its base', () => {
  const { container } = render(<AssistantFaceIcon mood="tongue" />);
  const tongue = container.querySelector('[data-face-expression] path:last-child');

  expect(tongue).toHaveAttribute('fill', 'none');
  expect(tongue).toHaveAttribute('stroke', 'var(--assistant-face-ink)');
  expect(tongue).toHaveAttribute('stroke-linecap', 'round');
});

it('renders sunglasses as black-and-white face accessory artwork', () => {
  const { container } = render(<AssistantFaceIcon accessory="sunglasses" />);
  const shades = container.querySelector('[data-face-accessory="sunglasses"]');
  const faceMask = shades?.firstElementChild;

  expect(shades).toHaveAttribute('stroke', 'var(--assistant-face-ink)');
  expect(faceMask).toHaveAttribute('d', 'M13 16h22v10H13Z');
  expect(faceMask).toHaveAttribute('fill', 'var(--assistant-face-fill)');
  expect(faceMask).toHaveAttribute('stroke', 'none');
  expect(shades?.querySelector('path[fill="var(--assistant-face-ink)"]')).toBeTruthy();
});
