import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen } from '@testing-library/react';
import InteractionPanel from '../InteractionPanel';
import DateInput from './DateInput';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'en' } }),
}));

const startLabel = 'Start date';

function Field({ initial = '2024-02-15', onChange = jest.fn() }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="test-date">{startLabel}</label>
      <DateInput
        id="test-date"
        label="Start date"
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    </>
  );
}

const openLabel = 'com_ui_work_calendar_open: Start date';

describe('work date calendar', () => {
  test('selects a real leap day without rolling into the following month', async () => {
    const onChange = jest.fn();
    render(<Field onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    expect(screen.queryByRole('button', { name: '2024-02-30' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '2024-02-29' }));
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('2024-02-29');
    expect(onChange).toHaveBeenLastCalledWith('2024-02-29');
    expect(screen.queryByRole('dialog', { name: openLabel })).not.toBeInTheDocument();
  });

  test('navigates across December without changing the field until a day is chosen', async () => {
    render(<Field initial="2026-12-15" />);
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    await userEvent.click(screen.getByRole('button', { name: 'com_ui_work_calendar_next' }));
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('2026-12-15');
    await userEvent.click(screen.getByRole('button', { name: '2027-01-01' }));
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('2027-01-01');
  });

  test('preserves invalid manual input and reports it instead of inventing a valid date', () => {
    render(<Field />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Start date' }), {
      target: { value: '2026-02-30' },
    });
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('2026-02-30');
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_work_calendar_invalid');
    fireEvent.change(screen.getByRole('textbox', { name: 'Start date' }), {
      target: { value: '' },
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('');
  });

  test('clears a date only through an explicit user action', async () => {
    const onChange = jest.fn();
    render(<Field onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'com_ui_work_calendar_clear' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('');
  });

  test('keeps the calendar above the chat editor and Escape leaves the editor and composer usable', async () => {
    const onClose = jest.fn();
    render(
      <>
        <input aria-label="Composer" />
        <InteractionPanel title="Edit work" target="WO1201" onClose={onClose}>
          <Field />
        </InteractionPanel>
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    const popup = screen.getByRole('dialog', { name: openLabel });
    const editor = screen.getByRole('dialog', { name: 'Edit work' });
    expect(Number(popup.style.getPropertyValue('--work-calendar-layer'))).toBeGreaterThan(
      Number(editor.style.zIndex),
    );
    expect(popup).toHaveClass('z-(--work-calendar-layer)');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: openLabel })).not.toBeInTheDocument();
    expect(editor).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Composer'), 'Draft only');
    expect(screen.getByLabelText('Composer')).toHaveValue('Draft only');
  });

  test('supports keyboard date selection and prevents moving outside four-digit positive years', async () => {
    const onChange = jest.fn();
    render(<Field initial="0001-01-01" onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    expect(screen.getByRole('button', { name: 'com_ui_work_calendar_previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '0001-01-01' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('0001-01-01');
    expect(onChange).toHaveBeenCalledWith('0001-01-01');
    expect(screen.queryByRole('dialog', { name: openLabel })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Start date' }), {
      target: { value: '0000-01-01' },
    });
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  test.each([
    [1900, false],
    [2000, true],
  ] as const)('uses Gregorian leap-year rules for %i', async (year, leap) => {
    render(<Field initial={`${year}-02-01`} />);
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    expect(screen.queryByRole('button', { name: `${year}-02-29` }) != null).toBe(leap);
    expect(screen.getByRole('button', { name: `${year}-02-28` })).toBeInTheDocument();
  });

  test('disables next-month navigation at the positive four-digit year upper bound', async () => {
    render(<Field initial="9999-12-31" />);
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    expect(screen.getByRole('button', { name: 'com_ui_work_calendar_next' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '9999-12-30' }));
    expect(screen.getByRole('textbox', { name: 'Start date' })).toHaveValue('9999-12-30');
  });

  test('reopens on an externally applied proposal date without writing another value', async () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <DateInput id="external-date" label="Start date" value="2026-10-26" onChange={onChange} />,
    );
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    await userEvent.keyboard('{Escape}');
    rerender(
      <DateInput id="external-date" label="Start date" value="2028-02-29" onChange={onChange} />,
    );
    await userEvent.click(screen.getByRole('button', { name: openLabel }));
    expect(screen.getByRole('button', { name: '2028-02-29' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(onChange).not.toHaveBeenCalled();
  });
});
