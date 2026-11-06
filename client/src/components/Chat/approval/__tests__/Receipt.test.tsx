import { fireEvent, render, screen } from '@testing-library/react';
import { formatDisplayDateTime } from '~/utils/date';
import WhatsAppReceipt from '../Receipt';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

test('keeps receipt time out of the ordinary report and formats details in the browser local zone', () => {
  const timestamp = '2026-10-25T11:16:31.286Z';
  render(
    <WhatsAppReceipt output={JSON.stringify({ status: 'sent', acknowledgedAt: timestamp })} />,
  );
  const localTime = screen.getByText(
    formatDisplayDateTime(new Date(timestamp), { timeZoneName: 'short' }),
  );
  expect(localTime).not.toBeVisible();
  expect(screen.queryByText(timestamp)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('com_ui_whatsapp_technical_details'));
  expect(localTime).toBeVisible();
});

test('does not display an invalid provider timestamp as a time', () => {
  render(
    <WhatsAppReceipt output={JSON.stringify({ status: 'sent', acknowledgedAt: 'invalid-time' })} />,
  );
  expect(screen.queryByText('invalid-time')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_whatsapp_detail_time')).not.toBeInTheDocument();
});

test('shows the confirmed text and keeps provider diagnostics closed until requested', () => {
  render(
    <WhatsAppReceipt
      output={JSON.stringify({
        status: 'sent',
        finalText: '  Human-approved final text\nwith whitespace  ',
        approvalStatus: 'approved',
        providerMessageId: 'provider-id-private-to-diagnostics',
        providerPayload: { secret: 'never-display-provider-secret' },
        providerAcceptanceOnly: true,
      })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_send_accepted')).toBeVisible();
  expect(screen.getByText('com_ui_whatsapp_human_confirmed')).toBeVisible();
  const finalText = screen.getByText('Human-approved final text with whitespace');
  expect(finalText).toBeVisible();
  expect(finalText.textContent).toBe('  Human-approved final text\nwith whitespace  ');
  const diagnostics = screen.getByText('provider-id-private-to-diagnostics');
  expect(diagnostics).not.toBeVisible();
  fireEvent.click(screen.getByText('com_ui_whatsapp_technical_details'));
  expect(diagnostics).toBeVisible();
  expect(screen.queryByText(/never-display-provider-secret/)).not.toBeInTheDocument();
});

test.each([
  JSON.stringify({ status: 'unknown', approvalStatus: 'approved' }),
  JSON.stringify({ error: 'PROVIDER_TIMEOUT' }),
  'unparseable provider response',
])('does not present an uncertain or failed result as sent: %s', (output) => {
  render(<WhatsAppReceipt output={output} />);
  expect(screen.getByText('com_ui_whatsapp_send_unconfirmed')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_accepted')).not.toBeInTheDocument();
});

test('excludes successful query payloads from the receipt instead of showing JSON', () => {
  render(
    <WhatsAppReceipt
      readOnly
      output={JSON.stringify({
        success: true,
        data: { accountId: 'synthetic-account', messages: [] },
      })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_read_complete')).toBeVisible();
  expect(screen.queryByText(/synthetic-account/)).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_whatsapp_send_accepted')).not.toBeInTheDocument();
});

test('a failed native step has a readable failure without showing provider JSON or a false cancellation', () => {
  render(
    <WhatsAppReceipt
      failed
      output={JSON.stringify({
        status: 'rejected',
        code: 'FORBIDDEN',
        providerPayload: 'private-payload',
      })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_send_error')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_cancelled')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_whatsapp_send_accepted')).not.toBeInTheDocument();
  expect(screen.queryByText(/private-payload/)).not.toBeInTheDocument();
  expect(screen.getByText('FORBIDDEN')).not.toBeVisible();
});

test('only an actual typed human reject can produce the cancellation receipt', () => {
  render(<WhatsAppReceipt approvalDecision="reject" output="" />);
  expect(screen.getByText('com_ui_whatsapp_send_cancelled')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_accepted')).not.toBeInTheDocument();
});

test('an empty terminal output without a human decision stays unconfirmed', () => {
  render(<WhatsAppReceipt output="" />);
  expect(screen.getByText('com_ui_whatsapp_send_unconfirmed')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_cancelled')).not.toBeInTheDocument();
});

test('actual provider acceptance remains distinct from a later failed tool step', () => {
  render(
    <WhatsAppReceipt
      failed
      output={JSON.stringify({ status: 'sent', finalText: 'Accepted wording' })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_send_accepted')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_error')).not.toBeInTheDocument();
});

test('pending channel work does not pretend to have sent or cancelled a message', () => {
  render(<WhatsAppReceipt pending />);
  expect(screen.getByText('com_ui_whatsapp_working')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_accepted')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_whatsapp_send_cancelled')).not.toBeInTheDocument();
});

test('a completed tool returning a known send failure is not disguised as an unknown result', () => {
  render(
    <WhatsAppReceipt
      output={JSON.stringify({
        success: false,
        code: 'WHATSAPP_ACTION_FORBIDDEN',
        message: 'private submitted content',
      })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_send_error')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_send_unconfirmed')).not.toBeInTheDocument();
  expect(screen.queryByText(/private submitted content/)).not.toBeInTheDocument();
});

test('a completed lookup returning a known failure is not disguised as an unknown result', () => {
  render(
    <WhatsAppReceipt
      readOnly
      output={JSON.stringify({ success: false, code: 'WHATSAPP_SESSION_UNAVAILABLE' })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_read_error')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_read_unconfirmed')).not.toBeInTheDocument();
});

test('a stale WhatsApp search cursor gives an actionable read failure', () => {
  render(
    <WhatsAppReceipt
      readOnly
      output={JSON.stringify({ success: false, code: 'WHATSAPP_CURSOR_INVALID' })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_read_restart_search')).toBeVisible();
});

test.each(['WHATSAPP_SEND_UNCERTAIN', 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN'])(
  'an uncertain provider outcome remains unconfirmed even when the tool failed: %s',
  (code) => {
    render(<WhatsAppReceipt failed output={JSON.stringify({ success: false, code })} />);
    expect(screen.getByText('com_ui_whatsapp_send_unconfirmed')).toBeVisible();
    expect(screen.queryByText('com_ui_whatsapp_send_error')).not.toBeInTheDocument();
  },
);

test('provider acceptance remains visible if a later projection still marks the step pending', () => {
  render(
    <WhatsAppReceipt
      pending
      output={JSON.stringify({ status: 'sent', finalText: 'Accepted wording' })}
    />,
  );
  expect(screen.getByText('com_ui_whatsapp_send_accepted')).toBeVisible();
  expect(screen.queryByText('com_ui_whatsapp_working')).not.toBeInTheDocument();
});
