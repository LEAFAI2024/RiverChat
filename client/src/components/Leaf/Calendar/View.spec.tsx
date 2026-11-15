import { ThemeContext } from '@librechat/client';
import { fireEvent, render, screen } from '@testing-library/react';
import View from './View';

jest.mock(
  '@svar-ui/react-core',
  () => ({
    Calendar: ({ onChange }: { onChange: (value: { value: Date }) => void }) => (
      <button onClick={() => onChange({ value: new Date('2026-11-20T12:00:00Z') })}>
        mini-calendar
      </button>
    ),
  }),
  { virtual: true },
);

jest.mock(
  '@svar-ui/react-calendar',
  () => ({
    Calendar: ({
      init,
    }: {
      init: (api: {
        intercept: (name: string, callback: (value: unknown) => boolean) => void;
      }) => void;
    }) => {
      const callbacks: Record<string, (value: unknown) => boolean> = {};
      init({
        intercept: (name, callback) => {
          callbacks[name] = callback;
        },
      });
      return (
        <button
          onClick={() =>
            callbacks['move-event']({
              id: 'event-1',
              event: { start: new Date('2026-11-09T03:00:00Z') },
            })
          }
        >
          calendar
        </button>
      );
    },
    Willow: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="light">{children}</div>
    ),
    WillowDark: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="dark">{children}</div>
    ),
  }),
  { virtual: true },
);

it('gives the SVAR grid a definite height', () => {
  const value = {
    ...ReactContextDefaults(),
    theme: 'system' as const,
    resolvedMode: 'light' as const,
  };
  const { container } = render(
    <ThemeContext.Provider value={value}>
      <View date={new Date('2026-11-10T12:00:00Z')} view="month" events={[]} />
    </ThemeContext.Provider>,
  );
  expect(container.firstElementChild).toHaveClass('h-full', '[&>.wx-theme]:h-full');
});
it('tracks the resolved system appearance when it changes', () => {
  const initial = {
    ...ReactContextDefaults(),
    theme: 'system' as const,
    resolvedMode: 'light' as const,
  };
  const { rerender } = render(
    <ThemeContext.Provider value={initial}>
      <View date={new Date('2026-11-10T12:00:00Z')} view="month" events={[]} />
    </ThemeContext.Provider>,
  );
  expect(screen.getByTestId('light')).toBeInTheDocument();
  rerender(
    <ThemeContext.Provider value={{ ...initial, resolvedMode: 'dark' }}>
      <View date={new Date('2026-11-10T12:00:00Z')} view="month" events={[]} />
    </ThemeContext.Provider>,
  );
  expect(screen.getByTestId('dark')).toBeInTheDocument();
});

function ReactContextDefaults() {
  return {
    setTheme: jest.fn(),
    highContrast: false,
    setThemeRGB: jest.fn(),
    setThemeDefinition: jest.fn(),
    setThemeName: jest.fn(),
    resetTheme: jest.fn(),
  };
}

it('intercepts native moves before changing the calendar store', () => {
  const onMoveEvent = jest.fn();
  render(
    <View
      date={new Date('2026-11-10T12:00:00Z')}
      view="week"
      events={[]}
      onMoveEvent={onMoveEvent}
    />,
  );
  fireEvent.click(screen.getByText('calendar'));
  expect(onMoveEvent).toHaveBeenCalledWith('event-1', { start: new Date('2026-11-09T03:00:00Z') });
});

it('navigates when a date is chosen in the mini calendar', () => {
  const onDateChange = jest.fn();
  render(
    <View
      date={new Date('2026-11-10T12:00:00Z')}
      view="week"
      events={[]}
      onDateChange={onDateChange}
    />,
  );
  fireEvent.click(screen.getByText('mini-calendar'));
  expect(onDateChange).toHaveBeenCalledWith(new Date('2026-11-20T12:00:00Z'));
});
