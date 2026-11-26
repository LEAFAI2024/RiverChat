import React from 'react';
import { render, screen } from '@testing-library/react';
import { AgentMessageReceipt } from './AgentMessageReceipt';

describe('AgentMessageReceipt', () => {
  it('shows the actual message and makes service acceptance precise', () => {
    render(
      <AgentMessageReceipt
        receipt={{
          state: 'accepted',
          recipient: 'Staff Agent',
          message: ' exact message\nwith line break ',
        }}
      />,
    );

    expect(screen.getByText(/exact message/).textContent).toBe(' exact message\nwith line break ');
    expect(screen.getByText('To: Staff Agent')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Delivery is not confirmed.');
  });

  it('does not show a message body while the send result is pending', () => {
    render(<AgentMessageReceipt receipt={{ state: 'pending' }} />);

    expect(screen.queryByText(/partial body/)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Sending message');
  });

  it('asks the user to check before retrying an unknown result', () => {
    render(<AgentMessageReceipt receipt={{ state: 'unknown', message: 'hello' }} />);

    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Check before sending again.');
  });
});
