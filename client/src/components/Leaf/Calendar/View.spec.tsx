import { ThemeContext } from '@librechat/client';
import { render, screen } from '@testing-library/react';
import View from './View';

jest.mock(
  '@svar-ui/react-calendar',
  () => ({
    Calendar: () => <div>{'calendar'}</div>,
    Willow: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="light">{children}</div>
    ),
    WillowDark: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="dark">{children}</div>
    ),
  }),
  { virtual: true },
);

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
