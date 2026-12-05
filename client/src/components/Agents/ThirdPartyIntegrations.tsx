import React from 'react';
import { Button } from '@librechat/client';
import { useLocalize } from '~/hooks';

const thirdPartyServices = [
  {
    id: 'google-drive',
    titleKey: 'com_agents_integration_google_drive',
    descriptionKey: 'com_agents_integration_google_drive_description',
    iconSrc: '/assets/google-drive.svg',
  },
  {
    id: 'google-calendar',
    titleKey: 'com_agents_integration_google_calendar',
    descriptionKey: 'com_agents_integration_google_calendar_description',
    iconSrc: '/assets/google-calendar.svg',
  },
  {
    id: 'google-contacts',
    titleKey: 'com_agents_integration_google_contacts',
    descriptionKey: 'com_agents_integration_google_contacts_description',
    iconSrc: '/assets/google-contacts.png',
  },
  {
    id: 'microsoft-onedrive',
    titleKey: 'com_agents_integration_onedrive',
    descriptionKey: 'com_agents_integration_onedrive_description',
    iconSrc: '/assets/microsoft-onedrive.svg',
  },
] as const;

export default function ThirdPartyIntegrations() {
  const localize = useLocalize();

  return (
    <section
      aria-labelledby="third-party-integrations-heading"
      className="border-border-light mt-10 border-t pt-8"
    >
      <div className="mb-5">
        <h2 id="third-party-integrations-heading" className="text-text-primary text-xl font-semibold">
          {localize('com_agents_integrations_heading')}
        </h2>
        <p className="text-text-secondary mt-1 text-sm">
          {localize('com_agents_integrations_description')}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 pb-4 md:grid-cols-2 xl:grid-cols-3">
        {thirdPartyServices.map((service) => (
          <article
            key={service.id}
            className="border-border-light bg-surface-card high-contrast:border-border-medium flex min-w-0 flex-col rounded-theme-surface border p-5"
            aria-labelledby={`${service.id}-title`}
          >
            <div className="flex items-start gap-3">
              <div className="bg-surface-tertiary flex size-11 shrink-0 items-center justify-center rounded-xl">
                <img
                  src={service.iconSrc}
                  className="size-8 object-contain"
                  alt=""
                  aria-hidden="true"
                />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id={`${service.id}-title`} className="text-text-primary font-medium">
                  {localize(service.titleKey)}
                </h3>
                <p className="text-text-secondary mt-1 text-sm">
                  {localize(service.descriptionKey)}
                </p>
              </div>
            </div>

            <div className="mt-5 flex min-h-10 items-center justify-between gap-3">
              <p className="text-text-secondary text-sm" role="status">
                {localize('com_agents_integration_setup_required')}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled
                aria-label={localize('com_agents_integration_connect', {
                  0: localize(service.titleKey),
                })}
              >
                {localize('com_agents_integration_connect', { 0: localize(service.titleKey) })}
              </Button>
            </div>

            <p className="text-text-secondary mt-1 text-xs">
              {localize('com_agents_integration_setup_pending')}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
