import React from 'react';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import ThirdPartyIntegrations from '../ThirdPartyIntegrations';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) => {
    const translations: Record<string, string> = {
      com_agents_integrations_heading: 'Third-party services',
      com_agents_integrations_description: 'Connect your Google and Microsoft services here.',
      com_agents_integration_connect: `Connect ${values?.[0] ?? ''}`,
      com_agents_integration_google_calendar: 'Google Calendar',
      com_agents_integration_google_calendar_description: 'Calendar events and availability.',
      com_agents_integration_google_contacts: 'Google Contacts',
      com_agents_integration_google_contacts_description: 'People and contact details.',
      com_agents_integration_google_drive: 'Google Drive',
      com_agents_integration_google_drive_description: 'Files and documents stored in Google Drive.',
      com_agents_integration_onedrive: 'Microsoft OneDrive',
      com_agents_integration_onedrive_description: 'Files and folders stored in OneDrive.',
      com_agents_integration_setup_required: 'Setup required',
      com_agents_integration_setup_pending:
        'Connection setup is required before this service can be connected.',
    };
    return translations[key] ?? key;
  },
}));

describe('ThirdPartyIntegrations', () => {
  it('shows each service as not connected with an unavailable Connect button', () => {
    render(<ThirdPartyIntegrations />);

    const section = screen.getByRole('region', { name: 'Third-party services' });
    for (const service of [
      'Google Drive',
      'Google Calendar',
      'Google Contacts',
      'Microsoft OneDrive',
    ]) {
      const card = within(section).getByRole('article', { name: service });
      expect(within(card).getByRole('status')).toHaveTextContent('Setup required');
      expect(within(card).getByRole('button', { name: `Connect ${service}` })).toBeDisabled();
      expect(within(card).getByText(/Connection setup is required/)).toBeInTheDocument();
    }
  });

  it('shows the matching product icon on each service card', () => {
    render(<ThirdPartyIntegrations />);

    const iconByService = {
      'Google Drive': '/assets/google-drive.svg',
      'Google Calendar': '/assets/google-calendar.svg',
      'Google Contacts': '/assets/google-contacts.png',
      'Microsoft OneDrive': '/assets/microsoft-onedrive.svg',
    };

    const section = screen.getByRole('region', { name: 'Third-party services' });
    for (const [service, iconSrc] of Object.entries(iconByService)) {
      const card = within(section).getByRole('article', { name: service });
      expect(card.querySelector('img')).toHaveAttribute('src', iconSrc);
      expect(card.querySelector('img')).toHaveAttribute('alt', '');
    }
  });
});
