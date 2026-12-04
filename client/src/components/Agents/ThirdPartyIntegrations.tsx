import React from 'react';
import { Button } from '@librechat/client';
import { useLocalize } from '~/hooks';

const googleServices = [
  {
    id: 'google-drive',
    titleKey: 'com_agents_integration_google_drive',
    descriptionKey: 'com_agents_integration_google_drive_description',
  },
  {
    id: 'google-calendar',
    titleKey: 'com_agents_integration_google_calendar',
    descriptionKey: 'com_agents_integration_google_calendar_description',
  },
  {
    id: 'google-contacts',
    titleKey: 'com_agents_integration_google_contacts',
    descriptionKey: 'com_agents_integration_google_contacts_description',
  },
] as const;

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.75 3.27-8.1Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.29-2.65l-3.57-2.77c-.99.66-2.25 1.06-3.72 1.06-2.86 0-5.29-1.93-6.16-4.53H2.15v2.84A11 11 0 0 0 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.11a6.6 6.6 0 0 1 0-4.22V7.05H2.15a11 11 0 0 0 0 9.9l3.69-2.84Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.36c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0a11 11 0 0 0-9.85 7.05l3.69 2.84C6.71 7.29 9.14 4.36 12 4.36Z"
      />
    </svg>
  );
}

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
        {googleServices.map((service) => (
          <article
            key={service.id}
            className="border-border-light bg-surface-card high-contrast:border-border-medium flex min-w-0 flex-col rounded-theme-surface border p-5"
            aria-labelledby={`${service.id}-title`}
          >
            <div className="flex items-start gap-3">
              <div className="bg-surface-tertiary flex size-11 shrink-0 items-center justify-center rounded-xl">
                <GoogleIcon />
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
