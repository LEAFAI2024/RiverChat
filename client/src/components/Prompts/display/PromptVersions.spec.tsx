import { render, screen } from '@testing-library/react';
import type { TPrompt } from 'librechat-data-provider';
import { formatDisplayDateTime } from '~/utils/date';
import PromptVersions from './PromptVersions';
import { useClockFormat } from '~/hooks';

jest.mock('@librechat/client', () => ({
  TooltipAnchor: ({ render }: { render: React.ReactNode }) => render,
}));
jest.mock('lucide-react', () => ({
  Zap: () => null,
  Circle: () => null,
  CheckCircle2: () => null,
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useClockFormat: jest.fn(),
}));
jest.mock('~/utils/date', () => ({
  formatDisplayDateTime: jest.fn(() => 'formatted date'),
}));
jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' '),
}));

const timestamp = '2026-10-17T09:30:00.000Z';

describe('PromptVersions date format preference', () => {
  it.each([true, false])('passes the %s-hour preference to the absolute timestamp', (hour12) => {
    (useClockFormat as jest.Mock).mockReturnValue(hour12);
    render(
      <PromptVersions
        prompts={[{ _id: 'prompt-1', createdAt: timestamp } as TPrompt]}
        selectionIndex={0}
        setSelectionIndex={jest.fn()}
      />,
    );

    expect(formatDisplayDateTime).toHaveBeenCalledWith(new Date(timestamp), { hour12 });
    expect(screen.getByTitle('formatted date')).toHaveAttribute('datetime', timestamp);
  });
});
