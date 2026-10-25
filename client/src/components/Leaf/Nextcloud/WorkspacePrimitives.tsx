import { Mail } from 'lucide-react';
import { Alert } from '@librechat/client';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

export type WorkspaceConnection = {
  connectionMessage: TranslationKeys;
  connectionVariant: 'error' | 'warning';
};

export function WorkspaceHeader({
  title,
  icon: Icon,
  localize,
}: {
  title: TranslationKeys;
  icon: typeof Mail;
  localize: ReturnType<typeof useLocalize>;
}) {
  return (
    <header className="border-border-light flex shrink-0 items-center justify-between gap-4 border-b px-6 py-4">
      <div className="flex min-w-0 items-center gap-3">
        <Icon className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
        <h1 className="truncate text-xl font-semibold">{localize(title)}</h1>
      </div>
      <span className="text-text-secondary hidden text-sm sm:inline">
        {localize('com_ui_nextcloud_native_label')}
      </span>
    </header>
  );
}

export function ConnectionNotice({
  message,
  variant,
}: {
  message: TranslationKeys;
  variant: 'error' | 'warning';
}) {
  const localize = useLocalize();
  return (
    <Alert variant={variant} className="shrink-0">
      <div className="flex flex-col gap-1">
        <span className="font-medium">{localize('com_ui_nextcloud_data_not_connected')}</span>
        <span>{localize(message)}</span>
      </div>
    </Alert>
  );
}
