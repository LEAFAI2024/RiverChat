import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { InteractionHost } from '~/components/InteractionHost';
import { formatDisplayDateTime } from '~/utils/date';
import WhatsAppReceipt from '../Receipt';

let mockUseActualTranslations = false;
jest.mock('~/hooks', () => ({
  useLocalize: () => {
    const labels = jest.requireActual('~/locales/en/translation.json');
    return (key: string, values?: Record<string, string | number>) => {
      if (!mockUseActualTranslations) return key;
      return String(labels[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_: string, slot: string) =>
        String(values?.[slot] ?? ''),
      );
    };
  },
}));

beforeEach(() => {
  mockUseActualTranslations = false;
});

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

test('shows the real CRS decision and does not invent a WhatsApp conversation link', () => {
  mockUseActualTranslations = true;
  render(
    <WhatsAppReceipt
      output={JSON.stringify({
        status: 'sent',
        finalText: 'Accepted wording',
        outbound: {
          status: 'sent',
          scoreAvailability: 'available',
          thresholdAvailability: 'available',
          linkAvailability: 'unavailable',
          assessment: {
            decision: 'auto_execute',
            reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
            score: 6,
            threshold: 10,
          },
        },
      })}
    />,
  );

  expect(screen.getByText('CRS · Scope unavailable · 6 / 10 · Auto')).toBeVisible();
  expect(
    screen.queryByText('No authorized WhatsApp conversation link is available.'),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('link', { name: 'Open WhatsApp conversation' }),
  ).not.toBeInTheDocument();
});

test.each(['sent', 'uncertain'] as const)(
  'shows the authorized conversation route on a %s result',
  (status) => {
    mockUseActualTranslations = true;
    const chatPath =
      '/whatsapp?accountId=12345678-1234-4234-a234-123456789012&chatId=123%40s.whatsapp.net&source=chat';
    render(
      <MemoryRouter>
        <WhatsAppReceipt
          output={JSON.stringify({
            status,
            outbound: {
              status,
              scoreAvailability: 'available',
              thresholdAvailability: 'available',
              linkAvailability: 'available',
              [status === 'sent' ? 'sentLink' : 'uncertainLink']: chatPath,
              assessment: {
                decision: 'requires_approval',
                reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
                score: 18,
                threshold: 16,
              },
            },
          })}
        />
      </MemoryRouter>,
    );

    const conversation = screen.getByRole('link', { name: 'Open WhatsApp conversation' });
    expect(conversation).toHaveAttribute('href', chatPath);
    expect(screen.getByText('CRS · Scope unavailable · 18 / 16 · Review')).toBeVisible();
    expect(
      screen.queryByText('The score exceeds the saved review threshold.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open WhatsApp message' })).not.toBeInTheDocument();
  },
);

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
  expect(screen.queryByText('com_ui_whatsapp_read_complete')).not.toBeInTheDocument();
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

test('sent WhatsApp history opens the exact approved draft with concise CRS status', () => {
  mockUseActualTranslations = true;
  render(
    <MemoryRouter>
      <InteractionHost>
        <WhatsAppReceipt
          toolCallId="call-1"
          args={{ accountId: 'account-1', chatId: '60123456789@s.whatsapp.net', text: 'Draft' }}
          output={JSON.stringify({
            status: 'sent',
            approvalStatus: 'approved',
            contentOrigin: 'human_edited_ai_draft',
            actionId: 'action-1',
            accountId: 'account-1',
            chatId: '60123456789@s.whatsapp.net',
            finalText: 'Exact edited final wording',
            outbound: {
              status: 'sent',
              scoreAvailability: 'available',
              thresholdAvailability: 'available',
              linkAvailability: 'available',
              assessment: {
                decision: 'auto_execute',
                reasonCode: 'CRS_BELOW_THRESHOLD',
                scopeTypes: ['project'],
                score: 1,
                threshold: 16,
              },
              sentLink: '/c/account-1/chat-1',
            },
          })}
        />
      </InteractionHost>
    </MemoryRouter>,
  );

  expect(screen.getByRole('link', { name: 'Open WhatsApp conversation' })).toHaveAttribute(
    'href',
    '/c/account-1/chat-1',
  );
  expect(screen.getByText('CRS · Project · 1 / 16 · Auto')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'View WhatsApp draft' }));
  const panel = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  expect(panel).toBeVisible();
  expect(panel).toHaveTextContent('Exact edited final wording');
  expect(panel).not.toHaveTextContent('Draft');
});

test('sent WhatsApp history opens the exact automatically sent draft', () => {
  mockUseActualTranslations = true;
  render(
    <MemoryRouter>
      <InteractionHost>
        <WhatsAppReceipt
          toolCallId="call-auto"
          args={{ accountId: 'account-1', chatId: '60123456789@s.whatsapp.net', text: 'Draft' }}
          output={JSON.stringify({
            status: 'sent',
            approvalStatus: 'not_required',
            contentOrigin: 'ai_draft',
            actionId: 'action-auto',
            accountId: 'account-1',
            chatId: '60123456789@s.whatsapp.net',
            finalText: 'Draft',
            outbound: {
              status: 'sent',
              scoreAvailability: 'available',
              thresholdAvailability: 'available',
              linkAvailability: 'unavailable',
              assessment: {
                decision: 'auto_execute',
                reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
                scopeTypes: ['project'],
                score: 5,
                threshold: 16,
              },
            },
          })}
        />
      </InteractionHost>
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'View WhatsApp draft' }));
  const panel = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  expect(panel).toBeVisible();
  expect(panel).toHaveTextContent('Draft');
  expect(panel).toHaveTextContent('CRS · Project · 5 / 16 · Auto');
  expect(screen.queryByText('You approved this message.')).not.toBeInTheDocument();
});

test('does not offer a sent draft when the original call identity differs', () => {
  render(
    <WhatsAppReceipt
      args={{ accountId: 'other-account', chatId: '60123456789@s.whatsapp.net', text: 'Draft' }}
      output={JSON.stringify({
        status: 'sent',
        approvalStatus: 'approved',
        contentOrigin: 'ai_draft',
        accountId: 'account-1',
        chatId: '60123456789@s.whatsapp.net',
        finalText: 'Exact sent wording',
      })}
    />,
  );
  expect(
    screen.queryByRole('button', { name: 'com_ui_whatsapp_view_draft' }),
  ).not.toBeInTheDocument();
});
